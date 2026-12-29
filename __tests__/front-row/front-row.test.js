/**
 * Posterrama Front Row: only a real licence with the right details, only a file of Posterrama, and
 * whatever goes wrong in there, Posterrama goes on.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const request = require('supertest');
const { createFrontRow } = require('../../lib/front-row');
const createRouter = require('../../routes/front-row');
const { BUYER, makeKeys, makeLicence, makePackage } = require('../../test-support/frontRow');

const keys = makeKeys();
const strangers = makeKeys();
const licence = makeLicence(keys.sale);
const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
const WITH_ROUTES = `
exports.start = (host, header) => {
    host.routes.screens.get('/now', (req, res) => res.json({ version: header.version }));
    host.routes.screens.get('/broken', () => { throw new Error('a secret detail'); });
    host.routes.admin.get('/choices', (req, res) => res.json(host.settings.get()));
};`;

let dir;
let made = [];
const make = (options = {}) => {
    const frontRow = createFrontRow({
        dir,
        keys: keys.trusted,
        logger,
        isAuthenticated: (req, res, next) =>
            req.get('x-admin') ? next() : res.status(401).json({ error: 'log in' }),
        app: { getTitles: () => [{ title: 'Moth' }], onRefresh: () => () => {} },
        ...options,
    });
    made.push(frontRow);
    return frontRow;
};
const serve = frontRow => {
    const app = express();
    app.use(express.json());
    app.use(
        createRouter({
            frontRow,
            isAuthenticated: (req, res, next) =>
                req.get('x-admin') ? next() : res.status(401).json({ error: 'log in' }),
        })
    );
    app.use(frontRow.router);
    app.use((req, res) => res.status(404).json({ error: 'nothing here' }));
    return request(app);
};
const file = () => path.join(dir, 'front-row.prpack');
const mark = () => path.join(dir, 'cache', 'front-row.starting');
/** A Front Row that is on */
const turnedOn = (server = WITH_ROUTES, options) => {
    const frontRow = make(options);
    frontRow.begin();
    frontRow.setLicence({ licence, ...BUYER });
    frontRow.setPackage(makePackage(keys.pack, { server }));
    return frontRow;
};

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'front-row-'));
});
afterEach(() => {
    for (const one of made) one.stop();
    made = [];
    fs.rmSync(dir, { recursive: true, force: true });
    jest.clearAllMocks();
});

describe('without keys', () => {
    test('there is no Front Row', () => {
        const frontRow = make({ keys: { packageKeys: [], licenceKeys: [], withdrawn: [] } });
        frontRow.begin();
        expect(frontRow.status()).toEqual({ available: false });
        expect(frontRow.forScreens()).toBeUndefined();
        expect(fs.readdirSync(dir)).toEqual([]);
    });
});

