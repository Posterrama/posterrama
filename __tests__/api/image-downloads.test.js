/** Many new posters at once: shared and limited downloads, and a cache that stays within bounds */
const express = require('express');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const request = require('supertest');
const fetch = require('node-fetch');
const createMediaRouter = require('../../routes/media');
const { CacheDiskManager } = require('../../utils/cache');

const PNG = Buffer.concat([
    Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'),
    Buffer.alloc(100 * 1024 - 16),
]);
let dir;
let plex;
let load;
let app;
let manager;
let scans;

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'images-'));
    fs.mkdirSync(path.join(dir, 'image_cache'));
    jest.spyOn(process, 'cwd').mockReturnValue(dir);
    load = { now: 0, max: 0, total: 0, status: 200 };
    plex = http.createServer((req, res) => {
        load.total++;
        load.max = Math.max(load.max, ++load.now);
        setTimeout(() => {
            load.now--;
            res.writeHead(load.status, { 'content-type': 'image/png' });
            res.end(load.status === 200 ? PNG : '');
        }, 15);
    });
    await new Promise(resolve => plex.listen(0, '127.0.0.1', resolve));

    const cache = { maxSizeGB: (1024 * 1024) / 1024 ** 3, minFreeDiskSpaceMB: 0 };
    manager = new CacheDiskManager(path.join(dir, 'image_cache'), cache);
    scans = 0;
    const cleanup = manager._cleanup?.bind(manager) || manager.cleanupCache.bind(manager);
    manager[manager._cleanup ? '_cleanup' : 'cleanupCache'] = () => {
        scans++;
        return cleanup();
    };
    const config = {
        cache,
        mediaServers: [
            {
                name: 'Home',
                type: 'plex',
                enabled: true,
                hostname: '127.0.0.1',
                port: plex.address().port,
                token: 't',
            },
        ],
    };
    const pass = (req, res, next) => next();
    app = express().use(
        createMediaRouter({
            config,
            logger: { info() {}, warn() {}, error() {}, debug() {} },
            isDebug: false,
            fsp: fs.promises,
            fetch,
            asyncHandler: fn => (req, res, next) => fn(req, res, next).catch(next),
            isAuthenticated: pass,
            validateGetMediaQuery: pass,
            validateMediaKeyParam: pass,
            validateImageQuery: pass,
            apiCacheMiddleware: { media: pass },
            cacheDiskManager: manager,
            readConfig: async () => config,
        })
    );
});

afterEach(async () => {
    await new Promise(resolve => plex.close(resolve));
    jest.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
});

const image = id =>
    request(app)
        .get('/image')
        .query({ server: 'Home', path: `/library/metadata/${id}/thumb` });
const files = () => fs.readdirSync(path.join(dir, 'image_cache'));
const settle = async () => {
    for (let same = 0, before = ''; same < 5;) {
        await new Promise(resolve => setTimeout(resolve, 20));
        const now = files().join();
        // On a busy computer one step can take longer than this looks
        const isBusy = manager._cleanupInFlight || now.includes('.tmp');
        same = now === before && !isBusy ? same + 1 : 0;
        before = now;
    }
};

test('the same image is downloaded once for everybody', async () => {
    const answers = await Promise.all(Array.from({ length: 12 }, () => image(1)));
    answers.forEach(({ status, body }) => {
        expect(status).toBe(200);
        expect(body.equals(PNG)).toBe(true);
    });
    expect(load.total).toBe(1);
    await settle();
    expect((await image(1)).headers['x-cache']).toBe('HIT');
    expect(load.total).toBe(1);
});

test('a failed download is not remembered', async () => {
    load.status = 500;
    const answers = await Promise.all([image(1), image(1)]);
    expect(answers.map(answer => answer.status)).toEqual([302, 302]);
    load.status = 200;
    expect((await image(1)).status).toBe(200);
});

test('a burst downloads a few at a time, keeps the limit and hardly scans the cache', async () => {
    const answers = await Promise.all(Array.from({ length: 60 }, (_, i) => image(i)));
    expect(answers.every(answer => answer.status === 200)).toBe(true);
    expect(load.max).toBeLessThanOrEqual(8);
    await settle();
    // 1 MB fits ten of these pictures
    expect(files().length).toBeLessThanOrEqual(10);
    expect(files().length).toBeGreaterThan(0);

    // Room for the next picture: no scan needed
    await manager.cleanupCache();
    manager.updateConfig({ maxSizeGB: 1 });
    scans = 0;
    for (let i = 0; i < 5; i++) {
        manager.noteWritten(PNG.length);
        await manager.cleanupIfNeeded();
    }
    expect(scans).toBe(0);
});
