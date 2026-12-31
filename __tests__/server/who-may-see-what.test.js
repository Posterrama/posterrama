/** What a started server tells somebody who is not logged in, also through the public page */
const fs = require('fs');
const http = require('http');
const {
    ADMIN,
    createAppFolder,
    freePort,
    startServer,
} = require('../../test-support/runningServer');

const PLEX = {
    name: 'Made up',
    type: 'plex',
    enabled: false,
    hostname: 'plex.made-up.test',
    port: 32400,
    tokenEnvVar: 'PLEX_TOKEN',
};
let dir, server, sitePort;
beforeAll(async () => {
    sitePort = await freePort();
    dir = createAppFolder({
        config: {
            mediaServers: [PLEX],
            siteServer: { enabled: true, port: sitePort },
        },
    });
    // The strictest case: somebody left NODE_ENV=test in the environment
    server = await startServer(dir, { env: { NODE_ENV: 'test' } });
}, 60000);
afterAll(async () => {
    await server?.stop('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
});

/** The path goes out exactly as written; fetch would tidy it up first */
const ask = (path, { port = server.port, headers = {}, method = 'GET' } = {}) =>
    new Promise((resolve, reject) => {
        const request = http.request({ host: '127.0.0.1', port, path, method, headers }, answer => {
            let body = '';
            answer.on('data', data => (body += data));
            answer.on('end', () => resolve({ status: answer.statusCode, body }));
        });
        request.on('error', reject);
        request.end();
    });

const PRIVATE = [
    ...['performance', 'endpoints', 'errors', 'cache', 'system', 'realtime', 'history'].map(
        name => `/api/v1/metrics/${name}`
    ),
    '/api/v1/metrics/dashboard',
    '/api/v1/metrics/dashboard-kpi',
    '/api/v1/metrics/export',
    '/api/metrics/source-errors',
    '/api/media/fallback-metrics',
];

test.each(PRIVATE)('%s is for admins', async path => {
    expect((await ask(path)).status).toBe(401);
    expect((await ask(path, { headers: { 'X-API-Key': ADMIN.token } })).status).toBe(200);
});

test('displays can still tell which poster they show', async () => {
    const answer = await fetch(`${server.url}/api/v1/metrics/track-display`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mediaId: 'made-up-1', title: 'Made up' }),
    });
    expect(answer.status).toBe(200);
});

test('the address of the Plex server is for admins', async () => {
    const shape = server => ({ plex: { server, token: true } });
    expect(JSON.parse((await ask('/api/config')).body)).toEqual(shape(null));
    const headers = { Authorization: `Bearer ${ADMIN.token}` };
    expect(JSON.parse((await ask('/api/config', { headers })).body)).toEqual(
        shape('plex.made-up.test:32400')
    );
});

test.each([{ Authorization: 'Bearer anything' }, { 'X-API-Key': 'anything' }])(
    'a made-up token is no login, also with NODE_ENV=test: %j',
    async headers => {
        for (const path of [
            '/api/admin/config',
            '/api/devices',
            '/metrics',
            '/api/v1/metrics/system',
        ]) {
            expect((await ask(path, { headers })).status).toBe(401);
        }
        expect((await ask('/api/devices')).status).toBe(401);
        expect((await ask('/api/devices?apikey=anything')).status).toBe(401);
    }
);

test('the public page passes on its own addresses and nothing else', async () => {
    const site = path => ask(path, { port: sitePort });
    expect(JSON.parse((await site('/get-config?_t=1')).body).isPublicSite).toBe(true);
    expect((await site('/local-media/movies/100%25%20real%20%C3%A9.jpg')).status).toBe(404);

    for (const path of [
        '/local-media/../admin/login',
        '/local-media/%2e%2e/admin/login',
        '/local-media/%2E./admin/login',
        '/local-media/..%2fadmin/login',
        '/local-media/x/..%5c..%5cadmin/login',
        '/local-media/..\\admin/login',
        '/local-media/%252e%252e/admin/login',
        '/local-media/%25252e%25252e%25252fadmin/login',
        '/local-media/./x',
        '/get-media-by-key/..%2f..%2fapi%2fdevices',
    ]) {
        expect({ path, status: (await site(path)).status }).toEqual({ path, status: 400 });
    }
});

