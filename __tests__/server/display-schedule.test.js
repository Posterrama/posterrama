/** On and off times: from the general settings through a profile to one screen, on a real server */
const fs = require('fs');
const { createAppFolder, freePort, startServer } = require('../../test-support/runningServer');

let dir, server, sitePort, device;
const general = {
    enabled: true,
    on: '08:00',
    off: '23:00',
    days: { fri: { on: '18:00', off: '01:00' }, sun: { allDayOff: true } },
};

const save = (config, env = {}) =>
    server.admin('/api/admin/config', { method: 'POST', body: { config, env } });
const change = (route, body, method = 'PATCH') =>
    server.admin(route, { method, body }).then(answer => answer.json());
const schedule = async (id, url = server.url) => {
    const headers = id ? { 'X-Device-Id': id } : {};
    return (await (await fetch(`${url}/get-config?nocache=1`, { headers })).json()).displaySchedule;
};

beforeAll(async () => {
    sitePort = await freePort();
    dir = createAppFolder({ config: { siteServer: { enabled: true, port: sitePort } } });
    server = await startServer(dir);
    device = await change('/api/devices/register', { name: 'Attic' }, 'POST');
}, 60000);
afterAll(async () => {
    await server?.stop('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
});

test('screens are always on until somebody sets times', async () => {
    expect((await schedule()).enabled).toBe(false);
    expect((await schedule(device.deviceId)).enabled).toBe(false);
});

test('the general times reach every screen, but not the public page', async () => {
    expect((await save({ displaySchedule: general })).status).toBe(200);
    expect(await schedule(device.deviceId)).toEqual(general);
    expect(await schedule(null, `http://127.0.0.1:${sitePort}`)).toEqual({ enabled: false });
});

test('a profile and one screen can have times of their own', async () => {
    const profile = await change('/api/profiles', { name: 'Kids', settings: {} }, 'POST');
    await change(`/api/devices/${device.deviceId}`, { profileId: profile.id });
    expect(await schedule(device.deviceId)).toEqual(general);

    // The days replace all days, also when one of them is off all day in the general times
    const kids = { enabled: true, on: '07:00', off: '19:00', days: { sun: { on: '09:00' } } };
    await change(`/api/profiles/${profile.id}`, { settings: { displaySchedule: kids } });
    expect(await schedule(device.deviceId)).toEqual(kids);

    const own = { ...kids, off: '20:00', days: {} };
    await change(`/api/devices/${device.deviceId}`, { settingsOverride: { displaySchedule: own } });
    expect(await schedule(device.deviceId)).toEqual(own);
    expect(await schedule()).toEqual(general);

    // Always on, whatever the others do
    await change(`/api/devices/${device.deviceId}`, {
        settingsOverride: { displaySchedule: { enabled: false } },
    });
    expect((await schedule(device.deviceId)).enabled).toBe(false);
});

test('a day that is taken away is gone', async () => {
    await save({ displaySchedule: { days: { sat: { on: '10:00' } } } });
    const stored = JSON.parse(fs.readFileSync(`${dir}/config.json`, 'utf8')).displaySchedule;
    expect(stored).toEqual({ ...general, days: { sat: { on: '10:00' } } });
    await save({ displaySchedule: { days: {} } });
    expect((await schedule()).days).toEqual({});
});

test.each([
    ['a time that does not exist', { on: '24:30' }],
    ['a time of a day that does not exist', { days: { mon: { off: 'late' } } }],
])('%s is refused', async (_name, wrong) => {
    const before = await schedule();
    const answer = await save({ displaySchedule: wrong });
    expect([answer.status, await schedule()]).toEqual([400, before]);
});

test('the server knows when a dark screen goes on again', async () => {
    const beat = status =>
        fetch(`${server.url}/api/devices/heartbeat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ deviceId: device.deviceId, secret: device.secret, status }),
        });
    const state = async () =>
        (await (await server.admin(`/api/devices/${device.deviceId}`)).json()).currentState;
    await beat({ mode: 'cinema', poweredOff: true, offUntil: '2026-12-29T08:00' });
    expect(await state()).toMatchObject({ poweredOff: true, offUntil: '2026-12-29T08:00' });
    await beat({ mode: 'cinema', poweredOff: false, offUntil: null });
    expect(await state()).toMatchObject({ poweredOff: false, offUntil: null });
});
