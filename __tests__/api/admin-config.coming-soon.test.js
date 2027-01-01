/** The settings of Radarr and Sonarr: the key stays on the server, and the connection test */
const express = require('express');
const http = require('http');
const request = require('supertest');
const createAdminConfigRouter = require('../../routes/admin-config');
const { checkConfigRanges } = require('../../config/range-validation');
const example = require('../../config.example.json');

const clone = value => JSON.parse(JSON.stringify(value));

function setup(stored) {
    const state = { config: clone(stored), refreshed: 0 };
    class ApiError extends Error {
        constructor(statusCode, message) {
            super(message);
            this.statusCode = statusCode;
        }
    }
    const app = express();
    app.use(
        createAdminConfigRouter({
            config: { reload: jest.fn(), mediaServers: [] },
            logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
            isDebug: false,
            FIXED_LIMITS: {},
            readConfig: async () => clone(state.config),
            writeConfig: async next => {
                state.config = clone(next);
            },
            readEnvFile: async () => ({}),
            writeEnvFile: jest.fn(),
            restartPM2ForEnvUpdate: jest.fn(),
            refreshMedia: async () => {
                state.refreshed++;
            },
            ApiError,
            asyncHandler: fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next),
            isAuthenticated: (req, res, next) => next(),
        })
    );
    app.use((error, req, res, _next) =>
        res.status(error.statusCode || 500).json({ error: error.message })
    );
    return {
        state,
        load: async () => (await request(app).get('/api/admin/config')).body.config,
        save: config => request(app).post('/api/admin/config').send({ config, env: {} }),
        test: body => request(app).post('/api/admin/test-arr').send(body),
    };
}

const radarr = extra => ({
    type: 'radarr',
    enabled: true,
    url: 'http://radarr.lan:7878',
    apiKey: 'radarr-secret',
    ...extra,
});
const sonarr = extra => ({
    type: 'sonarr',
    enabled: true,
    url: 'http://sonarr.lan:8989',
    apiKey: 'sonarr-secret',
    ...extra,
});

test('the keys never go to the browser and survive a save', async () => {
    const { state, load, save } = setup({
        comingSoon: { enabled: true, daysAhead: 60, sources: [radarr(), sonarr()] },
    });
    const shown = await load();
    expect(JSON.stringify(shown)).not.toContain('secret');
    expect(shown.comingSoon.sources[0].apiKey).toBe(true);

    // Radarr is taken away and Sonarr moves to another address
    const next = {
        ...shown.comingSoon,
        sources: [{ ...shown.comingSoon.sources[1], url: 'http://b' }],
    };
    const { body } = await save({ comingSoon: next });
    expect(body.mediaRefreshing).toBe(true);
    expect(state.refreshed).toBe(1);
    expect(state.config.comingSoon.sources).toEqual([sonarr({ url: 'http://b' })]);

    await save({ comingSoon: { ...next, sources: [{ ...next.sources[0], apiKey: 'new-key' }] } });
    expect(state.config.comingSoon.sources[0].apiKey).toBe('new-key');
    await save({ comingSoon: { ...next, sources: [{ ...next.sources[0], apiKey: '' }] } });
    expect(state.config.comingSoon.sources[0].apiKey).toBe('');
});

test('a masked key that was never stored does not become a setting', async () => {
    const { state, save } = setup({});
    await save({ comingSoon: { enabled: true, sources: [radarr({ apiKey: true })] } });
    expect(state.config.comingSoon.sources[0].apiKey).toBe('');
});

test('days ahead and the number of titles stay within bounds; it is off in the example', () => {
    expect(example.comingSoon).toEqual({
        enabled: false,
        daysAhead: 60,
        maxItems: 20,
        sources: [],
    });
    const check = comingSoon => checkConfigRanges({ ...example, comingSoon }, example);
    expect(JSON.stringify(check({ ...example.comingSoon, daysAhead: 365 }))).not.toContain(
        'daysAhead'
    );
    expect(JSON.stringify(check({ ...example.comingSoon, daysAhead: 366 }))).toContain('daysAhead');
    expect(JSON.stringify(check({ ...example.comingSoon, maxItems: 0 }))).toContain('maxItems');
});

describe('testing the connection', () => {
    let server;
    let keys;
    let url;
    beforeEach(async () => {
        keys = [];
        server = http.createServer((req, res) => {
            keys.push(req.headers['x-api-key']);
            res.writeHead(req.headers['x-api-key'] === 'radarr-secret' ? 200 : 401);
            res.end('{"appName":"Radarr","version":"5.1.0"}');
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        url = `http://127.0.0.1:${server.address().port}`;
    });
    afterEach(() => new Promise(resolve => server.close(resolve)));

    test('with what is typed, or with the stored key', async () => {
        const { test: tryIt } = setup({ comingSoon: { sources: [radarr({ url })] } });
        const typed = await tryIt({ type: 'radarr', url, apiKey: 'radarr-secret' });
        expect(typed.body).toEqual({
            success: true,
            message: 'Radarr 5.1.0 answers',
            version: '5.1.0',
        });
        expect((await tryIt({ type: 'radarr' })).status).toBe(200);
        expect(keys).toEqual(['radarr-secret', 'radarr-secret']);
    });

    test('says in words what is wrong, without the key', async () => {
        const { test: tryIt } = setup({});
        const error = async body => {
            const answer = await tryIt(body);
            expect(answer.status).toBe(400);
            expect(JSON.stringify(answer.body)).not.toContain('secret');
            return answer.body.error;
        };
        expect(await error({ type: 'readarr' })).toBe('Choose Radarr, Sonarr or Lidarr');
        expect(await error({ type: 'constructor' })).toBe('Choose Radarr, Sonarr or Lidarr');
        expect(await error({ type: 'lidarr' })).toBe('Type the address first');
        expect(await error({ type: 'radarr' })).toBe('Type the address first');
        expect(await error({ type: 'radarr', url })).toBe('Type the API key first');
        expect(await error({ type: 'radarr', url, apiKey: 'wrong' })).toMatch(
            'Radarr does not accept the API key'
        );
        expect(await error({ type: 'sonarr', url, apiKey: 'radarr-secret' })).toBe(
            'This is Radarr, not Sonarr. Is the port right?'
        );
        expect(
            await error({ type: 'radarr', url: 'http://127.0.0.1:1', apiKey: 'radarr-secret' })
        ).toMatch('Nothing answers at 127.0.0.1:1');
    });
});
