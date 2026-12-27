const express = require('express');
const request = require('supertest');
const createAdminConfigRouter = require('../../routes/admin-config');
const deepMerge = require('../../utils/deep-merge');
const { checkConfigRanges } = require('../../config/range-validation');

const clone = value => JSON.parse(JSON.stringify(value));

/** The real router with config.json and .env kept in memory */
function setup(stored) {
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
        tmdbSource: { enabled: true, apiKey: 'tmdb-secret' },
        mqtt: { enabled: true, broker: { host: 'mq.lan', port: 1883, password: 'mqtt-secret' } },
    });
    const shown = await load();
    expect(JSON.stringify(shown)).not.toMatch(/romm-secret|tmdb-secret|mqtt-secret/);
    expect((await save(shown)).status).toBe(200);
    expect(state.config.mediaServers[0].password).toBe('romm-secret');
    expect(state.config.tmdbSource.apiKey).toBe('tmdb-secret');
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

test('streaming choices survive when streaming is turned off', async () => {
    const { state, load, save } = setup({ streamingSources: [] });
    const shown = await load();
    await save({
        ...shown,
        streamingSources: {
            enabled: true,
            region: 'NL',
            minRating: 6,
            netflix: true,
            disney: true,
        },
    });
    const on = await load();
    expect(on.streamingSources).toMatchObject({ enabled: true, region: 'NL', netflix: true });
    await save({ ...on, streamingSources: { ...on.streamingSources, enabled: false } });
    expect(state.config.streamingSources.every(source => source.enabled === false)).toBe(true);
    const off = await load();
    expect(off.streamingSources).toMatchObject({
        enabled: false,
        region: 'NL',
        netflix: true,
        disney: true,
    });
});

test('rootRoute.defaultMode null removes the stored value', async () => {
    const { state, save } = setup({ rootRoute: { behavior: 'redirect', defaultMode: 'wallart' } });
    await save({ rootRoute: { behavior: 'landing', defaultMode: null } });
    expect(state.config.rootRoute).toEqual({ behavior: 'landing' });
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
