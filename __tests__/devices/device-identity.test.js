/** Which device a browser is, over the real routes and the real store */
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const request = require('supertest');

const HW = 'hw-same-tv-model';
const pass = (_req, _res, next) => next();
const original = process.env.DEVICES_STORE_PATH;
const file = () => process.env.DEVICES_STORE_PATH;
const stored = () => JSON.parse(fs.readFileSync(file(), 'utf8'));

const ALL_BUT_THE_CLOCK = /** @type {any[]} */ ([
    ...['nextTick', 'queueMicrotask', 'hrtime', 'performance'],
    ...['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    ...['setImmediate', 'clearImmediate'],
]);
const later = seconds => jest.setSystemTime(Date.now() + seconds * 1000);

let dir, app, store, profilesStore, wsHub;
beforeEach(() => {
    jest.resetModules();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-devices-'));
    process.env.DEVICES_STORE_PATH = path.join(dir, 'devices.json');
    // Only the clock is ours, everything else runs as usual
    jest.useFakeTimers({ now: Date.now(), doNotFake: ALL_BUT_THE_CLOCK });
    store = require('../../utils/deviceStore');
    wsHub = require('../../utils/wsHub');
    const logger = require('../../utils/logger');
    const { cacheManager, cacheMiddleware, initializeCache } = require('../../utils/cache');
    initializeCache(logger);
    cacheManager.clear();
    profilesStore = { getById: async id => ({ id, settings: { clockFormat: id } }) };

    app = express();
    app.set('trust proxy', true);
    app.use(express.json());
    app.use(
        '/api/devices',
        require('../../routes/devices')({
            deviceStore: store,
            wsHub,
            adminAuth: pass,
            adminAuthDevices: pass,
            testSessionShim: pass,
            deviceRegisterLimiter: pass,
            devicePairClaimLimiter: pass,
            logger,
            isDebug: false,
        })
    );
    app.use(
        '/get-config',
        require('../../routes/config-public')({
            config: { clockFormat: 'global' },
            validateGetConfigQuery: require('../../middleware/validate').validateGetConfigQuery,
            cacheMiddleware,
            isDebug: false,
            deviceStore: store,
            profilesStore,
        })
    );
});
afterEach(async () => {
    jest.useRealTimers();
    await store.flush();
    if (original === undefined) delete process.env.DEVICES_STORE_PATH;
    else process.env.DEVICES_STORE_PATH = original;
    fs.rmSync(dir, { recursive: true, force: true });
});

/** A TV: a cookie from the server, and an id and hardware id of the page itself */
const tv = (name, ip = `10.0.0.${name.length}`) => {
    const headers = {
        Cookie: `pr_iid=cookie-${name}`,
        'X-Install-Id': `page-${name}`,
        'X-Hardware-Id': HW,
        'X-Forwarded-For': ip,
    };
    const self = {
        headers,
        post: (route, body) => request(app).post(`/api/devices${route}`).set(headers).send(body),
        register: async () => Object.assign(self, (await self.post('/register', {})).body),
        beat: (status = {}) =>
            self.post('/heartbeat', { deviceId: self.deviceId, secret: self.secret, status }),
        // At the start of a page, before it knows its device id
        clock: async (query = '') =>
            (await request(app).get(`/get-config${query}`).set(headers)).body.clockFormat,
        pair: code => self.post('/pair', { code }),
    };
    return self;
};
const giveProfile = (device, profileId) => store.patchDevice(device.deviceId, { profileId });
const codeFor = async (id, options = {}) =>
    (await request(app).post(`/api/devices/${id}/pairing-code`).send(options)).body;

describe('settings of the right screen', () => {
    test('two identical TVs each get their own settings, also from one address', async () => {
        const left = await tv('left', '10.0.0.1').register();
        await left.beat();
        const right = await tv('right', '10.0.0.1').register();
        expect(right.deviceId).not.toBe(left.deviceId);
        await giveProfile(left, 'left');
        await giveProfile(right, 'right');
        expect(await left.clock()).toBe('left');
        expect(await right.clock()).toBe('right');
    });

    test('a screen that is connected with a code is the browser that used the code', async () => {
        const old = await tv('old', '10.0.0.1').register();
        await giveProfile(old, 'living-room');
        const fresh = tv('fresh', '10.0.0.1');
        const { code } = await codeFor(old.deviceId);
        Object.assign(fresh, (await fresh.pair(code)).body);
        expect(fresh.deviceId).toBe(old.deviceId);
        expect((await store.getAll()).map(d => d.installId)).toEqual(['cookie-fresh']);
        expect(await fresh.clock()).toBe('living-room');
        // The browser that had it before is nobody now, and does not get settings by its model
        await fresh.beat();
        expect(await old.clock()).toBe('global');
    });

    test('a screen connected by an older version becomes known when it reports', async () => {
        const twin = await tv('twin').register();
        await twin.beat();
        await giveProfile(twin, 'twin');
        const screen = await tv('screen').register();
        await giveProfile(screen, 'mine');
        await store.patchDevice(screen.deviceId, { installId: 'of-another-browser' });
        await screen.beat();
        expect(await screen.clock()).toBe('mine');
        expect(await store.getAll()).toHaveLength(2);
    });

    test('without browser data the hardware id only finds a single, silent screen', async () => {
        const screen = await tv('screen', '10.0.0.1').register();
        await giveProfile(screen, 'mine');
        const wiped = tv('wiped', '10.0.0.1');
        expect(await wiped.clock()).toBe('mine');
        // Somewhere else in the network
        expect(await tv('stranger', '10.0.0.66').clock()).toBe('global');
        // The screen turns out to be there, as another browser
        await screen.beat();
        expect(await wiped.clock('?nocache=1')).toBe('global');
        later(600);
        expect(await wiped.clock('?nocache=1')).toBe('mine');
        jest.spyOn(wsHub, 'isConnected').mockReturnValue(true);
        expect(await wiped.clock('?nocache=1')).toBe('global');
        wsHub.isConnected.mockReturnValue(false);
        // Which of two it is cannot be told
        await store.registerDevice({ installId: 'x', hardwareId: 'other', address: '10.0.0.1' });
        const [, second] = await store.getAll();
        await store.patchDevice(second.id, { hardwareId: HW });
        expect(await wiped.clock('?nocache=1')).toBe('global');
    });

    test('?nocache=1 and a cache buster give a fresh answer', async () => {
        const screen = await tv('screen').register();
        for (const query of ['', '?nocache=1', '?_t=5']) {
            expect(await screen.clock(query)).toBe('global');
        }
        await giveProfile(screen, 'changed');
        expect(await screen.clock()).toBe('global'); // kept for 30 seconds
        expect(await screen.clock('?nocache=1')).toBe('changed');
        expect(await screen.clock('?_t=5')).toBe('changed');
    });

    test('the settings of one display are not kept for everybody', async () => {
        const screen = await tv('screen').register();
        await giveProfile(screen, 'mine');
        const get = query => request(app).get(`/get-config${query}`);
        expect((await get(`?deviceId=${screen.deviceId}`)).body.clockFormat).toBe('mine');
        expect((await get('')).body.clockFormat).toBe('global');
    });
});

describe('pairing codes', () => {
    test('the same browser gets the same answer when it uses a code twice', async () => {
        const old = await tv('old').register();
        const fresh = tv('fresh');
        const { code } = await codeFor(old.deviceId);
        const answers = await Promise.all([fresh.pair(code), fresh.pair(code)]);
        expect(answers.map(a => a.status)).toEqual([200, 200]);
        expect(answers[1].body).toEqual(answers[0].body);
        Object.assign(fresh, answers[0].body);
        expect((await fresh.beat()).status).toBe(200);
        expect(await store.getAll()).toHaveLength(1);

        // Not another browser, and not after it expired
        expect((await tv('other').pair(code)).status).toBe(400);
        later(660);
        expect((await fresh.pair(code)).body.error).toBe('code_not_found_or_expired');
    });

    test('a code with a token works with the token only', async () => {
        const old = await tv('old').register();
        const fresh = tv('fresh');
        const { code, token } = await codeFor(old.deviceId, { requireToken: true });
        expect(token).toEqual(expect.any(String));
        expect((await fresh.pair(code)).body.error).toBe('claim_failed');
        const claim = () => fresh.post('/pair', { code, token });
        expect((await claim()).body.deviceId).toBe(old.deviceId);
        expect((await claim()).status).toBe(200);
        expect((await fresh.pair(code)).status).toBe(400);
        expect(await codeFor(old.deviceId)).not.toHaveProperty('token');
    });

    test.each(['abc', 0, -5, 1e300, null])('ttlMs %p is refused', async ttlMs => {
        const { deviceId } = await tv('old').register();
        const answer = await request(app)
            .post(`/api/devices/${deviceId}/pairing-code`)
            .send({ ttlMs });
        expect(answer.status).toBe(400);
        expect(answer.body).toMatchObject({ error: 'invalid_ttl', field: 'ttlMs' });
    });
});

describe('whether a screen is there', () => {
    const list = async () => (await request(app).get('/api/devices')).body.map(d => d.status);

    test('it goes offline by itself, unless it is still connected', async () => {
        const screen = await tv('screen').register();
        expect(await list()).toEqual(['unknown']);
        await screen.beat();
        later(60);
        expect(await list()).toEqual(['online']);
        later(120);
        const before = fs.readFileSync(file(), 'utf8');
        expect(await list()).toEqual(['offline']);
        for (const route of ['', '/preview']) {
            const answer = await request(app).get(`/api/devices/${screen.deviceId}${route}`);
            expect(answer.body.status).toBe('offline');
        }
        const status = require('../../utils/capabilityRegistry').get('device.status');
        const read = async () => status?.stateGetter(await store.getById(screen.deviceId));
        if (status) expect(await read()).toBe('offline');
        expect(fs.readFileSync(file(), 'utf8')).toBe(before);

        jest.spyOn(wsHub, 'isConnected').mockReturnValue(true);
        expect(await list()).toEqual(['online']);
        wsHub.isConnected.mockReturnValue(false);
        await screen.beat();
        expect(await list()).toEqual(['online']);
    });
});

describe('reports of screens', () => {
    const writes = () => fs.statSync(file()).ino; // every write is a new file

    test('are kept in memory, and written after a while or at shutdown', async () => {
        const screen = await tv('screen').register();
        await screen.beat({ mode: 'cinema', title: 'First' });
        const first = writes();
        for (const title of ['Second', 'Third']) {
            later(20);
            await screen.beat({ mode: 'cinema', title });
        }
        expect(writes()).toBe(first);
        const [device] = await store.getAll();
        expect(device.currentState.title).toBe('Third');
        expect(Date.parse(device.lastSeenAt)).toBe(Date.now());

        await store.flush();
        expect(writes()).not.toBe(first);
        expect(stored()[0].currentState.title).toBe('Third');
        const flushed = writes();
        await store.flush();
        expect(writes()).toBe(flushed);
    });

    test('are written every five minutes at most', async () => {
        const screen = await tv('screen').register();
        await screen.beat({ title: 'First' });
        jest.useFakeTimers({
            now: Date.now(),
            doNotFake: ALL_BUT_THE_CLOCK.filter(name => !/Timeout/.test(name)),
        });
        await store.updateHeartbeat(screen.deviceId, { currentState: { title: 'Second' } });
        jest.advanceTimersByTime(299 * 1000);
        await store.getAll();
        expect(stored()[0].currentState.title).toBe('First');
        jest.advanceTimersByTime(1000);
        // The disk takes real time, and on a busy machine more than a number of turns
        jest.useRealTimers();
        const latest = performance.now() + 4000;
        while (stored()[0].currentState.title === 'First' && performance.now() < latest) {
            await new Promise(resolve => setTimeout(resolve, 5));
        }
        expect(stored()[0].currentState.title).toBe('Second');
    });

    test('real changes are on disk right away', async () => {
        const screen = await tv('screen').register();
        await screen.beat({ mode: 'cinema' });
        await screen.beat({ mode: 'wallart' });
        expect(stored()[0].clientInfo.mode).toBe('wallart');
        await screen.beat({ mode: 'wallart', title: 'Only in memory' });
        await request(app).patch(`/api/devices/${screen.deviceId}`).send({ name: 'Kitchen' });
        expect(stored()[0]).toMatchObject({
            name: 'Kitchen',
            currentState: { title: 'Only in memory' },
        });
    });
});
