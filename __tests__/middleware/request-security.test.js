const express = require('express');
const request = require('supertest');

jest.mock('../../utils/logger', () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
}));

const {
    securityMiddleware,
    compressionMiddleware,
    corsMiddleware,
    crossSiteRequestGuard,
    applyTrustProxy,
    createMetricsAuth,
} = require('../../middleware');

const withEnv = (values, run) => {
    const before = {};
    for (const key of Object.keys(values)) before[key] = process.env[key];
    Object.assign(process.env, values);
    try {
        return run();
    } finally {
        for (const key of Object.keys(values)) {
            if (before[key] === undefined) delete process.env[key];
            else process.env[key] = before[key];
        }
    }
};

const appWith = (...middleware) => {
    const app = express();
    middleware.forEach(m => app.use(m));
    app.all('*', (req, res) => res.json({ ok: true, ip: req.ip }));
    return app;
};

const directives = res =>
    Object.fromEntries(
        res.headers['content-security-policy'].split(';').map(part => {
            const [name, ...values] = part.trim().split(/\s+/);
            return [name, values];
        })
    );

describe('CORS', () => {
    test('is closed by default', async () => {
        const res = await request(appWith(corsMiddleware()))
            .get('/')
            .set('Origin', 'http://a.example');
        expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });

    test('CORS_ORIGINS opens only the listed sites', async () => {
        const app = withEnv({ CORS_ORIGINS: 'http://a.example, https://b.example' }, () =>
            appWith(corsMiddleware())
        );
        const allowed = await request(app).get('/').set('Origin', 'http://a.example');
        expect(allowed.headers['access-control-allow-origin']).toBe('http://a.example');
        const other = await request(app).get('/').set('Origin', 'http://c.example');
        expect(other.headers['access-control-allow-origin']).toBeUndefined();
    });

    test('* never allows credentials', async () => {
        const app = withEnv({ CORS_ORIGINS: '*' }, () => appWith(corsMiddleware()));
        const res = await request(app).get('/').set('Origin', 'http://a.example');
        expect(res.headers['access-control-allow-origin']).toBeDefined();
        expect(res.headers['access-control-allow-credentials']).toBeUndefined();
    });
});

describe('cross-site request guard', () => {
    const login = (req, res, next) => {
        req.session = { user: { username: 'admin' } };
        next();
    };
    const app = appWith(login, crossSiteRequestGuard());
    const post = (target, headers) => request(target).post('/api/admin/config').set(headers);

    test.each([
        ['another site', { 'Sec-Fetch-Site': 'cross-site', Origin: 'http://evil.example' }],
        ['a sibling domain', { 'Sec-Fetch-Site': 'same-site' }],
        [
            'another site over plain HTTP',
            { Host: '192.168.1.5:4000', Origin: 'http://evil.example' },
        ],
        ['another port', { Host: '192.168.1.5:4000', Origin: 'http://192.168.1.5:8080' }],
        ['a sandboxed page', { Host: '192.168.1.5:4000', Origin: 'null' }],
    ])('refuses changes from %s', async (_name, headers) => {
        expect((await post(app, headers)).status).toBe(403);
    });

    test.each([
        ['the admin page over HTTPS', { 'Sec-Fetch-Site': 'same-origin' }],
        [
            'the admin page over HTTP',
            { Host: '192.168.1.5:4000', Origin: 'http://192.168.1.5:4000' },
        ],
        [
            'the admin page behind a proxy',
            {
                Host: 'internal:4000',
                'X-Forwarded-Host': 'posters.example',
                Origin: 'https://posters.example',
            },
        ],
        ['a script without browser headers', {}],
    ])('accepts changes from %s', async (_name, headers) => {
        expect((await post(app, headers)).status).toBe(200);
    });

    test('leaves reading and API key clients alone', async () => {
        const evil = { 'Sec-Fetch-Site': 'cross-site', Origin: 'http://evil.example' };
        expect((await request(app).get('/').set(evil)).status).toBe(200);
        expect((await post(appWith(crossSiteRequestGuard()), evil)).status).toBe(200);
    });

    test('another site cannot run the setup or log in', async () => {
        const evil = { 'Sec-Fetch-Site': 'cross-site', Origin: 'http://evil.example' };
        const target = appWith(crossSiteRequestGuard());
        for (const path of ['/admin/setup', '/setup/', '/admin/login', '/admin/2fa-verify']) {
            expect((await request(target).post(path).set(evil)).status).toBe(403);
            expect((await request(target).post(path)).status).toBe(200);
        }
    });
});

