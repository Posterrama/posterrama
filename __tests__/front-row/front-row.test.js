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

describe('a licence that was withdrawn', () => {
    const REFUSES = `exports.start = () => { throw Object.assign(new Error('no'), { code: 'withdrawn' }); };`;

    test('stops when a newer version knows it, and does not go back to the older one', () => {
        const frontRow = turnedOn();
        frontRow.setPackage(makePackage(keys.pack, { server: REFUSES, version: '1.1.0' }));
        const refused = {
            state: 'refused',
            problem: expect.stringContaining('withdrawn'),
        };
        expect(frontRow.status()).toMatchObject(refused);
        expect(frontRow.forScreens()).toBeUndefined();
        // Also after a restart, and when somebody fills it in again
        const again = make();
        again.begin();
        expect(again.status()).toMatchObject(refused);
        again.removeLicence();
        expect(() => again.setLicence({ licence, ...BUYER })).toThrow(/withdrawn/);
        // Another licence does work
        const other = makeLicence(keys.sale, { id: 'PR-2026-000043' });
        again.setLicence({ licence: other, ...BUYER });
        expect(again.status().state).toBe('on');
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

    describe('that takes Posterrama down', () => {
        const HOUR = 60 * 60 * 1000;
        let now, booted;
        // Posterrama is gone at once each time: nobody says that it ended well
        const start = () => {
            const frontRow = make();
            frontRow.begin();
            return frontRow;
        };
        beforeEach(() => {
            now = Date.now();
            booted = now - 100 * HOUR;
            jest.spyOn(Date, 'now').mockImplementation(() => now);
            jest.spyOn(os, 'uptime').mockImplementation(() => (now - booted) / 1000);
            turnedOn().stop();
        });
        afterEach(() => jest.restoreAllMocks());

        test('three times keeps this version off, until there is another', () => {
            // Not only at once: also after twenty minutes each time it would go on for ever
            for (let i = 0; i < 3; i++) {
                expect(start().status().state).toBe('on');
                now += 19 * 60 * 1000;
            }
            const last = start();
            expect(last.status()).toMatchObject({ state: 'off' });
            expect(last.status().problem).toMatch(/three times/);
            last.setPackage(makePackage(keys.pack, { version: '1.0.1' }));
            expect(last.status().state).toBe('on');
        });

        test('long ago does not count any more', () => {
            for (let i = 0; i < 3; i++) start();
            expect(start().status().state).toBe('off');
            now += HOUR + 1;
            expect(start().status().state).toBe('on');
        });

        test('does not count when the power went off', () => {
            for (let i = 0; i < 5; i++) {
                now += 60000;
                booted = now - 30000;
                expect(start().status().state).toBe('on');
            }
        });

        test('does not count when Posterrama itself stopped, as with a port that is taken', () => {
            for (let i = 0; i < 5; i++) {
                const frontRow = start();
                expect(frontRow.status().state).toBe('on');
                frontRow.leaving();
            }
        });

        test('does count when an error came first that nobody knows', () => {
            for (let i = 0; i < 3; i++) {
                const frontRow = start();
                expect(frontRow.blame(new Error('from somewhere'))).toBe(false);
                frontRow.leaving();
            }
            expect(start().status().state).toBe('off');
        });

        test('goes back to the version before it, also after another restart', () => {
            const frontRow = start();
            frontRow.setPackage(makePackage(keys.pack, { version: '1.1.0' }));
            // That one was the first
            for (let i = 0; i < 2; i++) expect(start().status().version).toBe('1.1.0');
            const back = start();
            expect(back.status()).toEqual(
                expect.objectContaining({
                    state: 'on',
                    version: '1.0.0',
                    problem: 'Version 1.1.0 did not work on your server, so version 1.0.0 stays on',
                })
            );
            back.stop();
            expect(start().status().version).toBe('1.0.0');
        });
    });

    test('that comes late or twice never takes Posterrama down', async () => {
        const server = `exports.start = (host, { version }) => host.routes.screens.get('/error',
            (req, res) => res.json({ message: 'late', stack: new Error('late').stack }));`;
        const frontRow = turnedOn(server);
        const { body: error } = await serve(frontRow).get('/api/front-row/error');
        // From the version before this one: this one stays on
        frontRow.setPackage(makePackage(keys.pack, { version: '1.1.0' }));
        expect(frontRow.blame(error)).toBe(true);
        expect(frontRow.status()).toMatchObject({ state: 'on', version: '1.1.0' });
        frontRow.removeLicence();
        expect(frontRow.blame(error)).toBe(true);
    });

    test('in the cause of an error only, as with fetch(), is known too', async () => {
        const frontRow = turnedOn(`exports.start = host => host.routes.screens.get('/error',
            (req, res) => res.json({ message: 'x', stack: 'x', cause: { stack: new Error('y').stack } }));`);
        const { body: error } = await serve(frontRow).get('/api/front-row/error');
        expect(frontRow.blame(error)).toBe(true);
        expect(frontRow.status().state).toBe('off');
    });

    test('in a new version puts the one of before back at once', async () => {
        const frontRow = turnedOn();
        const server = `exports.start = host => host.routes.screens.get('/error',
            (req, res) => res.json({ message: 'oops', stack: new Error('oops').stack }));`;
        frontRow.setPackage(makePackage(keys.pack, { server, version: '1.1.0' }));
        const { body: error } = await serve(frontRow).get('/api/front-row/error');
        expect(frontRow.blame(error)).toBe(true);
        expect(frontRow.status()).toMatchObject({ state: 'on', version: '1.0.0' });
        expect(frontRow.status().problem).toMatch(/^Version 1.1.0 did not work/);
        await serve(frontRow).get('/api/front-row/now').expect({ version: '1.0.0' });
    });

    test('that says "no such file" is a mistake, and not a file that has yet to come', () => {
        const frontRow = make();
        frontRow.setLicence({ licence, ...BUYER });
        const server = `exports.start = () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }); };`;
        expect(() => frontRow.setPackage(makePackage(keys.pack, { server }))).toThrow(
            'Front Row could not start'
        );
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

describe('a disk that does not work', () => {
    /** Writing here fails, as on a full disk; half of it may be there */
    const full = part => {
        const write = fs.writeFileSync;
        jest.spyOn(fs, 'writeFileSync').mockImplementation((name, ...more) => {
            if (!String(name).includes(part)) return write(name, ...more);
            write(name, 'half');
            throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
        });
    };
    afterEach(() => jest.restoreAllMocks());

    test('the extras start, also when it cannot be written down that they do', () => {
        turnedOn().stop();
        full('front-row.starting');
        const frontRow = make();
        frontRow.begin();
        expect(frontRow.status()).toMatchObject({ state: 'on', version: '1.0.0' });
    });

    test('a newer version that cannot be saved does not run either, and it says why', () => {
        const frontRow = turnedOn();
        const before = fs.readFileSync(file());
        full('.prpack');
        expect(() => frontRow.setPackage(makePackage(keys.pack, { version: '1.1.0' }))).toThrow(
            /could not be saved on your server. Look whether its disk is full/
        );
        expect(frontRow.status()).toMatchObject({ state: 'on', version: '1.0.0' });
        expect(fs.readFileSync(file())).toEqual(before);
        expect(fs.existsSync(`${file()}.tmp`)).toBe(false);
    });

    test('a damaged file gives way to the version of before', () => {
        const frontRow = turnedOn();
        frontRow.setPackage(makePackage(keys.pack, { version: '1.1.0' }));
        frontRow.stop();
        fs.truncateSync(file(), 200);
        const later = make();
        later.begin();
        expect(later.status()).toMatchObject({ state: 'on', version: '1.0.0' });
    });

    test('settings on a disk that is slow to come up are read a moment later', async () => {
        turnedOn().stop();
        const read = fs.readFileSync;
        let isDown = true;
        jest.spyOn(fs, 'readFileSync').mockImplementation((name, ...rest) => {
            if (isDown && String(name).endsWith('front-row.json'))
                throw Object.assign(new Error('not now'), { code: 'EIO' });
            return read(name, ...rest);
        });
        const frontRow = make({ soon: () => 20 });
        frontRow.begin();
        expect(frontRow.status().state).toBe('none');
        isDown = false;
        await new Promise(resolve => setTimeout(resolve, 100));
        expect(frontRow.status().state).toBe('on');
        jest.restoreAllMocks();
    });

    test('screens that were merged keep what was chosen for them', async () => {
        const frontRow = turnedOn();
        frontRow.stop();
        const settings = path.join(dir, 'front-row.json');
        const before = JSON.parse(fs.readFileSync(settings, 'utf8'));
        const chosen = (one, other) => ({
            board: { screens: [one, other] },
            looks: { [one]: 'hall' },
            house: { screens: [{ id: one, name: 'Hall' }] },
        });
        fs.writeFileSync(
            settings,
            JSON.stringify({ ...before, settings: chosen('old-id', 'new-id') })
        );
        const next = make();
        next.begin();
        next.replaceScreen('nobody', 'new-id');
        next.replaceScreen('old-id', 'new-id');
        expect(JSON.parse(fs.readFileSync(settings, 'utf8')).settings).toEqual({
            ...chosen('new-id', 'other'),
            board: { screens: ['new-id'] },
        });
        expect(next.status().state).toBe('on');
        const { body } = await serve(next).get('/api/front-row/admin/choices').set('x-admin', '1');
        expect(body.board.screens).toEqual(['new-id']);
    });

    test('settings that nobody can read are kept, and it says so without a detail of the buyer', () => {
        turnedOn().stop();
        const settings = path.join(dir, 'front-row.json');
        const damaged = fs
            .readFileSync(settings, 'utf8')
            .replace(`"${BUYER.mail}"`, `${BUYER.mail}"`);
        fs.writeFileSync(settings, damaged);
        const frontRow = make();
        frontRow.begin();
        expect(frontRow.status()).toMatchObject({
            state: 'none',
            problem: expect.stringMatching(/^Your licence and settings could not be read/),
        });
        expect(JSON.stringify(logger.error.mock.calls)).not.toMatch(/robin/i);
        frontRow.setLicence({ licence, ...BUYER });
        expect(frontRow.status()).toMatchObject({ state: 'on' });
        expect(frontRow.status().problem).toBeUndefined();
        const kept = fs.readdirSync(dir).find(name => /^front-row\.json\.damaged-\d+$/.test(name));
        expect(fs.readFileSync(path.join(dir, kept), 'utf8')).toBe(damaged);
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
