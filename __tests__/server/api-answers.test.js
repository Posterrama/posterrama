/** Answers of a started server to requests that are a little off */
const fs = require('fs');
const path = require('path');
const { ADMIN, createAppFolder, startServer } = require('../../test-support/runningServer');

let dir, server;
const media = (...parts) => path.join(dir, 'made-up-media', ...parts);
beforeAll(async () => {
    dir = createAppFolder({
        config: { localDirectory: { enabled: true, rootPath: './made-up-media' } },
    });
    server = await startServer(dir);
}, 60000);
afterAll(async () => {
    await server?.stop('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
});

const send = async (route, body, method = 'POST') => {
    const answer = await server.admin(route, { method, body });
    return { status: answer.status, body: await answer.json() };
};

test('a profile without a name or description', async () => {
    const { status, body } = await send('/api/profiles', { name: null, description: null });
    expect({ status, name: body.name, description: body.description }).toEqual({
        status: 201,
        name: '',
        description: '',
    });
    const changed = await send(`/api/profiles/${body.id}`, { name: null }, 'PATCH');
    expect(changed.body.name).toBe('');
});

test('looking in a folder that does not exist', async () => {
    const browse = async folder =>
        (await server.admin(`/api/local/browse?path=${encodeURIComponent(folder)}`)).status;
    expect(await browse('')).toBe(200);
    expect(await browse('nowhere')).toBe(404);
    expect(await browse('posters/nowhere')).toBe(404);
    expect(await browse('../..')).toBe(400);
});

describe('checking settings', () => {
    const check = config => send('/api/v1/admin/config/validate', { config });

    test('the settings of the app itself are right', async () => {
        const own = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
        const { status, body } = await check(own);
        expect({ status, details: body.details }).toEqual({ status: 200 });
        expect(body.sanitized.config.transitionIntervalSeconds).toBe(own.transitionIntervalSeconds);
    });

    test('and so is what the admin gets to see of them', async () => {
        const { config } = await (await server.admin('/api/admin/config')).json();
        const { status, body } = await check(config);
        expect({ status, details: body.details }).toEqual({ status: 200 });
    });

    test('wrong settings are named', async () => {
        const own = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
        const { status, body } = await check({ ...own, transitionIntervalSeconds: -1 });
        expect(status).toBe(400);
        expect(body.details).toEqual([
            expect.objectContaining({ field: 'config.transitionIntervalSeconds' }),
        ]);
        expect((await send('/api/v1/admin/config/validate', {})).status).toBe(400);
    });

    test.each([
        ['localhost', 200],
        ['plex', 200],
        ['my_server.lan', 200],
        ['192.168.1.9', 200],
        ['plex.made-up.test', 200],
        ['999.1.1.1', 400],
        ['not a name', 400],
        ['http://plex', 400],
    ])('the address of a Plex server: %s', async (hostname, status) => {
        const answer = await send('/api/v1/admin/plex/validate-connection', {
            hostname,
            port: 32400,
        });
        expect(answer.status).toBe(status);
    });
});

describe('an address that does not exist', () => {
    const ask = async (route, accept) => {
        const answer = await fetch(server.url + route, { headers: { Accept: accept } });
        return [answer.status, answer.headers.get('content-type')?.split(';')[0]];
    };
    const browser = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

    test('is a page in a browser and JSON for programs', async () => {
        expect(await ask('/no-such-page', browser)).toEqual([404, 'text/html']);
        expect(await ask('/no-such-page', '*/*')).toEqual([404, 'application/json']);
        expect(await ask('/no-such-page', 'application/json')).toEqual([404, 'application/json']);
        expect(await ask('/api/no-such-thing', browser)).toEqual([404, 'application/json']);
    });
});

describe('uploading', () => {
    const PNG = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        'base64'
    );
    const JPG = extra => Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.from(extra)]);
    const upload = async (name, content, targetDirectory = 'posters') => {
        const form = new FormData();
        form.append('targetDirectory', targetDirectory);
        for (const one of [content].flat()) form.append('files', new Blob([one]), name);
        const real = await fetch(`${server.url}/api/local/upload`, {
            method: 'POST',
            headers: { 'X-API-Key': ADMIN.token },
            body: form,
        });
        const body = await real.json();
        return { status: real.status, names: (body.uploadedFiles || []).map(f => f.filename) };
    };
    const pictures = () =>
        fs
            .readdirSync(media('posters'))
            .filter(name => !name.endsWith('.json'))
            .sort();

    test.each([
        ['text.jpg', 'just text', 'posters'],
        ['tiny.jpg', 'x', 'posters'],
        ['page.png', '<html></html>', 'backgrounds'],
        ['text.mp4', 'just text', 'motion'],
        ['picture.mp4', PNG, 'motion'],
    ])('%s with other content is refused and leaves nothing', async (name, content, folder) => {
        expect(await upload(name, content, folder)).toEqual({ status: 400, names: [] });
        expect(fs.readdirSync(media(folder))).toEqual([]);
    });

    test('a picture with the name of another kind of picture is fine', async () => {
        expect(await upload('Real.jpg', PNG)).toEqual({ status: 200, names: ['Real.jpg'] });
    });

    test('a taken name gets a number, and nothing is lost', async () => {
        const name = 'Made Up (2024).jpg';
        expect((await upload(name, JPG('one'))).names).toEqual([name]);
        expect((await upload(name, JPG('other'))).names).toEqual(['Made Up (2024) (2).jpg']);
        expect((await upload(name, [JPG('3rd'), JPG('fourth')])).names.sort()).toEqual([
            'Made Up (2024) (3).jpg',
            'Made Up (2024) (4).jpg',
        ]);
        // The same file again is there already
        expect((await upload(name, JPG('other'))).names).toEqual(['Made Up (2024) (2).jpg']);
        // One that is refused does not take the first one with it
        expect((await upload(name, 'text')).status).toBe(400);
        expect(fs.readFileSync(media('posters', name))).toEqual(JPG('one'));
        expect(pictures()).toEqual(
            [
                'Made Up (2024) (2).jpg',
                'Made Up (2024) (3).jpg',
                'Made Up (2024) (4).jpg',
                name,
                'Real.jpg',
            ].sort()
        );
        const about = JSON.parse(
            fs.readFileSync(media('posters', 'Made Up (2024) (2).poster.json'), 'utf8')
        );
        expect(JSON.stringify(about)).toContain('"Made Up"');
    });
});
