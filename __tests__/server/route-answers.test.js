/** What the smaller routes of a started server answer, and to whom */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const { ALBUMS, FILMS, startFakePlex } = require('../../test-support/fakePlex');
const { RELEASE, startFakeInternet } = require('../../test-support/fakeInternet');
const { ADMIN, createAppFolder, startServer } = require('../../test-support/runningServer');

const { version } = require('../../package.json');
const TRAILER = Buffer.from('made-up video of a paper moon');
let dir, internet, plex, server;

beforeAll(async () => {
    [plex, internet] = await Promise.all([
        startFakePlex({ trailer: TRAILER }),
        startFakeInternet(),
    ]);
    dir = createAppFolder({
        env: { ...plex.env, DEBUG: 'true' },
        config: {
            mediaServers: [plex.server],
            // Of an earlier version
            tmdbSource: { enabled: true, apiKey: 'made-up', category: 'popular', movieCount: 1 },
            streamingSources: [{ enabled: true, category: 'streaming_netflix' }],
            localDirectory: { enabled: true, rootPath: './made-up-media' },
        },
    });
    // Only writes down how it was started: a test must never update anything
    fs.writeFileSync(
        path.join(dir, 'utils/update-runner.js'),
        `require('fs').writeFileSync(__dirname + '/started.json',
            JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));`
    );
    const pack = new AdmZip();
    pack.addFile('poster.jpg', Buffer.from('made-up poster'));
    pack.addFile('trailer.mp4', TRAILER);
    pack.addFile('metadata.json', Buffer.from('{"title":"Paper Moonlight","year":2019}'));
    fs.mkdirSync(path.join(dir, 'made-up-media/complete/manual'), { recursive: true });
    pack.writeZip(path.join(dir, 'made-up-media/complete/manual/Paper Moonlight (2019).zip'));
    server = await startServer(dir, { env: internet.env });
}, 60000);
afterAll(async () => {
    await server?.stop('SIGKILL');
    await Promise.all([plex?.stop(), internet?.stop()]);
    fs.rmSync(dir, { recursive: true, force: true });
});

const visit = (route, options) =>
    fetch(`${server.url}${route}`, { redirect: 'manual', ...options });
const ask = async (route, method = 'GET', body = undefined) => {
    const answer = await server.admin(route, { method, body, redirect: 'manual' });
    const text = await answer.text();
    const isJson = /json/.test(answer.headers.get('content-type'));
    return {
        status: answer.status,
        headers: answer.headers,
        body: isJson ? JSON.parse(text) : text,
    };
};
const get = async route => (await ask(route)).body;
const post = async (route, body = {}) => (await ask(route, 'POST', body)).body;

describe('without a login', () => {
    const PRIVATE = `
        POST /api/admin/filter-preview
        POST /api/v1/admin/metrics/config
        GET /api/admin/plex/music-libraries
        GET /api/admin/plex/music-genres
        GET /api/admin/plex/music-artists
        GET /api/admin/cache/stats
        POST /api/admin/restart-app
        POST /api/admin/change-password
        GET /api/admin/status
        GET /api/admin/version
        GET /api/admin/update-check
        GET /api/admin/github/releases
        GET /api/admin/github/repository
        POST /api/admin/github/clear-cache
        POST /api/admin/update/start
        GET /api/admin/update/status
        POST /api/admin/update/rollback
        GET /api/admin/update/backups
        POST /api/admin/update/cleanup
        GET /api/admin/performance
        GET /api/admin/refresh-media
        POST /api/admin/refresh-media
        POST /api/admin/mqtt/generate-dashboard
        POST /api/admin/mqtt/republish
        POST /api/admin/mqtt/test-connection
        POST /api/admin/mqtt/reconnect
        GET /api/admin/mqtt/status
        POST /api/admin/reset-refresh
        GET /api/admin/debug-cache
        POST /api/admin/clear-image-cache
        GET /api/admin/cache-stats
        GET /api/admin/source-status
        POST /api/admin/cleanup-cache
        GET /api/admin/api-key
        GET /api/admin/api-key/status
        POST /api/admin/api-key/generate
        POST /api/admin/api-key/revoke
        GET /api/plex/users`
        .trim()
        .split('\n')
        .map(line => line.trim().split(' '));
    test.each(PRIVATE)('%s %s is refused', async (method, route) => {
        expect((await visit(route, { method })).status).toBe(401);
    });

    test.each(['/metrics', '/api/v1/devices/reload'])('%s is refused', async route => {
        const method = route === '/metrics' ? 'GET' : 'POST';
        expect((await visit(route, { method })).status).toBe(401);
    });

    test.each(['/admin/logs', '/reset-refresh', '/admin/debug'])(
        '%s leads to the login',
        async route => {
            const answer = await visit(route);
            expect([answer.status, answer.headers.get('location')]).toEqual([302, '/admin/login']);
        }
    );
});

