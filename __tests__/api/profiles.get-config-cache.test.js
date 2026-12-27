/**
 * Creating, changing or deleting a profile must drop the cached /get-config responses.
 * Uses the real cache, stores and routes against an isolated temp root.
 */

const os = require('os');
const path = require('path');
const fs = require('fs').promises;
const express = require('express');
const request = require('supertest');

describe('/get-config after a profile change', () => {
    const originalEnv = {
        DEVICES_STORE_PATH: process.env.DEVICES_STORE_PATH,
        PROFILES_STORE_PATH: process.env.PROFILES_STORE_PATH,
    };
    let root;
    let app;
    let cacheManager;

    beforeEach(async () => {
        jest.resetModules();
        root = await fs.mkdtemp(path.join(os.tmpdir(), 'posterrama-profile-cache-'));
        process.env.DEVICES_STORE_PATH = path.join(root, 'devices.json');
        process.env.PROFILES_STORE_PATH = path.join(root, 'profiles.json');
        await fs.writeFile(
            process.env.DEVICES_STORE_PATH,
            JSON.stringify([{ id: 'tv', profileId: 'p1' }])
        );

        const cache = require('../../utils/cache');
        cacheManager = cache.cacheManager;

        app = express();
        app.use(express.json());
        app.use(
            '/api/profiles',
            require('../../routes/profiles')({
                adminAuth: (req, res, next) => next(),
                cacheManager,
            })
        );
        app.use(
            '/get-config',
            require('../../routes/config-public')({
                config: { transitionIntervalSeconds: 15 },
                validateGetConfigQuery: (req, res, next) => next(),
                cacheMiddleware: cache.cacheMiddleware,
                isDebug: false,
                deviceStore: require('../../utils/deviceStore'),
                profilesStore: require('../../utils/profilesStore'),
            })
        );
    });

    afterEach(async () => {
        cacheManager.cleanup();
        for (const [key, value] of Object.entries(originalEnv)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        await fs.rm(root, { recursive: true, force: true });
    });

    async function getConfig() {
        const res = await request(app).get('/get-config?deviceId=tv').expect(200);
        // Cache hits are not sent as application/json, so parse the text
        const { transitionIntervalSeconds: interval } = JSON.parse(res.text);
        return { cache: res.headers['x-cache'], interval };
    }

    test('serves the new settings after create, patch and delete', async () => {
        expect(await getConfig()).toEqual({ cache: 'MISS', interval: 15 });
        expect(await getConfig()).toEqual({ cache: 'HIT', interval: 15 });

        await request(app)
            .post('/api/profiles')
            .send({ id: 'p1', settings: { transitionIntervalSeconds: 20 } })
            .expect(201);
        expect(await getConfig()).toEqual({ cache: 'MISS', interval: 20 });

        await request(app)
            .patch('/api/profiles/p1')
            .send({ settings: { transitionIntervalSeconds: 30 } })
            .expect(200);
        expect(await getConfig()).toEqual({ cache: 'MISS', interval: 30 });

        await request(app).delete('/api/profiles/p1').expect(200);
        expect(await getConfig()).toEqual({ cache: 'MISS', interval: 15 });
    });

    test('keeps other cached data', async () => {
        cacheManager.set('media:list', ['a'], 60000);
        await request(app).post('/api/profiles').send({ id: 'p1' }).expect(201);
        expect(cacheManager.has('media:list')).toBe(true);
    });
});
