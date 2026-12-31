/** The program for macOS and Windows: the parts that need neither a window nor a server */
const { execFileSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { homeAddresses } = require('../../desktop/src/address');
const data = require('../../desktop/src/data-folder');
const { explain } = require('../../desktop/src/explain');
const { buildMenu, macMenu } = require('../../desktop/src/menu');
const { findPort, isFree, portNews } = require('../../desktop/src/ports');
const { Settings } = require('../../desktop/src/settings');
const { chosenDisplays, visibleBounds, whereTo } = require('../../desktop/src/window-rules');

const root = path.resolve(__dirname, '../..');
let dir;
beforeEach(() => (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-desktop-'))));
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('port', () => {
    test('the wanted one, or else the next one that is easy to remember', async () => {
        const free = async port => ![4000, 4010].includes(port);
        expect(await findPort(4100, free)).toBe(4100);
        expect(await findPort(4000, free)).toBe(4020);
    });

    test('any free one when all of those are taken', async () => {
        const port = await findPort(4000, async () => false);
        expect(await isFree(port)).toBe(true);
    });

    test('says something about it only when an address changes', () => {
        const now = { port: 4000, wanted: 4000, taken: 0, wasAway: false };
        expect(portNews(now)).toBeNull();
        // Somebody chose this one, or it came along with the settings of another Posterrama
        expect(portNews({ ...now, port: 4770, wanted: 4770 })).toBeNull();
        expect(portNews({ ...now, port: 4010, taken: 4000 })).toContain('goes back to it');
        // The first start: written in the settings
        const first = portNews({ ...now, port: 4010, wanted: 4010, taken: 4000 });
        expect(first).toContain('from now on');
        expect(portNews({ ...now, wasAway: true })).toContain('again');
    });

    test.each(['127.0.0.1', '::1'])('a program that only listens on %s counts too', async host => {
        const other = net.createServer();
        await new Promise(resolve => other.listen(0, host, () => resolve(undefined)));
        const { port } = /** @type {import('net').AddressInfo} */ (other.address());
        expect(await isFree(port)).toBe(false);
        await new Promise(resolve => other.close(resolve));
        expect(await isFree(port)).toBe(true);
    });
});

describe('files of the server', () => {
    const write = (name, text) => fs.writeFileSync(path.join(dir, name), text);

    test('.env goes before config.json, as in the server', () => {
        expect(data.wantedPort(dir)).toBe(4000);
        write('config.json', '{"serverPort": 5000}');
        expect(data.wantedPort(dir)).toBe(5000);
        write('.env', 'SERVER_PORT=6000 # mine\n');
        expect(data.wantedPort(dir)).toBe(6000);
        write('.env', 'SERVER_PORT=nonsense\n');
        write('config.json', 'damaged');
        expect(data.wantedPort(dir)).toBe(4000);
    });

    test('a first start on another port keeps that port, and never replaces settings', () => {
        const empty = path.join(dir, 'Data');
        expect(data.isEmpty(empty)).toBe(true);
        expect(data.writeFirstSettings(empty, root, 4010)).toBe(true);
        expect(data.wantedPort(empty)).toBe(4010);
        expect(JSON.parse(fs.readFileSync(`${empty}/config.json`, 'utf8')).serverPort).toBe(4010);
        expect(data.writeFirstSettings(empty, root, 4020)).toBe(false);
        expect(data.wantedPort(empty)).toBe(4010);
    });

    test('choices survive a restart, and a damaged file is no problem', () => {
        const file = path.join(dir, 'new', 'program.json');
        const settings = new Settings(file);
        expect(settings.get('keepAwake')).toBe(true);
        settings.set('keepAwake', false);
        expect(new Settings(file).get('keepAwake')).toBe(false);
        fs.writeFileSync(file, '{');
        expect(new Settings(file).get('keepAwake')).toBe(true);
    });

    test('a choice that cannot be kept still counts, and somebody hears of it', () => {
        const lost = jest.fn();
        write('file', '');
        const settings = new Settings(path.join(dir, 'file', 'program.json'), lost);
        settings.set('keepAwake', false);
        expect(settings.get('keepAwake')).toBe(false);
        expect(lost).toHaveBeenCalledTimes(1);
    });
});

test('two displays of the same kind are chosen one by one', () => {
    const [left, right] = [1, 2].map(id => ({ id, label: 'Dell' }));
    const ids = (saved, displays) => [...chosenDisplays(saved, displays).keys()];
    expect(ids([left], [left, right])).toEqual([1]);
    expect(ids([left, right], [left, right])).toEqual([1, 2]);
    // Back with another number
    expect(ids([left], [{ id: 7, label: 'Dell' }, right])).toEqual([7]);
    expect(ids([left, right], [{ id: 7, label: 'Dell' }, right]).sort()).toEqual([2, 7]);
    // Gone, or never chosen
    expect(ids([left], [{ id: 3, label: 'LG' }])).toEqual([]);
    expect(ids([{ id: 1, label: '' }], [{ id: 5, label: '' }])).toEqual([]);
});

test('a TV gets the address at home, not that of a VPN or a virtual machine', () => {
    const one = (address, internal = false) => [
        { address, internal, family: 'IPv4' },
        { address: 'fe80::1', internal, family: 'IPv6' },
    ];
    expect(
        homeAddresses(
            /** @type {any} */ ({
                lo0: one('127.0.0.1', true),
                utun4: one('100.90.1.2'),
                'vEthernet (WSL)': one('172.20.0.1'),
                en7: one('169.254.3.4'),
                en5: one('10.0.0.5'),
                en0: one('192.168.1.20'),
            })
        )
    ).toEqual(['192.168.1.20', '10.0.0.5']);
    expect(homeAddresses({})).toEqual([]);
});

describe('menu', () => {
    const now = {
        state: 'running',
        port: 4000,
        displays: [{ id: 7, name: 'Projector', on: true }],
        atLogin: false,
        canStartAtLogin: true,
        keepAwake: true,
        update: { label: 'Check for a newer version…', enabled: true },
        version: '5.0.0',
    };
    const find = (menu, label) => menu.find(item => item.label === label);

    test('shows what is on, and passes on the display', () => {
        const act = { togglePosters: jest.fn() };
        const menu = buildMenu(now, act);
        expect(menu[0].label).toBe('Posterrama runs on port 4000');
        expect(find(menu, 'Open Posterrama').enabled).toBe(true);
        expect(find(menu, 'Open in the browser').enabled).toBe(true);
        const [projector] = find(menu, 'Show posters on this computer').submenu;
        expect(projector).toMatchObject({ label: 'Projector', checked: true });
        projector.click();
        expect(act.togglePosters).toHaveBeenCalledWith(7);
    });

    test('a server that does not start can be tried again, and has a log', () => {
        const menu = buildMenu({ ...now, state: 'failed' }, {});
        expect(menu[0].label).toBe('Posterrama does not start');
        expect(find(menu, 'Try again')).toBeDefined();
        expect(find(menu, 'Show the log')).toBeDefined();
        expect(find(menu, 'Open Posterrama').enabled).toBe(false);
        expect(find(menu, 'Open in the browser').enabled).toBe(false);
    });

    test('while the server starts the window can already be opened', () => {
        const menu = buildMenu({ ...now, state: 'starting' }, {});
        expect(find(menu, 'Open Posterrama').enabled).toBe(true);
        expect(find(menu, 'Open in the browser').enabled).toBe(false);
    });

    test('a Mac can copy, paste and close the window with the keyboard', () => {
        const all = macMenu({}).flatMap(({ role, submenu = [] }) => [role, ...submenu]);
        const roles = all.map(one => one?.role || one);
        expect(roles).toEqual(expect.arrayContaining(['editMenu', 'windowMenu', 'close', 'quit']));
    });
});

describe('the window of the admin', () => {
    const base = 'http://localhost:4000';

    test('keeps its own pages, and gives the rest to the browser', () => {
        expect(whereTo(`${base}/cinema`, base)).toBe('here');
        expect(whereTo('https://github.com/Posterrama/posterrama', base)).toBe('browser');
        expect(whereTo('mailto:somebody@example.com', base)).toBe('browser');
        // Looks like it, and is not
        expect(whereTo('http://localhost.example.com:4000/', base)).toBe('browser');
        for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'about:blank', 'nonsense'])
            expect(whereTo(url, base)).toBe('nowhere');
        expect(whereTo(`${base}/admin`, null)).toBe('browser');
    });

    test('comes back where it was, unless that display is gone', () => {
        const laptop = { x: 0, y: 25, width: 1440, height: 875 };
        const right = { x: 1440, y: 0, width: 1920, height: 1080 };
        const saved = { x: 1600, y: 100, width: 1200, height: 800, full: false };
        const { full, ...bounds } = saved;
        expect(full).toBe(false);
        expect(visibleBounds(saved, [laptop, right])).toEqual(bounds);
        expect(visibleBounds(saved, [laptop])).toEqual({ width: 1200, height: 800 });
        expect(visibleBounds(null, [laptop])).toEqual({});
        expect(visibleBounds(/** @type {any} */ ({ x: 'a' }), [laptop])).toEqual({});
    });
});

describe('a server that does not start', () => {
    test('a part of the program is missing: download it again', () => {
        const { text, action } = explain([
            'node:internal/modules/cjs/loader:1587',
            '  throw err;',
            "Error: Cannot find module 'winston'",
            'Require stack:',
            "  code: 'MODULE_NOT_FOUND',",
        ]);
        expect(action).toBe('download');
        expect(text).toContain('missing or damaged');
        expect(text).not.toMatch(/winston|module/);
    });

    test('says what is wrong with the settings, once', () => {
        const damaged = explain([
            'FATAL ERROR: Could not read or parse config.json.',
            'Unexpected end of JSON input',
        ]);
        expect(damaged).toMatchObject({ action: 'folder' });
        expect(damaged.text).toContain('is damaged');
        const value = explain([
            'error: Configuration validation failed: {"timestamp":"x"}',
            'error:   - serverPort: must be a number {"timestamp":"x"}',
        ]);
        expect(value.text).toMatch(/cannot be used.\n\nserverPort: must be a number$/);
    });

    test('a full disk, and everything else with the words of the server', () => {
        expect(explain(['Error: ENOSPC: no space left on device']).text).toContain('is full');
        const other = explain(['info: hello', 'error: Strange things {"timestamp":"x"}', 'more']);
        expect(other).toEqual({
            text: 'The server of Posterrama stops as soon as it starts. It says:\n\nStrange things',
            action: null,
        });
        expect(explain([]).text).toBe('The server of Posterrama stops as soon as it starts.');
    });
});

describe('what goes where', () => {
    test('the program has the same parts of the server as the Docker image', () => {
        const { PARTS } = require('../../desktop/scripts/prepare-server');
        const image = fs
            .readFileSync(path.join(root, '.dockerignore'), 'utf8')
            .split(/\r?\n/)
            .filter(line => line.startsWith('!'))
            .map(line => line.slice(1));
        // Of the scripts only the one for a lost password
        const parts = PARTS.map(part => (part.startsWith('scripts/') ? 'scripts' : part));
        expect([...parts].sort()).toEqual([...image].sort());
    });

    test.each(['darwin', 'win32'])('a program for %s that is not complete is refused', platform => {
        const { ARCHS, missingParts } = require('../../desktop/scripts/packed-server');
        const { dependencies } = require('../../package.json');
        const names = Object.keys(dependencies);
        fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies }));
        // As it was once: the folder with packages was left out without a word
        expect(missingParts(dir, platform)).toEqual(expect.arrayContaining(names));

        const add = name => fs.mkdirSync(path.join(dir, 'node_modules', name), { recursive: true });
        for (const name of names) {
            add(name);
            fs.writeFileSync(path.join(dir, 'node_modules', name, 'package.json'), '{}');
        }
        for (const arch of ARCHS[platform]) {
            add(`@img/sharp-libvips-${platform}-${arch}`);
            add(`bcrypt/prebuilds/${platform}-${arch}`);
        }
        expect(missingParts(dir, platform)).toEqual(
            ARCHS[platform].map(arch => `@img/sharp-${platform}-${arch}`)
        );
        for (const arch of ARCHS[platform]) add(`@img/sharp-${platform}-${arch}`);
        expect(missingParts(dir, platform)).toEqual([]);
        fs.rmSync(path.join(dir, 'node_modules/winston'), { recursive: true });
        expect(missingParts(dir, platform)).toEqual(['winston']);
    });

    test('the workflow uses fixed actions, and has secrets only for a run that signs', () => {
        const { jobs, permissions } = /** @type {any} */ (
            require('js-yaml').load(
                fs.readFileSync(path.join(root, '.github/workflows/desktop.yml'), 'utf8')
            )
        );
        expect(permissions).toEqual({ contents: 'read' });
        for (const step of jobs.build.steps) {
            if (step.uses) expect(step.uses).toMatch(/@[0-9a-f]{40}$/);
            if (JSON.stringify(step).includes('secrets.'))
                expect(step.if).toContain("env.SIGN == 'true'");
        }
        expect(jobs.build.env.SIGN).toContain("github.event_name == 'workflow_dispatch'");
    });

    test('the program is not in the archives that installations are updated from', () => {
        const answer = execFileSync('git', ['check-attr', 'export-ignore', 'desktop'], {
            cwd: root,
            encoding: 'utf8',
        });
        expect(answer).toContain('export-ignore: set');
    });
});
