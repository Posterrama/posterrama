/** The log of a started server: when something happened, and nothing to log in with */
const fs = require('fs');
const { ADMIN, createAppFolder, startServer } = require('../../test-support/runningServer');

let dir, server;
afterEach(async () => {
    await server?.stop('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
});

test('times are those of the server, whatever the clock on the screens shows', async () => {
    dir = createAppFolder({ config: { clockTimezone: 'Asia/Tokyo' } });
    server = await startServer(dir, { env: { TZ: 'America/St_Johns' } });
    const login = await fetch(`${server.url}/admin/login`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: ADMIN.username, password: ADMIN.password }),
    });
    expect(login.status).toBeLessThan(400);
    const session = /posterrama\.sid=s%3A([^.]+)\./.exec(
        login.headers.get('set-cookie') || ''
    )?.[1];
    expect(session).toBeTruthy();

    const { logs } = await (await server.admin('/api/admin/logs?limit=1000')).json();
    expect(logs.some(line => line.message.includes('Admin login successful'))).toBe(true);
    for (const { timestamp } of logs) {
        expect(timestamp).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d-0[23]:30$/);
        // What the admin makes of it for "x ago"
        const age = Date.now() - Date.parse(timestamp.replace(' ', 'T'));
        expect(age).toBeGreaterThanOrEqual(0);
        expect(age).toBeLessThan(60000);
    }
    expect(JSON.stringify(logs) + server.output()).not.toContain(session);
}, 60000);