describe('the addresses of version 1 of the API', () => {
    test('give the same as the ones that the screens use', async () => {
        const titles = async route => (await get(route)).map(one => one.title).sort();
        expect(await titles('/api/v1/media')).toEqual(await titles('/get-media'));
        expect((await get('/api/v1/config?a=1')).transitionIntervalSeconds).toBe(
            (await get('/get-config')).transitionIntervalSeconds
        );
        expect(await get('/api/v1/devices/bypass-status')).toEqual(
            await get('/api/devices/bypass-check')
        );
        expect(await post('/api/v1/devices/reload')).toEqual(
            await post('/api/devices/clear-reload')
        );
    });

    test('one title moved to another address', async () => {
        const { status, headers } = await ask('/api/v1/media/plex-Home-101?a=b');
        expect([status, headers.get('location')]).toEqual([
            308,
            '/get-media-by-key/plex-Home-101?a=b',
        ]);
    });

    test('say which version runs, and refuse one that does not exist', async () => {
        const version1 = accept => visit('/api/version', { headers: { 'Accept-Version': accept } });
        const [major] = version.split('.');
        for (const accept of ['1.2', '1.2.5', major, version]) {
            const answer = await version1(accept);
            expect([answer.status, answer.headers.get('x-api-version')]).toEqual([200, version]);
        }
        const refused = await version1('2.0');
        expect(refused.status).toBe(400);
        expect((await refused.json()).error).toContain('Unsupported API version: 2.0.');
    });
});

describe('every visitor', () => {
    test('gets a cookie to recognise the browser, once', async () => {
        const [cookie] = (await visit('/health')).headers.getSetCookie();
        expect(cookie).toMatch(
            /^pr_iid=[\da-f-]{36}; Max-Age=31536000; Path=\/; HttpOnly; SameSite=Lax$/
        );
        const again = await visit('/health', { headers: { cookie: cookie.split(';')[0] } });
        expect(again.headers.getSetCookie()).toEqual([]);
    });

    test.each([
        ['/favicon.png', '/favicon.ico'],
        ['/apple-touch-icon.png', '/icons/icon-192x192.png?v=2'],
        ['/apple-touch-icon-precomposed.png', '/icons/icon-192x192.png?v=2'],
    ])('%s leads to %s', async (from, to) => {
        const answer = await visit(from);
        expect([answer.status, answer.headers.get('location')]).toEqual([302, to]);
    });

    test.each([
        ['/admin-ui/app.js', 'no-store, no-cache, must-revalidate, proxy-revalidate'],
        ['/favicon.ico', 'public, max-age=0'],
        ['/favicon.ico?v=1', 'public, max-age=31536000, immutable'],
        ['/favicon.ico?cb=1', 'no-store, no-cache, must-revalidate'],
    ])('may keep %s: %s', async (route, expected) => {
        const answer = await visit(route);
        expect([answer.status, answer.headers.get('cache-control')]).toEqual([200, expected]);
    });

    test('gets a plain 404 for the files of a Next.js app', async () => {
        const answer = await visit('/_next/static/a.js');
        expect([answer.status, answer.headers.get('content-type'), await answer.text()]).toEqual([
            404,
            'text/plain; charset=utf-8',
            'Not Found',
        ]);
    });

    test('can read the documentation of the API, with the address in use', async () => {
        const documentation = await get('/api-docs/swagger.json');
        expect(documentation.servers[0].url).toBe(server.url);
        const saved = require('../../docs/openapi-latest.json');
        expect(Object.keys(documentation.paths)).toEqual(Object.keys(saved.paths));
        expect(await get('/api-docs')).toContain('swagger.json');
    });

    test('small questions', async () => {
        expect(await get('/api/frontend/static-dir')).toEqual({
            mode: 'public',
            publicDir: 'public',
            assetVersion: version,
        });
        expect(await get('/api/_internal/health-debug')).toEqual({
            ok: true,
            ts: expect.any(Number),
            pid: expect.any(Number),
        });
        expect((await get('/api/health')).status).toBe('ok');
        const { status } = await ask('/csp-report', 'POST', { 'csp-report': { a: 'made up' } });
        expect(status).toBe(204);
        expect(server.output()).toContain('CSP Violation Report');
    });
});