describe('the licence', () => {
    test('with the right details, and then the file', () => {
        const frontRow = make();
        frontRow.begin();
        expect(frontRow.status()).toEqual({ available: true, state: 'none' });
        frontRow.setLicence({ licence, ...BUYER });
        expect(frontRow.status()).toMatchObject({
            state: 'no-file',
            licence: { id: 'PR-2026-000042', name: 'Robin Vale', updatesUntil: null },
        });
        frontRow.setPackage(makePackage(keys.pack));
        expect(frontRow.status()).toMatchObject({ state: 'on', version: '1.0.0' });
        expect(frontRow.forScreens()).toEqual({ version: '1.0.0' });
    });

    test('the details may be typed a little differently', () => {
        const frontRow = make();
        frontRow.setLicence({
            licence: `Hello!\n\n> ${licence.replace(/\n/g, '\n> ')}\n\nKind regards`,
            name: ' robin vale',
            mail: 'Robin@Example.com ',
            order: 'pr 1042',
        });
        expect(frontRow.status().state).toBe('no-file');
    });

    test.each(['name', 'mail', 'order'])('a wrong %s is refused, without saying which', what => {
        const frontRow = make();
        const wrong = { ...BUYER, [what]: 'somebody@else.example' };
        expect(() => frontRow.setLicence({ licence, ...wrong })).toThrow(
            expect.objectContaining({
                field: 'owner',
                message:
                    'These details do not belong to this licence, please use exactly those from the mail with your licence',
            })
        );
        expect(frontRow.status().state).toBe('none');
        expect(fs.existsSync(path.join(dir, 'front-row.json'))).toBe(false);
    });

    test.each([
        ['nothing', () => ''],
        ['something else', () => 'hello'],
        ['of a stranger', () => makeLicence(strangers.sale)],
        ['of another product', () => makeLicence(keys.sale, { product: 'other' })],
        ['changed', () => licence.replace(/[a-y]/, letter => (letter === 'a' ? 'b' : 'a'))],
        ['half', () => licence.slice(0, 300)],
    ])('%s is refused', (_, text) => {
        expect(() => make().setLicence({ licence: text(), ...BUYER })).toThrow(
            expect.objectContaining({ field: 'licence' })
        );
    });

    test('is still right after a restart, and not when the file was changed by hand', () => {
        turnedOn().stop();
        const again = make();
        again.begin();
        expect(again.status().state).toBe('on');
        again.stop();

        const stored = JSON.parse(fs.readFileSync(path.join(dir, 'front-row.json'), 'utf8'));
        stored.owner.name = 'Somebody Else';
        fs.writeFileSync(path.join(dir, 'front-row.json'), JSON.stringify(stored));
        const other = make();
        other.begin();
        expect(other.status()).toMatchObject({ state: 'refused' });
        expect(other.forScreens()).toBeUndefined();
    });

    test('that was paid back stops with an update of Posterrama', () => {
        turnedOn().stop();
        const later = make({ keys: { ...keys.trusted, withdrawn: ['PR-2026-000042'] } });
        later.begin();
        expect(later.status()).toMatchObject({
            state: 'refused',
            problem: 'This licence was withdrawn, please ask for a new one',
        });
    });

    test('keeps the version that was bought, and not one from after the year', () => {
        const frontRow = make();
        frontRow.setLicence({
            licence: makeLicence(keys.sale, { updates_until: '2027-12-01' }),
            ...BUYER,
        });
        frontRow.setPackage(makePackage(keys.pack, { built: '2027-12-01' }));
        const newer = makePackage(keys.pack, { version: '3.0.0', built: '2028-02-01' });
        expect(() => frontRow.setPackage(newer)).toThrow(/newer than your updates/);
        expect(frontRow.status()).toMatchObject({ state: 'on', version: '1.0.0' });
        expect(frontRow.status().problem).toBeUndefined();
    });

    test('taken away: the extras stop, what was chosen stays', () => {
        const frontRow = turnedOn(`exports.start = host => host.settings.set({ hall: 'Orion' });`);
        frontRow.removeLicence();
        expect(frontRow.status()).toEqual({ available: true, state: 'none' });
        expect(JSON.parse(fs.readFileSync(path.join(dir, 'front-row.json'), 'utf8'))).toEqual({
            settings: { hall: 'Orion' },
        });
    });

    test('the screens hear about a new setting, unless it is quiet', () => {
        const onChange = jest.fn();
        const settings =
            "host.routes.screens.post('/set', (req, res) => { host.settings.set(req.body, { quiet: !!req.query.quiet }); res.json(host.settings.get()); });";
        const frontRow = turnedOn(`exports.start = host => { ${settings} };`, { onChange });
        onChange.mockClear();
        return serve(frontRow)
            .post('/api/front-row/set?quiet=1')
            .send({ hall: 'Orion' })
            .expect(200, { hall: 'Orion' })
            .then(() => {
                expect(onChange).not.toHaveBeenCalled();
                return serve(frontRow).post('/api/front-row/set').send({ hall: 'Vega' });
            })
            .then(() => expect(onChange).toHaveBeenCalledTimes(1));
    });

    test('is a private file', () => {
        turnedOn();
        if (process.platform === 'win32') return;
        expect(fs.statSync(path.join(dir, 'front-row.json')).mode & 0o777).toBe(0o600);
    });
});

describe('the file', () => {
    test('needs a licence first', () => {
        expect(() => make().setPackage(makePackage(keys.pack))).toThrow(/licence first/);
    });

    test('one changed byte, a stranger or half a file: the version that runs stays', () => {
        const frontRow = turnedOn();
        const good = makePackage(keys.pack, { version: '2.0.0' });
        const before = fs.readFileSync(file());
        // Everywhere: the mark, the signature, the length, the header and the zip
        for (let at = 0; at < good.length; at += 7) {
            const changed = Buffer.from(good);
            changed[at] ^= 1;
            expect(() => frontRow.setPackage(changed)).toThrow();
        }
        for (const bad of [
            makePackage(strangers.pack),
            good.subarray(0, 200),
            Buffer.alloc(0),
            Buffer.concat([good, Buffer.from('x')]),
        ])
            expect(() => frontRow.setPackage(bad)).toThrow();
        expect(frontRow.status()).toMatchObject({ state: 'on', version: '1.0.0' });
        expect(fs.readFileSync(file()).equals(before)).toBe(true);
    });

    test('for another Posterrama says which of the two is too old', () => {
        const frontRow = turnedOn();
        expect(() => frontRow.setPackage(makePackage(keys.pack, { api: 99 }))).toThrow(
            /Update Posterrama first/
        );
    });

    test('may only use what was agreed', () => {
        const frontRow = make();
        frontRow.setLicence({ licence, ...BUYER });
        const server = `require('../../utils/deviceStore'); exports.start = () => {};`;
        expect(() => frontRow.setPackage(makePackage(keys.pack, { server }))).toThrow(
            'Front Row could not start'
        );
        expect(frontRow.status().state).toBe('no-file');
    });

    test('a newer one takes over without a restart, and the older one stops', async () => {
        const server = `exports.start = (host, { version }) => {
            host.onStop(() => host.log.info(version + ' stopped'));
            host.routes.screens.get('/now', (req, res) => res.json({ version }));
        };`;
        const frontRow = turnedOn(server);
        const web = serve(frontRow);
        await web.get('/api/front-row/now').expect({ version: '1.0.0' });
        frontRow.setPackage(makePackage(keys.pack, { server, version: '1.1.0' }));
        await web.get('/api/front-row/now').expect({ version: '1.1.0' });
        const said = logger.info.mock.calls.flat().filter(text => text.endsWith('stopped'));
        expect(said).toEqual(['[Front Row] 1.0.0 stopped']);
    });
});

