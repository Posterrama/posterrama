const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const request = require('supertest');

const mockLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
jest.mock('../../utils/logger', () => mockLogger);

const LocalDirectorySource = require('../../sources/local');
const createLocalMediaRouter = require('../../routes/local-media');
const createSessionsRouter = require('../../routes/sessions');
const createTelemetryRouter = require('../../routes/telemetry');

beforeEach(() => Object.values(mockLogger).forEach(fn => fn.mockClear()));

describe('/local-media', () => {
    let dir;
    let app;
    let server;

    beforeAll(done => {
        dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-local-media-')));
        const root = path.join(dir, 'media');
        for (const folder of ['posters', 'motion', 'complete']) {
            fs.mkdirSync(path.join(root, folder), { recursive: true });
        }
        fs.writeFileSync(path.join(dir, 'secret.jpg'), 'outside');
        fs.writeFileSync(path.join(root, 'root.jpg'), 'root');
        fs.writeFileSync(path.join(root, 'posters', 'A # 100%.jpg'), 'poster');
        fs.writeFileSync(path.join(root, 'posters', 'logo.svg'), '<svg/>');
        fs.writeFileSync(path.join(root, 'posters', 'notes.json'), '{}');
        fs.writeFileSync(path.join(root, 'posters', '.hidden.jpg'), 'hidden');
        fs.writeFileSync(path.join(root, 'motion', 'clip.mp4'), '0123456789');
        fs.writeFileSync(path.join(root, 'complete', 'pack.jpg'), 'pack');
        fs.symlinkSync(path.join(dir, 'secret.jpg'), path.join(root, 'posters', 'link.jpg'));
        const source = new LocalDirectorySource(
            { localDirectory: { enabled: true, rootPath: root } },
            mockLogger
        );
        app = express();
        app.use(createLocalMediaRouter({ getSource: () => source }));
        server = app.listen(0, '127.0.0.1', done);
    });
    afterAll(done => {
        fs.rmSync(dir, { recursive: true, force: true });
        server.close(done);
    });

    /** Sends the path exactly as written: supertest would resolve the dots first */
    const raw = target =>
        new Promise((resolve, reject) => {
            http.get({ host: '127.0.0.1', port: server.address().port, path: target }, res => {
                let body = '';
                res.on('data', chunk => (body += chunk));
                res.on('end', () => resolve({ status: res.statusCode, body }));
            }).on('error', reject);
        });

    test('serves an image with a fixed type', async () => {
        const res = await request(app).get(
            `/local-media/posters/${encodeURIComponent('A # 100%.jpg')}?width=300`
        );
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toMatch(/^image\/jpeg/);
        expect(res.headers['x-content-type-options']).toBe('nosniff');
        expect(res.headers['cache-control']).toContain('max-age=');
    });

    test('supports ranges and HEAD for video', async () => {
        const part = await request(app)
            .get('/local-media/motion/clip.mp4')
            .set('Range', 'bytes=2-4');
        expect(part.status).toBe(206);
        expect(part.headers['content-range']).toBe('bytes 2-4/10');
        const beyond = await request(app)
            .get('/local-media/motion/clip.mp4')
            .set('Range', 'bytes=50-');
        expect(beyond.status).toBe(416);
        const head = await request(app).head('/local-media/motion/clip.mp4');
        expect(head.status).toBe(200);
        expect(head.headers['content-length']).toBe('10');
    });

    test.each([
        '/local-media/posters/../../secret.jpg',
        '/local-media/posters/%2e%2e/%2e%2e/secret.jpg',
        '/local-media/posters/..%2f..%2fsecret.jpg',
        '/local-media/posters/%252e%252e/%252e%252e/secret.jpg',
        '/local-media/posters/..%5c..%5csecret.jpg',
        '/local-media/posters/a%00.jpg',
        '/local-media//etc/hosts.jpg',
        '/local-media/posters/link.jpg',
        '/local-media/posters/.hidden.jpg',
        '/local-media/posters/logo.svg',
        '/local-media/posters/notes.json',
        '/local-media/posters',
        '/local-media/root.jpg',
        '/local-media/complete/pack.jpg',
    ])('refuses %s', async target => {
        const res = await raw(target);
        expect(res.status).toBe(404);
        expect(res.body).not.toMatch(/outside|hidden|svg|pack/);
    });

    test('answers 404 when local media is off, and does not accept other methods', async () => {
        const off = express().use(createLocalMediaRouter({ getSource: () => null }));
        expect((await request(off).get('/local-media/posters/a.jpg')).status).toBe(404);
        expect((await request(app).delete('/local-media/motion/clip.mp4')).status).toBe(404);
    });
});