describe('what the admin asks', () => {
    test('measurements', async () => {
        expect(await get('/metrics')).toContain('# HELP ');
        expect(await post('/api/v1/admin/metrics/config', { enabled: true, a: 1 })).toEqual({
            success: true,
            config: { enabled: true },
        });
        expect(await get('/api/admin/performance')).toEqual({
            cpu: expect.objectContaining({ loadAverage: expect.any(String) }),
            memory: expect.objectContaining({ used: expect.stringMatching(/B$/) }),
            disk: expect.objectContaining({ total: expect.stringMatching(/B$/) }),
            uptime: expect.any(String),
            uptimeSeconds: expect.any(Number),
        });
        expect(await get('/api/admin/status')).toEqual({
            app: { status: 'running' },
            database: { status: 'connected' },
            cache: { status: 'active' },
            disk: expect.any(Object),
            memory: expect.any(Object),
            uptime: expect.any(String),
            uptimeSeconds: expect.any(Number),
        });
    });

    test('music on Plex', async () => {
        const music = name => ask(`/api/admin/plex/music-${name}`);
        expect((await music('libraries')).body).toEqual([expect.objectContaining({ key: '2' })]);
        expect((await music('genres?library=2')).body.map(one => one.tag || one.title)).toContain(
            ALBUMS[0].Genre[0].tag
        );
        expect((await music('artists?library=2&limit=2')).body).toHaveProperty('artists');
        for (const name of ['genres', 'artists']) {
            const { status, body } = await music(name);
            expect({ status, body }).toEqual({
                status: 400,
                body: { error: 'library_parameter_required' },
            });
        }
    });

    test('how many titles are left with a filter, remembered for a minute', async () => {
        const question = { plex: { movies: ['Films'] }, filtersPlex: {} };
        const preview = () => ask('/api/admin/filter-preview', 'POST', question);
        const first = await preview();
        expect(first.body).toEqual({
            success: true,
            counts: { plex: FILMS.length, jellyfin: 0 },
        });
        expect(first.headers.get('x-preview-cache')).toBe('miss');
        expect((await preview()).headers.get('x-preview-cache')).toBe('hit');
        // Reading the titles again forgets the counts
        await post('/api/admin/refresh-media');
        expect((await preview()).headers.get('x-preview-cache')).toBe('miss');
    });

    test('titles', async () => {
        const playlist = await post('/api/admin/refresh-media');
        expect(playlist).toMatchObject({ success: true, missingLibraries: [] });
        expect(playlist.itemCount).toBeGreaterThanOrEqual(FILMS.length);
        expect(await get('/api/admin/refresh-media')).toMatchObject({
            refreshing: false,
            itemCount: playlist.itemCount,
            lastRefresh: playlist.lastRefresh,
        });
        expect(await get('/api/admin/debug-cache')).toMatchObject({
            cache: { itemCount: playlist.itemCount, isNull: false, isRefreshing: false },
            config: { mediaServers: [{ name: 'Home', type: 'plex', enabled: true }] },
        });
        expect((await get('/admin/debug')).playlist_item_count).toBe(playlist.itemCount);
        expect(await post('/api/admin/reset-refresh')).toMatchObject({ success: true });
        expect(await get('/reset-refresh')).toContain('No stuck state');
        expect(await get('/api/admin/source-status')).toMatchObject({
            plex: { enabled: true, configured: true, lastFetchMs: expect.any(Number) },
            jellyfin: { enabled: false, configured: false },
        });
    });

    test('users of Plex', async () => {
        expect(await get('/api/plex/users')).toEqual({
            success: false,
            error: 'No Plex users found (insufficient permissions or no recent sessions)',
            users: [],
        });
    });

    test('the log is a part of the admin', async () => {
        const { status, headers } = await ask('/admin/logs');
        expect([status, headers.get('location')]).toEqual([302, '/admin#system/logs']);
    });
});

