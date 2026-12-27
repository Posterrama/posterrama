/**
 * Saving the admin config must drop the cached /get-config responses, in the server and in
 * the browser. Uses the real server, routes and cache; only writing config.json is replaced.
 */

const request = require('supertest');

jest.mock('../../lib/config-helpers', () => ({
    ...jest.requireActual('../../lib/config-helpers'),
    // Apply the tested setting in memory, but leave config.json alone
    writeConfig: async (newConfig, globalConfig) => {
        globalConfig.pauseIndicator = newConfig.pauseIndicator;
    },
}));

describe('/get-config caching', () => {
    const originalToken = process.env.API_ACCESS_TOKEN;
    let app;
    let cacheManager;

    beforeAll(() => {
        process.env.API_ACCESS_TOKEN = 'test-token';
        app = require('../../server');
        ({ cacheManager } = require('../../utils/cache'));
        // The new value is only in memory, so do not read config.json again
        jest.spyOn(require('../../config/'), 'reload').mockImplementation(() => {});
    });

    beforeEach(() => {
        cacheManager.clear();
    });

    afterAll(() => {
        jest.restoreAllMocks();
        cacheManager.clear();
        if (originalToken === undefined) delete process.env.API_ACCESS_TOKEN;
        else process.env.API_ACCESS_TOKEN = originalToken;
    });

    const getConfig = (query = '') => request(app).get(`/get-config${query}`).expect(200);

    const saveConfig = enabled =>
        request(app)
            .post('/api/admin/config')
            .set('Authorization', 'Bearer test-token')
            .send({ config: { pauseIndicator: { enabled } }, env: {} })
            .expect(200);

    test('serves the new settings right after a config save', async () => {
        await saveConfig(true);

        for (const query of ['', '?deviceId=tv']) {
            expect((await getConfig(query)).headers['x-cache']).toBe('MISS');
            const hit = await getConfig(query);
            expect(hit.headers['x-cache']).toBe('HIT');
            expect(JSON.parse(hit.text).pauseIndicator.enabled).toBe(true);
        }

        await saveConfig(false);

        for (const query of ['', '?deviceId=tv']) {
            const res = await getConfig(query);
            expect(res.headers['x-cache']).toBe('MISS');
            expect(JSON.parse(res.text).pauseIndicator.enabled).toBe(false);
        }
    });

    test('a config save keeps other cached data', async () => {
        cacheManager.set('media:list', ['a'], 60000);
        await saveConfig(true);
        expect(cacheManager.has('media:list')).toBe(true);
    });

    test('browsers may not store the response', async () => {
        const miss = await getConfig();
        const hit = await getConfig();

        expect([miss.headers['x-cache'], hit.headers['x-cache']]).toEqual(['MISS', 'HIT']);
        expect(miss.headers['cache-control']).toContain('no-store');
        expect(hit.headers['cache-control']).toBe(miss.headers['cache-control']);
    });

    test('a cache hit is JSON, just like the first response', async () => {
        const miss = await getConfig();
        const hit = await getConfig();

        expect(hit.headers['x-cache']).toBe('HIT');
        expect(hit.headers['content-type']).toBe('application/json; charset=utf-8');
        expect(hit.body).toEqual(miss.body);
    });
});
