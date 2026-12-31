/** The settings of Kodi and Home Assistant: their secrets are never sent to the browser */
const express = require('express');
const request = require('supertest');
const createAdminConfigRouter = require('../../routes/admin-config');
const { checkConfigRanges } = require('../../config/range-validation');
const example = require('../../config.example.json');

afterEach(() => {
    delete process.env.HOME_ASSISTANT_TOKEN;
});

test('the admin only hears that there is a token', async () => {
    process.env.HOME_ASSISTANT_TOKEN = 'made-up-token';
    const app = express();
    app.use(
        createAdminConfigRouter({
            config: { reload: jest.fn(), mediaServers: [] },
            logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
            FIXED_LIMITS: {},
            readConfig: async () => ({ players: example.players }),
            readEnvFile: async () => ({}),
            asyncHandler: fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next),
            isAuthenticated: (req, res, next) => next(),
        })
    );
    const { body } = await request(app).get('/api/admin/config');
    expect(body.env).toEqual({ HOME_ASSISTANT_TOKEN: true });
    expect(JSON.stringify(body)).not.toContain('made-up-token');
});

test('everything is off in the example, and a port has to exist', () => {
    expect(example.players.kodi.enabled).toBe(false);
    expect(example.players.homeAssistant.enabled).toBe(false);
    expect(example.players.devices).toEqual([]);
    expect(example.cinema.nowPlaying).toMatchObject({ players: [], libraries: [], turnSeconds: 0 });
    const check = port =>
        JSON.stringify(checkConfigRanges({ ...example, players: { kodi: { port } } }, example));
    expect(check(8080)).not.toContain('port');
    expect(check(70000)).toContain('port');
});