describe('playback sessions', () => {
    const session = {
        ratingKey: '1',
        title: 'Movie',
        username: 'alice',
        state: 'playing',
        Player: { address: '192.168.1.20', title: 'Living room' },
        User: { id: 7, title: 'alice' },
        ipAddress: '192.168.1.20',
        playerId: 'plex:film-room',
        library: 'Films',
    };
    const build = ({ nowPlaying, mediaServers, poller = true, devices = [] }) => {
        const app = express();
        app.use(
            createSessionsRouter({
                config: {
                    cinema: { nowPlaying },
                    mediaServers: mediaServers || [{ type: 'plex', name: 'Home', enabled: true }],
                },
                isAuthenticated: (req, res, next) =>
                    req.headers['x-api-key'] === 'good' ? next() : res.status(401).end(),
                asyncHandler: fn => (req, res, next) => fn(req, res, next).catch(next),
                deviceStore: { getAll: async () => devices },
                profilesStore: { getAll: async () => [] },
                getPoller: () =>
                    poller && {
                        getSessions: () => ({ sessions: [session], lastUpdate: 5, isActive: true }),
                    },
            })
        );
        return app;
    };

    test('a display sees what plays, without user or network details', async () => {
        const res = await request(build({ nowPlaying: { enabled: true } })).get(
            '/api/plex/sessions'
        );
        expect(res.status).toBe(200);
        expect(res.body.sessions[0]).toMatchObject({
            title: 'Movie',
            state: 'playing',
            username: null,
        });
        expect(JSON.stringify(res.body)).not.toMatch(/alice|192\.168|Living room/);
        expect(res.body.serverName).toBe('Home');
        expect(res.headers['cache-control']).toBe('no-store');
    });

    test('the user name is only added when a display filters on it', async () => {
        const configured = build({ nowPlaying: { enabled: true, filterUser: 'alice' } });
        const device = build({
            nowPlaying: { enabled: true },
            devices: [{ plexUsername: 'alice' }],
        });
        for (const app of [configured, device]) {
            const res = await request(app).get('/api/plex/sessions');
            expect(res.body.sessions[0].username).toBe('alice');
        }
    });

    test('a player and a library are only told to displays that filter on them', async () => {
        const ask = async (nowPlaying, override) =>
            (
                await request(
                    build({
                        nowPlaying: { enabled: true, ...nowPlaying },
                        devices: [{ settingsOverride: { cinema: { nowPlaying: override } } }],
                    })
                ).get('/api/plex/sessions')
            ).body.sessions[0];
        const other = await ask({ players: [{ id: 'plex:bedroom' }], libraries: ['Series'] });
        expect(other).not.toHaveProperty('playerId');
        expect(other).not.toHaveProperty('library');
        const chosen = await ask({}, { players: [{ id: 'plex:film-room', name: 'Film room' }] });
        expect(chosen.playerId).toBe('plex:film-room');
        expect((await ask({ libraries: ['Films'] })).library).toBe('Films');
    });

    test('nothing is shown when Now Playing is off', async () => {
        const res = await request(build({ nowPlaying: { enabled: false } })).get(
            '/api/plex/sessions'
        );
        expect(res.body.sessions).toEqual([]);
    });

    test('an admin gets everything, wrong credentials get nothing', async () => {
        const app = build({ nowPlaying: { enabled: false } });
        const admin = await request(app).get('/api/plex/sessions').set('X-API-Key', 'good');
        expect(admin.body.sessions[0].username).toBe('alice');
        expect((await request(app).get('/api/plex/sessions').set('X-API-Key', 'bad')).status).toBe(
            401
        );
    });

    test('no server gives a null name, no poller gives 503', async () => {
        const res = await request(build({ nowPlaying: { enabled: true }, mediaServers: [] })).get(
            '/api/plex/sessions'
        );
        expect(res.body.serverName).toBeNull();
        const none = await request(build({ poller: false })).get('/api/jellyfin/sessions');
        expect(none.status).toBe(503);
    });
});

describe('browser error reports', () => {
    test('are logged as short plain text without query strings', async () => {
        const app = express().use(createTelemetryRouter());
        const res = await request(app)
            .post('/api/telemetry/error')
            .send({
                message: `<b>boom</b>\nFAKE LOG LINE ${'x'.repeat(2000)}`,
                url: 'http://tv.lan/cinema?token=SECRET#k=SECRET',
                extra: 'IGNORED',
            });
        expect(res.status).toBe(204);
        const [, details] = mockLogger.warn.mock.calls[0];
        expect(details.message).not.toMatch(/[\n<>]/);
        expect(details.message.length).toBeLessThanOrEqual(300);
        expect(details.page).toBe('http://tv.lan/cinema');
        expect(JSON.stringify(details)).not.toMatch(/SECRET|IGNORED/);
    });

    test('are limited in size and number', async () => {
        const app = express().use(createTelemetryRouter());
        const send = body => request(app).post('/api/telemetry/error').send(body);
        expect((await send({})).status).toBe(400);
        expect((await send({ message: 'x'.repeat(20000) })).status).toBe(413);
        let last;
        for (let i = 0; i < 31; i++) last = await send({ message: 'x' });
        expect(last.status).toBe(429);
    });
});
