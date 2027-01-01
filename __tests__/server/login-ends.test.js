/** Logging in with a code, scanning a screen before it, and what a new password ends */
const fs = require('fs');
const speakeasy = require('speakeasy');
const { ADMIN, createAppFolder, startServer } = require('../../test-support/runningServer');

const secret = speakeasy.generateSecret({ length: 20 }).base32;
let dir, server;
afterEach(async () => {
    await server?.stop('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
});
const start = async env => {
    dir = createAppFolder({ env });
    server = await startServer(dir);
};

/** A browser: remembers its cookies and does not follow redirects by itself */
const browser = () => {
    const cookies = new Map();
    const send = async (path, options = {}) => {
        const answer = await fetch(`${server.url}${path}`, {
            redirect: 'manual',
            ...options,
            headers: {
                ...options.headers,
                cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; '),
            },
        });
        for (const line of answer.headers.getSetCookie()) {
            const [, name, value] = line.match(/^([^=]+)=([^;]*)/);
            if (value) cookies.set(name, value);
            else cookies.delete(name);
        }
        return answer;
    };
    const post = (path, values) =>
        send(path, { method: 'POST', body: new URLSearchParams(values) });
    return {
        send,
        logIn: (password = ADMIN.password, more = {}) =>
            post('/admin/login', { username: ADMIN.username, password, ...more }),
        sendCode: totp_code => post('/admin/2fa-verify', { totp_code }),
        isIn: async () => (await send('/api/admin/config')).status === 200,
    };
};
const changePassword = async newPassword => {
    const answer = await server.admin('/api/admin/change-password', {
        method: 'POST',
        body: { currentPassword: ADMIN.password, newPassword, confirmPassword: newPassword },
    });
    expect(answer.status).toBe(200);
};
const sessionFiles = () => fs.readdirSync(`${dir}/sessions`).length;
const QR_CODE = '/admin?auto-register=true&device-id=tv%2F1&device-name=Attic%20%E2%82%AC%26';
const SCREEN_PAGE = '/admin?auto-register=true&device-id=tv%2F1&device-name=Attic%20%E2%82%AC%26';

test('logging out takes a real request, not only opening the address', async () => {
    await start();
    const visitor = browser();
    await visitor.logIn();
    expect((await visitor.send('/admin/logout')).headers.get('location')).toBe('/admin');
    expect(await visitor.isIn()).toBe(true);
    const elsewhere = await visitor.send('/admin/logout', {
        method: 'POST',
        headers: { origin: 'https://elsewhere.example', 'sec-fetch-site': 'cross-site' },
    });
    expect(elsewhere.status).toBe(403);
    expect(await visitor.isIn()).toBe(true);
    const answer = await visitor.send('/admin/logout', {
        method: 'POST',
        headers: { accept: 'application/json' },
    });
    expect(await answer.json()).toEqual({ success: true });
    expect(await visitor.isIn()).toBe(false);
}, 60000);

const DAY = 24 * 60 * 60;
const daysOf = answer =>
    (Date.parse(answer.headers.get('set-cookie').match(/expires=([^;]+)/i)[1]) - Date.now()) /
    1000 /
    DAY;
test('the app on a phone stays logged in for a year after its last use, a browser a week', async () => {
    await start();
    const [visitor, phone] = [browser(), browser()];
    await visitor.logIn();
    await phone.logIn(ADMIN.password, { stay: '1' });
    expect(daysOf(await visitor.send('/api/admin/config'))).toBeCloseTo(7, 1);
    expect(daysOf(await phone.send('/api/admin/config'))).toBeCloseTo(365, 1);
}, 60000);

describe('halfway a login with a code', () => {
    test('a phone stays logged in with a code too', async () => {
        await start({ ADMIN_2FA_SECRET: secret });
        const phone = browser();
        await phone.logIn(ADMIN.password, { stay: '1' });
        await phone.sendCode(speakeasy.totp({ secret, encoding: 'base32' }));
        expect(daysOf(await phone.send('/api/admin/config'))).toBeCloseTo(365, 1);
    }, 60000);

    test('the right code still works', async () => {
        await start({ ADMIN_2FA_SECRET: secret });
        const visitor = browser();
        await visitor.logIn();
        const answer = await visitor.sendCode(speakeasy.totp({ secret, encoding: 'base32' }));
        expect(answer.headers.get('location')).toBe('/admin');
        expect(await visitor.isIn()).toBe(true);
    }, 60000);

    test('a new password means starting again', async () => {
        await start({ ADMIN_2FA_SECRET: secret });
        const visitor = browser();
        await visitor.logIn();
        await changePassword('another-password');
        const answer = await visitor.sendCode(speakeasy.totp({ secret, encoding: 'base32' }));
        expect(answer.headers.get('location')).toBe('/admin/login');
        expect(await visitor.isIn()).toBe(false);
    }, 60000);

    test('turning codes off means starting again, and not that every code can be worked out', async () => {
        await start({ ADMIN_2FA_SECRET: secret });
        const visitor = browser();
        await visitor.logIn();
        const off = await server.admin('/api/admin/2fa/disable', {
            method: 'POST',
            body: { password: ADMIN.password },
        });
        expect(off.status).toBe(200);
        const code = speakeasy.totp({ secret: '', encoding: 'base32' });
        const answer = await visitor.sendCode(code);
        expect(answer.headers.get('location')).toBe('/admin/login');
        expect(await visitor.isIn()).toBe(false);
    }, 60000);
});

describe('a screen that was scanned before logging in', () => {
    test('comes back after the password, and asking leaves nothing on the server', async () => {
        await start();
        const before = sessionFiles();
        for (let i = 0; i < 5; i++) await browser().send(QR_CODE);
        const visitor = browser();
        expect((await visitor.send(QR_CODE)).headers.get('location')).toBe('/admin/login');
        expect(sessionFiles()).toBe(before);

        expect((await (await visitor.logIn()).json()).redirectTo).toBe(SCREEN_PAGE);
        // Only once
        expect((await (await visitor.logIn()).json()).redirectTo).toBe('/admin');
    }, 60000);

    test('comes back after the code', async () => {
        await start({ ADMIN_2FA_SECRET: secret });
        const visitor = browser();
        await visitor.send(QR_CODE);
        await visitor.logIn();
        const answer = await visitor.sendCode(speakeasy.totp({ secret, encoding: 'base32' }));
        expect(answer.headers.get('location')).toBe(SCREEN_PAGE);
    }, 60000);
});

test('a new password ends the live logs that are open', async () => {
    await start();
    const visitor = browser();
    await visitor.logIn();
    const streams = await Promise.all(
        ['/api/admin/logs/stream', '/api/admin/events'].map(async path => {
            const answer = await visitor.send(path);
            expect(answer.status).toBe(200);
            let text = '';
            const done = (async () => {
                for await (const part of answer.body) text += Buffer.from(part);
                return text;
            })();
            return { done, text: () => text };
        })
    );
    // One reaches the stream of the log, the other the one with events of the screens
    const write = async message => {
        await server.admin('/api/admin/notify/test', { method: 'POST', body: { message } });
        await server.admin('/api/admin/sse-test', { method: 'POST' });
    };
    const events = text => (text.match(/after the change|SSE_TEST_DEVICE/g) || []).length;
    await write('before the change');
    for (let i = 0; i < 50 && !events(streams[1].text()); i++)
        await new Promise(resolve => setTimeout(resolve, 100));
    const before = streams.map(stream => events(stream.text()));
    expect(before[1]).toBeGreaterThan(0);
    await changePassword('another-password');
    await write('after the change');
    const ended = [];
    for (const stream of streams) {
        // Ends by itself
        ended.push(events(await stream.done));
    }
    expect(ended).toEqual(before);
}, 60000);

test('guessing pairing codes stops, also with a made-up address in every request', async () => {
    await start();
    const guess = i =>
        fetch(`${server.url}/api/devices/pair`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `203.0.113.${i}` },
            body: JSON.stringify({ code: String(100000 + i) }),
        }).then(answer => answer.status);
    const answers = [];
    for (let i = 0; i < 40; i++) answers.push(await guess(i));
    expect(answers.slice(0, 30)).toEqual(Array(30).fill(400));
    expect(answers.slice(30)).toEqual(Array(10).fill(429));
}, 60000);

test('pairing many screens at once behind one proxy works', async () => {
    await start();
    for (let i = 0; i < 40; i++) {
        const address = { 'X-Forwarded-For': `192.168.1.${i}` };
        const json = { 'Content-Type': 'application/json' };
        const { deviceId } = await fetch(`${server.url}/api/devices/register`, {
            method: 'POST',
            headers: { ...json, ...address },
            body: JSON.stringify({ installId: `tv-${i}`, name: `TV ${i}` }),
        }).then(answer => answer.json());
        const { code } = await server
            .admin(`/api/devices/${deviceId}/pairing-code`, { method: 'POST', body: {} })
            .then(answer => answer.json());
        const paired = await fetch(`${server.url}/api/devices/pair`, {
            method: 'POST',
            headers: { ...json, ...address },
            body: JSON.stringify({ code }),
        });
        expect(paired.status).toBe(200);
    }
}, 60000);
