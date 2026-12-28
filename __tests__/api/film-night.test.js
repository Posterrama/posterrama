/**
 * Film night over the API: who may use it, and what the screens get to know about it. Only the
 * file with the settings is made up.
 */
const express = require('express');
const request = require('supertest');

const mockFile = { content: {} };
jest.mock('../../lib/config-helpers', () => ({
    ...jest.requireActual('../../lib/config-helpers'),
    readConfig: async () => JSON.parse(JSON.stringify(mockFile.content)),
    writeConfig: async (next, config) => {
        mockFile.content = JSON.parse(JSON.stringify(next));
        Object.assign(config, mockFile.content);
    },
}));
const { filmNight } = require('../../lib/film-night-runner');
const registry = require('../../utils/capabilityRegistry');

let app;
let config;
let loggedIn;
let cleared;
const hall = { id: 'hall', settingsOverride: { cinema: { header: { text: 'Hello' } } } };

beforeEach(() => {
    mockFile.content = {
        mediaServers: [{ type: 'plex', name: 'Den', enabled: true }],
        wallartMode: { enabled: true },
        cinema: { nowPlaying: { enabled: false } },
        clockWidget: true,
    };
    config = JSON.parse(JSON.stringify(mockFile.content));
    loggedIn = true;
    cleared = [];
    global.__posterramaSessionsPoller = {
        getSessions: () => ({
            isActive: true,
            sessions: [
                { ratingKey: '7', type: 'movie', title: 'A Lighthouse for Two', username: 'ada' },
            ],
        }),
    };
    app = express();
    app.use(express.json());
    const asyncHandler = fn => (req, res, next) => fn(req, res, next).catch(next);
    app.use(
        require('../../routes/film-night')({
            config,
            isAuthenticated: (req, res, next) => (loggedIn ? next() : res.status(401).end()),
            asyncHandler,
            cacheManager: { clear: what => cleared.push(what) },
        })
    );
    const deviceStore = {
        getById: async id => (id === 'hall' ? hall : null),
        findByInstallId: async () => null,
        getAll: async () => [hall],
    };
    app.use(
        '/get-config',
        require('../../routes/config-public')({
            config,
            validateGetConfigQuery: (req, res, next) => next(),
            cacheMiddleware: () => (req, res, next) => next(),
            isDebug: false,
            deviceStore,
            profilesStore: { getById: async () => null },
        })
    );
    app.use(
        require('../../routes/sessions')({
            config,
            isAuthenticated: (req, res, next) => next(),
            asyncHandler,
            deviceStore,
            profilesStore: { getAll: async () => [] },
            getPoller: () => global.__posterramaSessionsPoller,
        })
    );
});
afterEach(async () => {
    await filmNight().stop();
    filmNight().close();
    delete global.__posterramaSessionsPoller;
});

const start = wish => request(app).post('/api/film-night/start').send(wish);
const change = part => request(app).put('/api/film-night').send(part);
const screen = async id =>
    (await request(app).get('/get-config').set('X-Device-Id', id).expect(200)).body;

test('nobody without a login can see, change, start or end it', async () => {
    await change({ screens: ['hall'] }).expect(200);
    loggedIn = false;
    await request(app).get('/api/film-night').expect(401);
    await change({ time: '21:00' }).expect(401);
    await start({ now: true }).expect(401);
    await request(app).post('/api/film-night/stop').expect(401);
    expect(filmNight().isOn()).toBe(false);
    expect(mockFile.content.filmNight).toEqual({ screens: ['hall'] });
});

test('what is wrong is said with its field, and nothing is stored', async () => {
    const { body } = await change({ nightAt: 'late' }).expect(400);
    expect(body.field).toBe('nightAt');
    expect((await start({ now: true }).expect(400)).body.error).toMatch(/Choose a screen/);
    expect(mockFile.content.filmNight).toBeUndefined();
});

test('a screen that takes part goes along and gets its own settings back', async () => {
    const before = await screen('hall');
    await change({ screens: ['hall'] }).expect(200);
    expect(await screen('hall')).toEqual(before);

    const { body } = await start({ now: true, zone: 'Europe/Amsterdam' }).expect(200);
    expect(body.evening).toMatchObject({
        step: 'film',
        playing: { title: 'A Lighthouse for Two' },
    });
    expect(cleared).toContain('GET');
    const during = await screen('hall');
    expect(during).toMatchObject({
        cinemaMode: true,
        filmNight: { step: 'film' },
        cinema: { header: { text: 'Now Showing' }, nowPlaying: { enabled: true, only: '7' } },
    });
    // Another screen, and a browser that nobody knows
    expect((await screen('kitchen')).filmNight).toBeUndefined();
    expect((await request(app).get('/get-config')).body.cinemaMode).toBeFalsy();
    // Its own settings, those in the file and everything else there stay as they are
    expect(hall.settingsOverride).toEqual({ cinema: { header: { text: 'Hello' } } });
    const { filmNight: stored, ...rest } = mockFile.content;
    expect(rest).toMatchObject({ wallartMode: { enabled: true }, clockWidget: true });
    expect(stored.evening.begun).toBe(true);

    await request(app).post('/api/film-night/stop').expect(200);
    expect(await screen('hall')).toEqual(before);
    expect(mockFile.content.filmNight).toEqual({ screens: ['hall'] });
});

test('screens hear what is playing while the film is on, also when Now playing is off', async () => {
    const heard = async () =>
        (await request(app).get('/api/plex/sessions').expect(200)).body.sessions;
    expect(await heard()).toEqual([]);
    await change({ screens: ['hall'] });
    await start({ now: true });
    const [film] = await heard();
    expect(film.title).toBe('A Lighthouse for Two');
    // Not who is watching
    expect(film.username).toBeFalsy();
    await request(app).post('/api/film-night/stop').expect(200);
    expect(await heard()).toEqual([]);
});

test('the evening itself never comes along with the settings', async () => {
    await change({ screens: ['hall'] });
    const { body } = await start({ now: true }).expect(200);
    expect(body.settings.evening).toBeUndefined();
    expect(body.settings.screens).toEqual(['hall']);
});

test('Home Assistant has a switch, only on the screens that take part', async () => {
    registry.init?.();
    const has = id =>
        registry.getAvailableCapabilities({ id }).some(c => c.id === 'filmNight.toggle');
    expect(has('hall')).toBe(false);
    await change({ screens: ['hall'] });
    expect(has('hall')).toBe(true);
    expect(has('kitchen')).toBe(false);
    const toggle = registry.get('filmNight.toggle');
    await toggle.commandHandler('hall', 'ON');
    expect(toggle.stateGetter(hall)).toBe(true);
    await toggle.commandHandler('hall', 'OFF');
    expect(toggle.stateGetter(hall)).toBe(false);
});
