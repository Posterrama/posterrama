/** The players to choose from, and connecting Kodi and Home Assistant */
const express = require('express');
const request = require('supertest');
const { startFakeKodi, startFakeHomeAssistant } = require('../../test-support/fakePlayers');
const { startFakeKaleidescape } = require('../../test-support/fakeKaleidescape');

let mockStored;
jest.mock('../../lib/config-helpers', () => ({
    ...jest.requireActual('../../lib/config-helpers'),
    readConfig: async () => mockStored,
}));
const createPlayersRouter = require('../../routes/players');

const plex = { type: 'plex', name: 'Home', enabled: true };
const PLEX = {
    '/devices': {
        Device: [
            { id: 5, name: 'Bedroom', clientIdentifier: 'bed', platform: 'tvOS' },
            { id: 6, name: 'Old phone', clientIdentifier: 'old' },
        ],
    },
    '/library/sections': {
        Directory: [
            { type: 'movie', title: 'Films' },
            { type: 'photo', title: 'Holiday' },
        ],
    },
};
let query;
const build = config => {
    const app = express();
    app.use(
        createPlayersRouter({
            config,
            isAuthenticated: (req, res, next) =>
                req.headers['x-api-key'] === 'good' ? next() : res.status(401).end(),
            asyncHandler: fn => (req, res, next) => fn(req, res, next).catch(next),
            getPlexClient: async () => ({ query }),
            getJellyfinClient: jest.fn(),
        })
    );
    app.use((error, _req, res, _next) =>
        res.status(error.statusCode || 500).json({ error: error.message })
    );
    return app;
};

beforeEach(() => {
    mockStored = {};
    query = jest.fn(async path => ({
        MediaContainer: PLEX[path] || {
            Metadata: [{ deviceID: 5, viewedAt: Date.now() / 1000 - 3600 }],
        },
    }));
    const now = Date.now();
    global.__posterramaSeenPlayers = {
        list: () => [
            { id: 'plex:film-room', name: 'Film room', source: 'plex', seen: now },
            { id: 'jellyfin:tv', name: 'Attic', source: 'jellyfin', seen: now },
            { id: 'kodi:player', name: 'Kodi', source: 'kodi', seen: now },
        ],
    };
    global.__posterramaSessionsPoller = {
        getSessions: () => ({ sessions: [{ playerId: 'plex:film-room' }] }),
    };
});
afterEach(() => {
    delete global.__posterramaSeenPlayers;
    delete global.__posterramaSessionsPoller;
    delete process.env.KODI_PASSWORD;
    delete process.env.HOME_ASSISTANT_TOKEN;
});

const list = async config =>
    (await request(build(config)).get('/api/players').set('X-API-Key', 'good')).body;

test('gives the players of what is connected, also the ones that are off', async () => {
    const { players, libraries } = await list({ mediaServers: [plex] });
    expect(players).toEqual([
        { id: 'plex:film-room', name: 'Film room', source: 'plex', playing: true },
        { id: 'plex:bed', name: 'Bedroom', source: 'plex', detail: 'tvOS', playing: false },
    ]);
    expect(libraries).toEqual(['Films']);
});

test('Kodi and the chosen players of Home Assistant are there when they are in use', async () => {
    process.env.HOME_ASSISTANT_TOKEN = 'made-up';
    const { players } = await list({
        players: {
            kodi: { enabled: true, hostname: 'attic' },
            homeAssistant: { enabled: true, url: 'http://ha', entities: ['media_player.big_tv'] },
        },
    });
    expect(players.map(one => [one.id, one.name])).toEqual([
        ['kodi:player', 'Kodi'],
        ['homeassistant:media_player.big_tv', 'big tv'],
    ]);
});

test('the players of a home cinema are there with their own names, also when they are off', async () => {
    const one = { type: 'kaleidescape', enabled: true, hostname: '192.168.1.40' };
    const { players } = await list({
        players: {
            devices: [
                { ...one, id: 'one', name: 'Film room' },
                { ...one, id: 'two' },
                { ...one, id: 'three', enabled: false },
            ],
        },
    });
    expect(players).toEqual([
        {
            id: 'kaleidescape:one',
            name: 'Film room',
            source: 'kaleidescape',
            playing: false,
        },
        { id: 'kaleidescape:two', name: 'Kaleidescape', source: 'kaleidescape', playing: false },
    ]);
});