describe('trust proxy', () => {
    const ipFor = async env => {
        const app = express();
        withEnv(env, () => applyTrustProxy(app));
        app.get('/', (req, res) => res.json({ ip: req.ip }));
        return (await request(app).get('/').set('X-Forwarded-For', '6.6.6.6, 203.0.113.9')).body.ip;
    };

    test('takes the address the nearest private proxy saw, not what the visitor claims', async () => {
        expect(await ipFor({ TRUST_PROXY: '' })).toBe('203.0.113.9');
    });

    test('TRUST_PROXY=false ignores the header', async () => {
        expect(await ipFor({ TRUST_PROXY: 'false' })).toMatch(/127\.0\.0\.1$/);
    });

    test('a number is a count of proxies', async () => {
        expect(await ipFor({ TRUST_PROXY: '2' })).toBe('6.6.6.6');
    });
});

describe('security headers', () => {
    test('limit framing, scripts and connections to what the displays need', async () => {
        const res = await request(appWith(securityMiddleware()))
            .get('/')
            .set('Host', 'tv.lan:4000');
        const csp = directives(res);
        expect(csp['frame-ancestors']).toEqual(["'self'"]);
        expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
        expect(csp['script-src']).toContain('https://www.youtube.com');
        expect(csp['script-src']).not.toContain('https://cdn.jsdelivr.net');
        expect(csp['connect-src']).toContain('ws://tv.lan:4000');
        expect(csp['object-src']).toEqual(["'none'"]);
        // Would break plain HTTP on a home network
        expect(csp).not.toHaveProperty('upgrade-insecure-requests');
        expect(res.headers['strict-transport-security']).toBeUndefined();
    });

    test('FRAME_ANCESTORS allows embedding', async () => {
        const app = withEnv({ FRAME_ANCESTORS: 'http://homeassistant.local:8123' }, () =>
            appWith(securityMiddleware())
        );
        const res = await request(app).get('/');
        expect(directives(res)['frame-ancestors']).toContain('http://homeassistant.local:8123');
        expect(res.headers['x-frame-options']).toBeUndefined();
    });

    test('a Host header cannot add its own policy', async () => {
        const res = await request(appWith(securityMiddleware()))
            .get('/')
            .set('Host', "x; script-src 'unsafe-eval' *");
        expect(res.headers['content-security-policy']).not.toContain('unsafe-eval');
    });

    test('only /api-docs may load Scalar from its CDN', async () => {
        const res = await request(appWith(securityMiddleware())).get('/api-docs');
        expect(directives(res)['script-src'].join(' ')).toContain('https://cdn.jsdelivr.net');
    });
});

test('compression runs once when the middleware is reached twice', async () => {
    const compress = compressionMiddleware();
    const app = express();
    app.use(compress, compress);
    app.get('/', (req, res) => res.json({ text: 'x'.repeat(5000) }));
    const res = await request(app).get('/').set('Accept-Encoding', 'gzip');
    expect(res.headers['content-encoding']).toBe('gzip');
    expect(res.body.text).toHaveLength(5000);
});

describe('metrics token', () => {
    const status = async (headers, query = '') => {
        const app = appWith(createMetricsAuth({ logger: {} }));
        const env = { NODE_ENV: 'production', API_ACCESS_TOKEN: 'right-token' };
        const before = { ...process.env };
        Object.assign(process.env, env);
        try {
            return (await request(app).get(`/metrics${query}`).set(headers)).status;
        } finally {
            for (const key of Object.keys(env)) {
                if (before[key] === undefined) delete process.env[key];
                else process.env[key] = before[key];
            }
        }
    };

    test('accepts the token in every supported place', async () => {
        expect(await status({ Authorization: 'Bearer right-token' })).toBe(200);
        expect(await status({ 'X-API-Key': 'right-token' })).toBe(200);
        expect(await status({}, '?apiKey=right-token')).toBe(200);
    });

    test('refuses wrong, missing and repeated values', async () => {
        expect(await status({ Authorization: 'Bearer wrong' })).toBe(401);
        expect(await status({})).toBe(401);
        expect(await status({}, '?apiKey=right-token&apiKey=right-token')).toBe(401);
        expect(await status({ Authorization: `Bearer ${' '.repeat(50000)}x`.slice(0, 7000) })).toBe(
            401
        );
    });
});

test('credentials in a query string are not logged', () => {
    const loggableUrl = require('../../middleware/loggableUrl');
    expect(loggableUrl('/metrics?a=1&apiKey=SECRET&X-Plex-Token=SECRET&b=2')).toBe(
        '/metrics?a=1&apiKey=[hidden]&X-Plex-Token=[hidden]&b=2'
    );
    expect(loggableUrl('/cinema?mode=x')).toBe('/cinema?mode=x');
});
