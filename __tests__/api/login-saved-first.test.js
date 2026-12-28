/**
 * The answer to a login leaves after the login is stored: a quick browser asks for the next page
 * right away, and would be sent back to the login page.
 */
const http = require('http');
const express = require('express');
const bcrypt = require('bcrypt');
const speakeasy = require('speakeasy');

// The logins as Posterrama keeps them, but on a slow disk
jest.mock('session-file-store', () => session => {
    return class SlowStore extends session.MemoryStore {
        set(id, data, done) {
            setTimeout(() => super.set(id, data, done), 150);
        }
    };
});

const PASSWORD = 'made-up-password';
const SECRET = speakeasy.generateSecret().base32;
const pass = (_req, _res, next) => next();
const old = { ...process.env };
let server, store;

beforeAll(async () => {
    process.env.ADMIN_USERNAME = 'admin';
    process.env.ADMIN_PASSWORD_HASH = await bcrypt.hash(PASSWORD, 4);
    const app = express();
    app.use(require('../../middleware/session')({ isDebug: false }));
    app.use(require('../../middleware').crossSiteRequestGuard());
    app.use((req, _res, next) => {
        store = req.sessionStore;
        next();
    });
    app.use(
        '/admin',
        require('../../routes/auth')({
            isAdminSetup: () => true,
            writeEnvFile: jest.fn(),
            restartPM2ForEnvUpdate: jest.fn(),
            isDebug: false,
            isAuthenticated: pass,
            authLimiter: pass,
            asyncHandler: handler => (req, res, next) => handler(req, res, next).catch(next),
            ApiError: Error,
        })
    );
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
});
afterAll(async () => {
    process.env = old;
    await new Promise(resolve => server.close(resolve));
});

/** What the store knows at the moment that the answer begins */
const send = (path, fields, cookie = '') =>
    new Promise((resolve, reject) => {
        const request = http.request(
            {
                port: server.address().port,
                host: '127.0.0.1',
                path,
                method: 'POST',
                agent: false,
                headers: { 'Content-Type': 'application/x-www-form-urlencoded', cookie },
            },
            answer => {
                const known = Object.values(store.sessions).map(one => JSON.parse(one));
                answer.resume();
                answer.on('end', () =>
                    resolve({
                        known,
                        status: answer.statusCode,
                        location: answer.headers.location,
                        cookie: String(answer.headers['set-cookie']?.[0]).split(';')[0],
                    })
                );
            }
        );
        request.on('error', reject);
        request.end(new URLSearchParams(fields).toString());
    });

test('with a password', async () => {
    process.env.ADMIN_2FA_SECRET = '';
    const { status, known } = await send('/admin/login', { username: 'admin', password: PASSWORD });
    expect(status).toBe(200);
    expect(known.some(one => one.user?.username === 'admin')).toBe(true);
});

test('with a password and a code', async () => {
    store.sessions = Object.create(null);
    process.env.ADMIN_2FA_SECRET = SECRET;
    const first = await send('/admin/login', { username: 'admin', password: PASSWORD });
    expect(first.known.some(one => one.tfa_required)).toBe(true);
    const code = speakeasy.totp({ secret: SECRET, encoding: 'base32' });
    const second = await send('/admin/2fa-verify', { totp_code: code }, first.cookie);
    expect([second.status, second.location]).toEqual([302, '/admin']);
    expect(second.known.some(one => one.user?.username === 'admin')).toBe(true);
});
