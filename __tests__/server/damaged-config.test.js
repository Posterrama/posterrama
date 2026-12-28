/** What a power cut, a full disk or an older version leaves behind on disk */
const fs = require('fs');
const path = require('path');
const { createAppFolder, startServer } = require('../../test-support/runningServer');

const onWindows = process.platform === 'win32';
const mode = file => (fs.statSync(file).mode & 0o777).toString(8);

let dir, server;
const file = name => path.join(dir, name);
const settings = () => JSON.parse(fs.readFileSync(file('config.json'), 'utf8'));

afterEach(async () => {
    await server?.stop('SIGKILL');
    server = null;
    fs.rmSync(dir, { recursive: true, force: true });
});

test.each([
    ['empty', ''],
    ['cut off', '{"clockWidget": tr'],
    ['not settings', '[]'],
])(
    'a config.json that is %s is replaced by the last good one',
    async (_, damaged) => {
        dir = createAppFolder({ config: { transitionIntervalSeconds: 42 } });
        fs.renameSync(file('config.json'), file('config.json.backup'));
        fs.writeFileSync(file('config.json'), damaged);

        server = await startServer(dir);
        expect(server.ready).toBe(true);
        expect(settings().transitionIntervalSeconds).toBe(42);
        expect(server.output()).toContain('config.json was damaged');

        const kept = fs.readdirSync(dir).filter(name => name.startsWith('config.json.damaged-'));
        expect(kept).toHaveLength(1);
        expect(fs.readFileSync(file(kept[0]), 'utf8')).toBe(damaged);
        if (!onWindows) expect(mode(file(kept[0]))).toBe('600');

        // The admin tells about it; the public answer has no file names
        const status = await (await server.admin('/api/admin/status')).json();
        expect(status.configRecovery).toMatchObject({
            restoredFrom: 'config.json.backup',
            damagedFile: kept[0],
        });
        const health = await (await fetch(`${server.url}/health?detailed=true`)).json();
        const check = health.checks.find(one => one.name === 'configuration');
        expect(check.status).toBe('warning');
        expect(JSON.stringify(health)).not.toContain('config.json.damaged');
    },
    60000
);

test('without a good config.json.backup the newest usable one in backups/ is used', async () => {
    dir = createAppFolder({ config: { transitionIntervalSeconds: 11 } });
    const good = fs.readFileSync(file('config.json'), 'utf8');
    const backup = (id, content, day) => {
        fs.mkdirSync(file(`backups/config/${id}`), { recursive: true });
        const target = file(`backups/config/${id}/config.json`);
        fs.writeFileSync(target, content);
        fs.utimesSync(target, new Date(day), new Date(day));
    };
    backup('20260101-020000', good.replace('11', '22'), '2026-01-01');
    backup('20260102-020000', good.replace('11', '33'), '2026-01-02');
    // Newer, but Posterrama would not start with it
    backup('20260103-020000', good.replace('11', '99999'), '2026-01-03');
    fs.writeFileSync(file('config.json.backup'), '');
    fs.writeFileSync(file('config.json'), '');

    server = await startServer(dir);
    expect(server.ready).toBe(true);
    expect(settings().transitionIntervalSeconds).toBe(33);
}, 60000);

test('without any usable backup the server stops and says why', async () => {
    dir = createAppFolder();
    fs.writeFileSync(file('config.json'), '{');
    server = await startServer(dir);
    expect(server.ready).toBe(false);
    expect((await server.exited).code).toBe(1);
    expect(server.output()).toContain('Could not read or parse config.json');
    expect(fs.readFileSync(file('config.json'), 'utf8')).toBe('{');
}, 60000);

(onWindows ? test.skip : test)(
    'private files are closed to others, and half-written files are gone',
    async () => {
        dir = createAppFolder();
        const open = (name, content = '[]') => {
            fs.mkdirSync(path.dirname(file(name)), { recursive: true });
            fs.writeFileSync(file(name), content);
            fs.chmodSync(file(name), 0o644);
        };
        open('devices.json');
        open('devices.json.backup');
        open('profiles.json');
        open('config.json.backup', '{}');
        open('sessions/made-up.json', '{}');
        open('backups/config/20260101-020000/config.json', '{}');
        fs.chmodSync(file('sessions'), 0o755);
        const old = new Date(Date.now() - 60000);
        const halves = [
            'devices.json.tmp.1700000000000.abc123',
            '.env.4321.tmp',
            '.config.json.4321.tmp',
            'config.json.4321.1700000000000.tmp',
        ];
        for (const name of [...halves, 'my-own.tmp']) {
            open(name, '{');
            fs.utimesSync(file(name), old, old);
        }

        server = await startServer(dir);
        expect(server.ready).toBe(true);
        const names = [
            'config.json',
            'config.json.backup',
            'devices.json',
            'devices.json.backup',
            'profiles.json',
            'sessions/made-up.json',
            'backups/config/20260101-020000/config.json',
        ];
        expect(names.map(name => [name, mode(file(name))])).toEqual(names.map(n => [n, '600']));
        expect(mode(file('sessions'))).toBe('700');
        expect(halves.filter(name => fs.existsSync(file(name)))).toEqual([]);
        expect(fs.existsSync(file('my-own.tmp'))).toBe(true);

        // Files that are written from now on
        const { ADMIN } = require('../../test-support/runningServer');
        const register = await fetch(`${server.url}/api/devices/register`, { method: 'POST' });
        expect(register.status).toBe(200);
        const login = await fetch(`${server.url}/admin/login`, {
            method: 'POST',
            redirect: 'manual',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(ADMIN),
        });
        expect(login.status).toBeLessThan(400);
        const saved = await server.admin('/api/admin/config', {
            method: 'POST',
            body: { config: { transitionIntervalSeconds: 25 }, env: {} },
        });
        expect(saved.status).toBe(200);
        const sessions = fs.readdirSync(file('sessions')).filter(n => n.endsWith('.json'));
        expect(sessions.length).toBeGreaterThan(1);
        expect(
            [...names, ...sessions.map(n => `sessions/${n}`)].filter(n => mode(file(n)) !== '600')
        ).toEqual([]);

        // A damaged session means: log in again, not an error page
        const cookie = login.headers.getSetCookie().find(one => one.startsWith('posterrama.sid'));
        for (const name of sessions) fs.writeFileSync(file(`sessions/${name}`), '{"cook');
        const page = await fetch(`${server.url}/admin`, {
            redirect: 'manual',
            headers: { Cookie: cookie.split(';')[0], Accept: 'text/html' },
        });
        expect(page.status).toBe(302);
    },
    60000
);
