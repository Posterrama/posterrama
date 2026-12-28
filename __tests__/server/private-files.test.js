/** Settings, displays and logins on disk are for the owner only, whatever wrote them */
const fs = require('fs');
const path = require('path');
const { ADMIN, createAppFolder, startServer } = require('../../test-support/runningServer');

let dir, server;
afterEach(async () => {
    await server?.stop('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
});

const PRIVATE = /^(config\.json|devices\.json|profiles\.json|\.env($|\.)|sessions\/|backups\/)/;
/** Private files that somebody else can read */
const readable = () =>
    fs
        .readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile())
        .map(entry => path.join(entry.parentPath, entry.name))
        .filter(file => PRIVATE.test(path.relative(dir, file)))
        // A login is written under another name first, which may be gone by now
        .filter(file => (fs.statSync(file, { throwIfNoEntry: false })?.mode || 0) & 0o077)
        .map(file => path.relative(dir, file));

const testOnUnix = process.platform === 'win32' ? () => {} : test;
testOnUnix(
    'files from before, and everything written later',
    async () => {
        dir = createAppFolder();
        const at = name => path.join(dir, name);
        fs.mkdirSync(at('sessions'));
        fs.mkdirSync(at('backups/config/20250101-000000'), { recursive: true });
        fs.copyFileSync(at('config.json'), at('config.json.backup'));
        fs.copyFileSync(at('config.json'), at('backups/config/20250101-000000/config.json'));
        for (const name of ['devices.json', 'profiles.json', 'profiles.json.backup']) {
            fs.writeFileSync(at(name), '[]');
        }
        fs.writeFileSync(at('sessions/old.json'), '{}');
        for (const file of readable()) fs.chmodSync(at(file), 0o644);
        expect(readable().length).toBeGreaterThan(5);

        server = await startServer(dir);
        expect(readable().filter(file => !file.startsWith('.env'))).toEqual([]);
        expect(fs.statSync(at('sessions')).mode & 0o777).toBe(0o700);

        const send = async (route, body, method = 'POST') => {
            const answer = await server.admin(route, { method, body });
            expect({ route, ok: answer.ok }).toEqual({ route, ok: true });
            return answer.json();
        };
        for (const name of ['One', 'Two']) await send('/api/profiles', { name });
        const { deviceId } = await send('/api/devices/register', { name: 'Attic' });
        await send(`/api/devices/${deviceId}`, { name: 'Cellar' }, 'PATCH');
        for (const clockFormat of ['12h', '24h']) {
            await send('/api/admin/config', { config: { clockFormat }, env: { MADE_UP: '1' } });
        }
        const { id } = await send('/api/admin/config-backups', {});
        await send('/api/admin/config-backups/schedule', { enabled: true });
        for (const file of ['config.json', 'devices.json', 'profiles.json', '.env']) {
            await send('/api/admin/config-backups/restore', { backupId: id, file });
        }
        const login = await fetch(`${server.url}/admin/login`, {
            method: 'POST',
            redirect: 'manual',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: ADMIN.username, password: ADMIN.password }),
        });
        expect(login.status).toBeLessThan(400);
        expect(fs.readdirSync(at('sessions')).length).toBeGreaterThan(1);
        await server.stop('SIGTERM');
        expect(readable()).toEqual([]);
    },
    60000
);
