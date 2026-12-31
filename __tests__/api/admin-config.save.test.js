const express = require('express');
const request = require('supertest');
const createAdminConfigRouter = require('../../routes/admin-config');
const deepMerge = require('../../utils/deep-merge');
const { checkConfigRanges } = require('../../config/range-validation');

const clone = value => JSON.parse(JSON.stringify(value));

/** The real router with config.json and .env kept in memory */
function setup(stored, deps = {}) {
    const state = { config: clone(stored), env: {} };
    class ApiError extends Error {
        constructor(statusCode, message) {
            super(message);
            this.statusCode = statusCode;
        }
    }
    const app = express();
    app.use(
        createAdminConfigRouter({
            config: { reload: jest.fn(), mediaServers: stored.mediaServers || [] },
            logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
            isDebug: false,
            FIXED_LIMITS: {},
            readConfig: async () => clone(state.config),
            writeConfig: async next => {
                state.config = clone(next);
            },
            readEnvFile: async () => ({}),
            writeEnvFile: async env => Object.assign(state.env, env),
            restartPM2ForEnvUpdate: jest.fn(),
            ApiError,
            asyncHandler: fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next),
            isAuthenticated: (req, res, next) => next(),
            ...deps,
        })
    );
    app.use((error, req, res, _next) =>
        res.status(error.statusCode || 500).json({ error: error.message })
    );
    const load = async () => (await request(app).get('/api/admin/config')).body.config;
    const save = (config, env = {}) => request(app).post('/api/admin/config').send({ config, env });
    return { state, load, save };
}

test('opening and saving the settings keeps every stored secret and never shows it', async () => {
    const { state, load, save } = setup({
        mediaServers: [
            {
                type: 'romm',
                name: 'R',
                enabled: true,
                url: 'http://romm.lan',
                username: 'u',
                password: 'romm-secret',
            },
        ],
        mqtt: { enabled: true, broker: { host: 'mq.lan', port: 1883, password: 'mqtt-secret' } },
    });
    const shown = await load();
    expect(JSON.stringify(shown)).not.toMatch(/romm-secret|mqtt-secret/);
    expect((await save(shown)).status).toBe(200);
    expect(state.config.mediaServers[0].password).toBe('romm-secret');
    expect(state.config.mqtt.broker.password).toBe('mqtt-secret');
});

test('a masked value never overwrites a token in .env', async () => {
    const { state, save } = setup({});
    await save({}, { PLEX_TOKEN: '••••••••', JELLYFIN_API_KEY: 'new-key', DEBUG: 'true' });
    expect(state.env).toEqual({ JELLYFIN_API_KEY: 'new-key', DEBUG: 'true' });
});

