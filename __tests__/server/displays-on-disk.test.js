/** Displays in a started server: what is on disk after a stop or a crash, and who gets which settings */
const fs = require('fs');
const path = require('path');
const { createAppFolder, startServer } = require('../../test-support/runningServer');

let dir, server;
afterEach(async () => {
    await server?.stop('SIGKILL');
    server = null;
    fs.rmSync(dir, { recursive: true, force: true });
});
const post = async (route, body) => {
    const answer = await fetch(`${server.url}${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    return { status: answer.status, ...(await answer.json()) };
};
const get = async route => (await fetch(`${server.url}${route}`)).json();

test('a crash loses no settings, and a stop no reports', async () => {
    dir = createAppFolder();
    server = await startServer(dir);
    const { deviceId, secret } = await post('/api/devices/register', { name: 'Attic' });
    const beat = title =>
        post('/api/devices/heartbeat', { deviceId, secret, status: { mode: 'cinema', title } });

    // Never seen is not "seen 27 years ago"
    const sla = (await (await server.admin('/health?detailed=true')).json()).checks.find(
        c => c.name === 'device_sla'
    );
    expect(sla).toMatchObject({ status: 'ok', details: { staleErrorCount: 0 } });

    await beat('First');
    await beat('Second');
    const renamed = await server.admin(`/api/devices/${deviceId}`, {
        method: 'PATCH',
        body: { name: 'Cellar' },
    });
    expect(renamed.status).toBe(200);
    await beat('Third');
    await server.stop('SIGKILL');

    server = await startServer(dir);
    expect((await beat('Fourth')).ok).toBe(true);
    expect((await beat('Fifth')).ok).toBe(true);
    await server.stop('SIGTERM');
    const [device] = JSON.parse(fs.readFileSync(path.join(dir, 'devices.json'), 'utf8'));
    expect(device).toMatchObject({ name: 'Cellar', currentState: { title: 'Fifth' } });
}, 60000);

test('/api/v1/config gives a display its own settings, and nobody else', async () => {
    dir = createAppFolder({ config: { clockFormat: '24h' } });
    server = await startServer(dir);
    const { deviceId } = await post('/api/devices/register', { name: 'Attic' });
    await server.admin(`/api/devices/${deviceId}`, {
        method: 'PATCH',
        body: { settingsOverride: { clockFormat: '12h' } },
    });
    expect((await get(`/api/v1/config?deviceId=${deviceId}`)).clockFormat).toBe('12h');
    expect((await get('/api/v1/config')).clockFormat).toBe('24h');
}, 60000);