test('the trailer that Plex has with a film passes through, in parts, without the token', async () => {
    const titles = await (await visit('/get-media')).json();
    // The films come in any order
    const films = titles.filter(one => one.key?.startsWith('plex-'));
    const withTrailer = films.find(one => one.trailerUrl);
    const without = films.find(one => !one.trailerUrl);
    expect(titles.filter(one => /^\/trailer\?/.test(one.trailerUrl))).toHaveLength(1);
    expect(withTrailer.trailerUrl).toBe(`/trailer?key=${encodeURIComponent(withTrailer.key)}`);
    expect(JSON.stringify(titles)).not.toContain('made-up-plex-token');

    const whole = await visit(withTrailer.trailerUrl);
    expect([whole.status, whole.headers.get('content-type')]).toEqual([200, 'video/mp4']);
    expect(await whole.text()).toBe(TRAILER.toString());
    const part = await visit(withTrailer.trailerUrl, { headers: { Range: 'bytes=8-12' } });
    expect([part.status, await part.text()]).toEqual([206, 'video']);
    expect(part.headers.get('content-range')).toBe(`bytes 8-12/${TRAILER.length}`);

    for (const key of [without.key, 'plex-Home-1', 'plex-Other-101', 'nothing', ''])
        expect((await visit(`/trailer?key=${encodeURIComponent(key)}`)).status).toBe(404);
});

test('so does the trailer in a posterpack of your own', async () => {
    const titles = await (await visit('/get-media')).json();
    const { trailerUrl } = titles.find(one => one.title === 'Paper Moonlight');
    const part = await visit(trailerUrl, { headers: { Range: 'bytes=8-12' } });
    expect([part.status, await part.text()]).toEqual([206, 'video']);
    expect(part.headers.get('content-type')).toBe('video/mp4');
});

test('the online catalogue is gone: its routes are not there and nothing is asked from it', async () => {
    for (const [method, route] of [
        ['GET', '/get-trailer?tmdbId=1&type=movie'],
        ['GET', '/get-watch-providers?tmdbId=1&type=movie'],
        ['POST', '/api/admin/test-tmdb'],
        ['GET', '/api/admin/tmdb-genres'],
        ['POST', '/api/admin/tmdb-genres-test'],
        ['GET', '/api/admin/tmdb-total'],
        ['GET', '/api/admin/tmdb-cache-stats'],
    ])
        expect([route, (await ask(route, method)).status]).toEqual([route, 404]);
    const { config } = await get('/api/admin/config');
    expect(JSON.stringify(config)).not.toContain('tmdb');
    const status = await get('/api/admin/source-status');
    expect(Object.keys(status)).not.toContain('tmdb');
    const titles = await (await visit('/get-media')).json();
    expect(titles.length).toBeGreaterThan(0);
    expect(new Set(titles.map(one => one.source))).not.toContain('tmdb');
    expect(internet.asked.filter(one => !one.startsWith('api.github.com/'))).toEqual([]);
});