test('a Plex that does not answer still leaves the players that were seen', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    query = () => new Promise(() => {});
    const answer = list({ mediaServers: [plex] });
    const timer = setImmediateLoop(() => jest.advanceTimersByTime(500));
    expect((await answer).players.map(one => one.name)).toEqual(['Film room']);
    timer.stop();
    jest.useRealTimers();
});
function setImmediateLoop(run) {
    let on = true;
    const next = () => {
        if (!on) return;
        run();
        setImmediate(next);
    };
    next();
    return { stop: () => (on = false) };
}

test('is for the admin only', async () => {
    const app = build({ mediaServers: [plex] });
    expect((await request(app).get('/api/players')).status).toBe(401);
    expect((await request(app).post('/api/admin/test-player').send({})).status).toBe(401);
});

describe('connecting', () => {
    const connect = body =>
        request(build({})).post('/api/admin/test-player').set('X-API-Key', 'good').send(body);

    test('Kodi, with what is typed or with the stored password', async () => {
        const kodi = await startFakeKodi();
        try {
            const { hostname, port, username } = kodi.settings;
            const typed = { type: 'kodi', hostname, port, username, password: kodi.password };
            expect((await connect(typed)).body).toEqual({
                success: true,
                message: 'Kodi 21.1 answers',
            });
            mockStored = { players: { kodi: kodi.settings } };
            process.env.KODI_PASSWORD = kodi.password;
            expect((await connect({ type: 'kodi' })).status).toBe(200);
            const wrong = await connect({ type: 'kodi', password: 'other-secret' });
            expect(wrong.status).toBe(400);
            expect(wrong.body.error).toBe(
                'Kodi does not accept the user name and password. Is it right, and still valid?'
            );
        } finally {
            await kodi.stop();
        }
    });

    test('Home Assistant also gives its players', async () => {
        const home = await startFakeHomeAssistant();
        try {
            const { url } = home.settings;
            const { body } = await connect({ type: 'homeassistant', url, token: home.token });
            expect(body.players.map(one => one.name)).toEqual(['Bedroom', 'Film room', 'Kitchen']);
            expect((await connect({ type: 'homeassistant', url })).body.error).toBe(
                'Type the token first'
            );
            const { status, body: wrong } = await connect({
                type: 'homeassistant',
                url,
                token: 'other-secret',
            });
            expect(status).toBe(400);
            expect(wrong.error).toContain('Home Assistant does not accept the token');
        } finally {
            await home.stop();
        }
    });

    test('Kaleidescape: the player, one in standby, and the server that keeps the films', async () => {
        const player = await startFakeKaleidescape();
        try {
            const { hostname, port } = player.settings;
            const ask = async () => (await connect({ type: 'kaleidescape', hostname, port })).body;
            expect(await ask()).toEqual({
                success: true,
                message: 'Kaleidescape Strato “Film room” answers',
            });
            player.isOn = false;
            expect((await ask()).message).toBe('Kaleidescape answers, and is in standby now');
            Object.assign(player, { isOn: true, isServer: true });
            expect((await ask()).error).toContain('Type the address of the player itself');
            expect(player.forbidden).toEqual([]);
        } finally {
            await player.stop();
        }
    });

    test('the port may be typed with the address', async () => {
        const player = await startFakeKaleidescape();
        try {
            const hostname = `127.0.0.1:${player.settings.port}`;
            expect((await connect({ type: 'kaleidescape', hostname })).body.success).toBe(true);
        } finally {
            await player.stop();
        }
    });

    test('says in words what is wrong', async () => {
        const error = async body => (await connect(body)).body.error;
        expect(await error({ type: 'plex' })).toBe('Choose which kind of player it is');
        expect(await error({ type: 'constructor' })).toBe('Choose which kind of player it is');
        expect(await error({ type: 'kaleidescape' })).toBe('Type the address first');
        expect(await error({ type: 'kaleidescape', hostname: '127.0.0.1', port: 1 })).toContain(
            'Nothing answers at 127.0.0.1:1'
        );
        expect(await error({ type: 'kodi' })).toBe('Type the address first');
        expect(await error({ type: 'kodi', hostname: '127.0.0.1', port: 1 })).toContain(
            'Nothing answers at 127.0.0.1:1'
        );
    });
});