test('the public page shows the displays, and the admin only to who is logged in', async () => {
    const site = (path, options) =>
        fetch(`http://127.0.0.1:${sitePort}${path}`, { redirect: 'manual', ...options });
    const config = await (await site('/get-config')).json();
    expect(config).toMatchObject({ promoBoxEnabled: true, displaySchedule: { enabled: false } });
    expect(config.transitionIntervalSeconds).toBeGreaterThanOrEqual(8);

    const home = await site('/');
    expect([home.status, await home.text()]).toEqual([
        200,
        fs.readFileSync(`${dir}/public/index.html`, 'utf8'),
    ]);
    expect((await site('/cinema')).status).toBe(200);
    const { headers } = await site('/cinema/?a=1');
    expect(new URL(headers.get('location'), 'http://made-up.test/cinema/').href).toBe(
        'http://made-up.test/cinema?a=1'
    );
    expect((await site('/device-mgmt.js')).headers.get('cache-control')).toContain('no-store');
    expect((await site('/favicon.ico?cb=1')).headers.get('cache-control')).toContain('no-store');
    for (const path of [
        '/admin/login',
        '/api/devices',
        '/health',
        '/admin.html',
        '/login.html',
        '/setup.html',
        '/2fa-verify.html',
        '/admin-ui/app.js',
    ]) {
        const answer = await site(path);
        expect([answer.status, answer.headers.get('location')]).toEqual([302, '/']);
    }

    const preview = headers => site('/api/admin/media/preview', { method: 'POST', headers });
    expect((await preview()).status).toBe(401);
    expect((await preview({ 'X-API-Key': ADMIN.token })).status).not.toBe(401);
    expect((await site('/api/admin/mqtt/status')).status).toBe(401);
});

test('how it goes is for everybody, the names behind it are not', async () => {
    const open = JSON.parse((await ask('/health?detailed=true')).body);
    expect(open.checks.length).toBeGreaterThan(3);
    for (const check of open.checks) expect(Object.keys(check)).toEqual(['name', 'status']);
    const admin = await (await server.admin('/health?detailed=true')).json();
    expect(admin.checks[0]).toHaveProperty('message');
});

test('an answer is never kept by a browser or a proxy, whatever is behind its address', async () => {
    const kept = async path =>
        (await fetch(`http://127.0.0.1:${server.port}${path}`)).headers.get('cache-control');
    expect(await kept('/core.js?v=1')).toMatch(/immutable|no-store/);
    for (const path of ['/api/devices?v=1', '/api/version?v=1', '/gone.js?v=1', '/get-config?v=1'])
        expect([path, await kept(path)]).toEqual([path, expect.stringContaining('no-store')]);
});

describe('the login cookie of an admin', () => {
    let cookie;
    beforeAll(async () => {
        const answer = await fetch(`${server.url}/admin/login`, {
            method: 'POST',
            body: new URLSearchParams({ username: ADMIN.username, password: ADMIN.password }),
        });
        expect(answer.status).toBe(200);
        cookie = answer.headers.getSetCookie().find(one => one.startsWith('posterrama.sid='));
        cookie = cookie.split(';')[0];
    });

    test.each([
        ['Posterrama', '/api/admin/refresh-media', () => server.port],
        ['the public page', '/api/admin/mqtt/reconnect', () => sitePort],
    ])('cannot be used by another site at %s', async (_name, path, portOf) => {
        const port = portOf();
        const post = headers =>
            ask(path, { port, method: 'POST', headers: { cookie, ...headers } });
        for (const headers of [
            { origin: 'http://evil.test', 'sec-fetch-site': 'cross-site' },
            { origin: 'http://evil.test' },
            { origin: 'http://127.0.0.1:9' },
            { origin: 'null' },
        ])
            expect((await post(headers)).status).toBe(403);
        expect((await post({ origin: `http://127.0.0.1:${port}` })).status).toBe(200);
    });
});

test('the public page can be asked for often, but not without end', async () => {
    // Fifty at a time: a busy computer drops connections when hundreds are opened at once
    const answers = [];
    while (answers.length < 650)
        answers.push(
            ...(await Promise.all(Array.from({ length: 50 }, () => ask('/', { port: sitePort }))))
        );
    const count = status => answers.filter(one => one.status === status).length;
    expect(count(200)).toBeGreaterThan(300);
    expect(count(429)).toBeGreaterThan(0);
    expect(count(200) + count(429)).toBe(650);
});