describe('new versions', () => {
    test('are looked up at GitHub', async () => {
        expect(await get('/api/admin/version')).toEqual({ version });
        expect(await get('/api/admin/update-check')).toMatchObject({
            currentVersion: version,
            latestVersion: '99.0.0',
            hasUpdate: true,
        });
        expect((await get('/api/admin/github/releases?limit=2')).map(one => one.tagName)).toEqual([
            RELEASE.tag_name,
            RELEASE.tag_name,
        ]);
        expect(await get('/api/admin/github/repository')).toMatchObject({
            fullName: 'made-up/posterrama',
            stars: 7,
        });
        expect(await post('/api/admin/github/clear-cache')).toEqual({
            message: 'GitHub cache cleared successfully',
        });
    });

    test('are installed by another process, that starts in the folder of the app', async () => {
        const start = body => ask('/api/admin/update/start', 'POST', body);
        expect((await start({ version: 'newest' })).status).toBe(400);
        expect((await start({ version: '99.0.0', dryRun: true })).body).toMatchObject({
            success: true,
            message: 'Dry-run update started',
        });
        const started = path.join(dir, 'utils/started.json');
        for (let i = 0; i < 100 && !fs.existsSync(started); i++) {
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        await new Promise(resolve => setTimeout(resolve, 100));
        expect(JSON.parse(fs.readFileSync(started, 'utf8'))).toEqual({
            args: ['--version', '99.0.0', '--dry-run'],
            cwd: dir,
        });
    });

    test('and their backups', async () => {
        expect(await get('/api/admin/update/status')).toMatchObject({ isUpdating: false });
        expect(await get('/api/admin/update/backups')).toEqual([]);
        expect(await post('/api/admin/update/cleanup', { keepCount: 3 })).toMatchObject({
            deleted: 0,
            kept: 0,
        });
        expect((await ask('/api/admin/update/cleanup', 'POST', { keepCount: 0 })).status).toBe(400);
        const { status, body } = await ask('/api/admin/update/rollback', 'POST');
        expect([status, body.error]).toEqual([500, 'No backup available for rollback']);
    });
});

describe('MQTT', () => {
    test('while it is off', async () => {
        expect(await get('/api/admin/mqtt/status')).toEqual({
            enabled: false,
            connected: false,
            message: 'MQTT integration is disabled in configuration',
        });
        expect((await ask('/api/admin/mqtt/republish', 'POST')).status).toBe(503);
        expect(await post('/api/admin/mqtt/reconnect')).toEqual({
            success: true,
            restarting: true,
            enabled: false,
        });
        expect((await ask('/api/admin/mqtt/test-connection', 'POST', {})).status).toBe(400);
    });

    test('a dashboard for Home Assistant', async () => {
        const answer = await post('/api/admin/mqtt/generate-dashboard', { deviceIds: [] });
        expect(answer).toMatchObject({ success: true, deviceCount: 0, yaml: expect.any(String) });
    });
});

describe('stored files', () => {
    const image = name => path.join(dir, 'image_cache', name);

    test('how much there is, and the answers in memory', async () => {
        fs.writeFileSync(image('made-up.jpg'), 'x'.repeat(1000));
        const { status, headers, body } = await ask('/api/admin/cache-stats');
        expect([status, headers.get('cache-control')]).toEqual([
            200,
            'no-cache, no-store, must-revalidate',
        ]);
        expect(body.diskUsage.imageCache).toBeGreaterThanOrEqual(1000);
        expect(body).toMatchObject({ cacheConfig: { maxSizeGB: expect.any(Number) } });
        expect(await get('/api/admin/cache/stats')).toMatchObject({
            success: true,
            data: { hits: expect.any(Number) },
        });
    });

    test('what is old goes, what is new stays', async () => {
        fs.writeFileSync(image('new.jpg'), 'x');
        fs.writeFileSync(image('old.jpg'), 'x');
        fs.utimesSync(image('old.jpg'), 1600000000, 1600000000);
        expect(await post('/api/admin/cleanup-cache')).toMatchObject({ filesRemoved: 1 });
        expect([fs.existsSync(image('old.jpg')), fs.existsSync(image('new.jpg'))]).toEqual([
            false,
            true,
        ]);
        expect(await post('/api/admin/clear-image-cache')).toMatchObject({ success: true });
        expect(fs.existsSync(image('new.jpg'))).toBe(false);
    });

    test('a folder with a moving poster', async () => {
        const pack = path.join(dir, 'made-up-media/motion/The Paper Moon Hotel');
        fs.mkdirSync(pack, { recursive: true });
        fs.writeFileSync(path.join(pack, 'motion.mp4'), '0123456789');
        const address = `/local-folderpack?dir=${encodeURIComponent('motion/The Paper Moon Hotel')}`;
        expect(await (await visit(`${address}&entry=motion`)).text()).toBe('0123456789');
        const part = await visit(`${address}&entry=motion`, { headers: { range: 'bytes=2-4' } });
        expect([part.status, await part.text()]).toEqual([206, '234']);
        expect((await visit(`${address}&entry=poster`)).status).toBe(404);
        expect((await visit('/local-folderpack?dir=../x&entry=motion')).status).toBe(400);
    });
});

/** These change how to get in, so they come last */
describe('getting in', () => {
    const envFile = () => fs.readFileSync(path.join(dir, '.env'), 'utf8');

    test('the key for other programs', async () => {
        expect(await get('/api/admin/api-key')).toEqual({ apiKey: ADMIN.token });
        expect(await get('/api/admin/api-key/status')).toEqual({ hasKey: true });
        const { apiKey } = await post('/api/admin/api-key/generate');
        expect(apiKey).toMatch(/^[\da-f]{64}$/);
        expect(envFile()).toContain(apiKey);
        const withKey = (route, method) =>
            visit(route, { method, headers: { 'X-API-Key': apiKey } });
        expect(
            (await visit('/api/admin/version', { headers: { 'X-API-Key': ADMIN.token } })).status
        ).toBe(401);
        expect((await withKey('/api/admin/api-key/revoke', 'POST')).status).toBe(200);
        expect((await withKey('/api/admin/api-key/status')).status).toBe(401);
        expect(envFile()).not.toContain(apiKey);
    });

    test('a refusal does not tell whether the name exists', async () => {
        const refused = async (username, password) => {
            const answer = await visit('/admin/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username, password }),
            });
            return [answer.status, await answer.json()];
        };
        const said = [401, { error: 'This name or password is not right.' }];
        expect(await refused('nobody', ADMIN.password)).toEqual(said);
        expect(await refused(ADMIN.username, 'wrong')).toEqual(said);
    });

    test('a new password ends the login', async () => {
        const login = async password => {
            const answer = await visit('/admin/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username: ADMIN.username, password }),
            });
            const cookies = answer.headers.getSetCookie().map(one => one.split(';')[0]);
            return cookies.join('; ');
        };
        const cookie = await login(ADMIN.password);
        const change = async body => {
            const answer = await visit('/api/admin/change-password', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', cookie },
                body: JSON.stringify(body),
            });
            return answer.status;
        };
        const newPassword = crypto.randomBytes(8).toString('hex');
        const right = {
            currentPassword: ADMIN.password,
            newPassword,
            confirmPassword: newPassword,
        };
        expect(await change({ ...right, confirmPassword: 'something else' })).toBe(400);
        expect(await change({ ...right, currentPassword: 'wrong' })).toBe(401);
        expect(await change(right)).toBe(200);
        expect((await visit('/api/admin/version', { headers: { cookie } })).status).toBe(401);
        const again = await login(newPassword);
        expect((await visit('/api/admin/version', { headers: { cookie: again } })).status).toBe(
            200
        );
    });
});

test('the admin can restart the server', async () => {
    const own = createAppFolder();
    const first = await startServer(own);
    const answer = await first.admin('/api/admin/restart-app', { method: 'POST' });
    expect([answer.status, answer.headers.get('cache-control')]).toEqual([200, 'no-store']);
    expect(await answer.json()).toEqual({ ok: true, restarting: true });
    // Whatever keeps it running, such as systemd, starts it again
    expect(await first.exited).toEqual({ code: 0 });
    fs.rmSync(own, { recursive: true, force: true });
}, 60000);