test('a refused .env value saves nothing at all', async () => {
    const { state, save } = setup({ clockWidget: true });
    const res = await save({ clockWidget: false }, { PLEX_TOKEN: 'a\nADMIN_USERNAME=evil' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/PLEX_TOKEN must not contain line breaks/);
    expect(state).toEqual({ config: { clockWidget: true }, env: {} });
});

test('the settings of sources that are gone stay as they are, unseen and unused', async () => {
    const gone = {
        tmdbSource: { enabled: true, category: 'popular', apiKey: 'made-up-secret' },
        streamingSources: [{ enabled: true, category: 'streaming_hbo', watchRegion: 'NL' }],
    };
    const { state, load, save } = setup({ ...gone, clockWidget: true });
    const shown = await load();
    expect(shown).not.toHaveProperty('tmdbSource');
    expect(shown).not.toHaveProperty('streamingSources');
    expect((await save({ ...shown, clockWidget: false })).status).toBe(200);
    expect(state.config).toMatchObject({ ...gone, clockWidget: false });
    // An admin page that was open during the update still sends them
    const old = {
        tmdbSource: { enabled: false, apiKey: null },
        streamingSources: { region: 'US' },
    };
    expect((await save(old)).status).toBe(200);
    expect(state.config).toMatchObject(gone);
});

test('rootRoute.defaultMode null removes the stored value', async () => {
    const { state, save } = setup({ rootRoute: { behavior: 'redirect', defaultMode: 'wallart' } });
    await save({ rootRoute: { behavior: 'landing', defaultMode: null } });
    expect(state.config.rootRoute).toEqual({ behavior: 'landing' });
});

test('after every save the screens ask for their settings, and only Look says another mode', async () => {
    const wsHub = { broadcast: jest.fn(() => true) };
    const { save } = setup(
        { cinemaMode: false, rootRoute: { behavior: 'redirect', defaultMode: 'wallart' } },
        { wsHub }
    );
    const asks = { kind: 'config-updated', payload: {} };
    // Older settings can have this one: it is no other mode, the screens would come back at once
    const old = await save({ rootRoute: { behavior: 'redirect', defaultMode: 'cinema' } });
    expect(old.body.modeChanged).toBe(false);
    expect(wsHub.broadcast.mock.calls).toEqual([[asks]]);
    const look = await save({ cinemaMode: true });
    expect(look.body).toMatchObject({ modeChanged: true, targetMode: 'cinema' });
    expect(wsHub.broadcast.mock.calls).toEqual([[asks], [asks]]);
});

test('rottenTomatoesMinimumScore accepts 0 to 100', () => {
    const check = value => checkConfigRanges({ rottenTomatoesMinimumScore: value }, {}).errors;
    expect(check(100)).toEqual([]);
    expect(check(101)).toHaveLength(1);
});

test('deep merge does not reach the object prototype', () => {
    deepMerge(
        {},
        JSON.parse('{"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":1}}}')
    );
    expect({}.polluted).toBeUndefined();
});

describe('a save that changes which titles are shown', () => {
    const server = {
        type: 'plex',
        name: 'Home',
        enabled: true,
        hostname: 'plex.lan',
        port: 32400,
        tokenEnvVar: 'PLEX_TOKEN',
        movieLibraryNames: ['Films'],
    };
    const stored = {
        mediaServers: [server],
        libraryLimits: { movies: 300, shows: 100 },
        rottenTomatoesMinimumScore: 0,
        clockWidget: true,
    };
    const save = async (change, env) => {
        const refreshMedia = jest.fn(() => new Promise(() => {}));
        const app = setup(stored, { refreshMedia });
        const { body, status } = await app.save({ ...stored, ...change }, env);
        expect(status).toBe(200);
        expect(refreshMedia).toHaveBeenCalledTimes(body.mediaRefreshing ? 1 : 0);
        return body.mediaRefreshing;
    };

    test.each([
        ['another library', { mediaServers: [{ ...server, movieLibraryNames: ['Kids'] }] }],
        ['a limit', { libraryLimits: { movies: 500, shows: 100 } }],
        ['a minimum score', { rottenTomatoesMinimumScore: 60 }],
        ['what is coming', { comingSoon: { enabled: true, daysAhead: 30 } }],
        ['a folder', { localDirectory: { enabled: true } }],
    ])('%s: refreshes at once, without waiting for it', async (_name, change) => {
        expect(await save(change)).toBe(true);
    });

    test('so does a new token', async () => {
        expect(await save({}, { PLEX_TOKEN: 'new' })).toBe(true);
        expect(await save({}, { DEBUG: 'true' })).toBe(false);
    });

    test('so do games instead of films, and the way back', async () => {
        expect(await save({ wallartMode: { gamesOnly: true } })).toBe(true);
        stored.wallartMode = { gamesOnly: true };
        expect(await save({ wallartMode: { gamesOnly: true, density: 'high' } })).toBe(false);
        expect(await save({ wallartMode: { gamesOnly: false } })).toBe(true);
        delete stored.wallartMode;
    });

    test('looks do not', async () => {
        expect(await save({})).toBe(false);
        expect(await save({ tmdbSource: { enabled: true } })).toBe(false);
        expect(await save({ clockWidget: false, wallartMode: { enabled: true } })).toBe(false);
    });
});

test('a save is told to other open admin pages, a refused one is not', async () => {
    const broadcastAdminEvent = jest.fn();
    const { save } = setup({ clockWidget: true }, { broadcastAdminEvent });
    await save({ clockWidget: false }, { PLEX_TOKEN: 'a\nb' });
    expect(broadcastAdminEvent).not.toHaveBeenCalled();
    await save({ clockWidget: false });
    expect(broadcastAdminEvent).toHaveBeenCalledWith(
        'config-updated',
        expect.objectContaining({ source: 'settings' })
    );
});