describe('a mistake in the extras', () => {
    test('in a request is only an error of that request, without its details', async () => {
        const web = serve(turnedOn());
        const answer = await web.get('/api/front-row/broken').expect(500);
        expect(JSON.stringify(answer.body)).not.toContain('secret');
        await web.get('/api/front-row/now').expect(200);
    });

    test('that nobody caught stops the extras and nothing else', async () => {
        const frontRow = turnedOn(`exports.start = host => host.routes.screens.get('/error',
            (req, res) => res.json({ message: 'oops', stack: new Error('oops').stack }));`);
        const { body: error } = await serve(frontRow).get('/api/front-row/error');
        expect(frontRow.blame(new Error('from Posterrama itself'))).toBe(false);
        expect(frontRow.status().state).toBe('on');
        expect(frontRow.blame(error)).toBe(true);
        expect(frontRow.status()).toMatchObject({
            state: 'off',
            problem: 'Front Row stopped after an error',
        });
    });

    test('that takes Posterrama down twice keeps this version off, until there is another', () => {
        turnedOn().stop();
        // Posterrama is gone at once each time: nobody takes the mark away
        const start = () => {
            const frontRow = make();
            frontRow.begin();
            return frontRow;
        };
        expect(start().status().state).toBe('on');
        expect(start().status().state).toBe('on');
        const third = start();
        expect(third.status()).toMatchObject({ state: 'off' });
        expect(third.status().problem).toMatch(/stopped twice/);
        third.setPackage(makePackage(keys.pack, { version: '1.0.1' }));
        expect(third.status().state).toBe('on');
    });

    test('ordinary restarts are not counted', () => {
        turnedOn().stop();
        for (let i = 0; i < 5; i++) {
            const frontRow = make();
            frontRow.begin();
            expect(frontRow.status().state).toBe('on');
            frontRow.stop();
            expect(fs.existsSync(mark())).toBe(false);
        }
    });
});

describe('over the web', () => {
    test('nothing of the admin without a login', async () => {
        const web = serve(turnedOn());
        await web.get('/api/admin/front-row').expect(401);
        await web.put('/api/admin/front-row/licence').send({}).expect(401);
        await web.put('/api/admin/front-row/file').send('x').expect(401);
        await web.delete('/api/admin/front-row/licence').expect(401);
        await web.get('/api/front-row/admin/choices').expect(401);
        await web.get('/api/front-row/admin/choices').set('x-admin', '1').expect(200);
    });

    test('a licence and a file, and the answer never has the details that were filled in', async () => {
        const web = serve(make());
        const wrong = await web
            .put('/api/admin/front-row/licence')
            .set('x-admin', '1')
            .send({ licence, ...BUYER, order: 'PR-1' })
            .expect(400);
        expect(wrong.body.field).toBe('owner');
        await web
            .put('/api/admin/front-row/licence')
            .set('x-admin', '1')
            .send({ licence, ...BUYER })
            .expect(200);
        const done = await web
            .put('/api/admin/front-row/file')
            .set('x-admin', '1')
            .set('Content-Type', 'application/octet-stream')
            .send(makePackage(keys.pack, { files: { 'public/display.js': 'export const a = 1;' } }))
            .expect(200);
        expect(done.body.state).toBe('on');
        expect(JSON.stringify(done.body)).not.toMatch(/robin@example|1042/);
        await web
            .get('/front-row/display.js')
            .expect('Content-Type', /javascript/)
            .expect(200);
        // The part for the server is nobody's business
        await web.get('/front-row/server.js').expect(404);
        await web.get('/front-row/..%2Fserver.js').expect(404);
    });
});
