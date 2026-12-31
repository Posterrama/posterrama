/**
 * Screens with a real server and real connections: merging, removing, and what they hear when
 * settings change.
 */
const { createHash, randomBytes, randomUUID } = require('crypto');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const { createAppFolder, startServer } = require('../../test-support/runningServer');

const minutesAgo = n => new Date(Date.now() - n * 60000).toISOString();
const makeScreen = (name, more) => {
    const secret = randomBytes(32).toString('hex');
    return {
        secret,
        stored: {
            id: randomUUID(),
            name,
            location: '',
            installId: `inst-${name}`,
            hardwareId: `hw-${name}`,
            secretHash: `sha256:${createHash('sha256').update(secret).digest('hex')}`,
            createdAt: minutesAgo(9999),
            updatedAt: minutesAgo(9999),
            lastSeenAt: null,
            clientInfo: {},
            currentState: {},
            settingsOverride: {},
            tags: [],
            pairing: {},
            ...more,
        },
    };
};
const old = makeScreen('Old hallway', {
    location: 'Hall',
    lastSeenAt: minutesAgo(9999),
    plexUsername: 'ada',
    settingsOverride: { displayRotation: 90 },
});
const hallway = makeScreen('Hallway 2', { settingsOverride: { showPoster: false } });
const attic = makeScreen('Attic', { currentState: { mode: 'cinema' } });
const cellar = makeScreen('Cellar');
const orphan = makeScreen('Shed', { profileId: 'long-gone' });
const all = [old, hallway, attic, cellar, orphan];

let dir, server;
const sockets = [];

/** The connection of a display, with everything it hears */
const connect = ({ stored, secret }) =>
    new Promise((resolve, reject) => {
        const socket = new WebSocket(`${server.url.replace('http', 'ws')}/ws/devices`);
        sockets.push(socket);
        const display = { socket, heard: [], closed: null };
        socket.on('error', reject);
        socket.on('close', (code, reason) => (display.closed = [code, String(reason)]));
        socket.on('open', () =>
            socket.send(JSON.stringify({ kind: 'hello', deviceId: stored.id, secret }))
        );
        socket.on('message', data => {
            const message = JSON.parse(data);
            if (message.kind === 'hello-ack') return resolve(display);
            if (!['sync-tick', 'media-updated'].includes(message.kind)) display.heard.push(message);
        });
    });
const until = async test => {
    for (let i = 0; i < 100 && !(await test()); i++) await new Promise(r => setTimeout(r, 50));
};
const send = async (method, route, body) => {
    const answer = await server.admin(route, { method, body });
    return { status: answer.status, body: await answer.json() };
};
const beat = ({ stored, secret }, status) =>
    fetch(`${server.url}/api/devices/heartbeat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: stored.id, secret, status }),
    });
const configOf = async ({ stored }, fresh = '') =>
    (
        await fetch(`${server.url}/get-config${fresh}`, { headers: { 'X-Device-Id': stored.id } })
    ).json();
const save = async change => {
    const { config } = (await send('GET', '/api/admin/config')).body;
    return send('POST', '/api/admin/config', { config: { ...config, ...change }, env: {} });
};

beforeAll(async () => {
    dir = createAppFolder({
        config: { filmNight: { screens: [old.stored.id, attic.stored.id] } },
    });
    fs.writeFileSync(path.join(dir, 'devices.json'), JSON.stringify(all.map(one => one.stored)));
    server = await startServer(dir);
}, 60000);
afterAll(async () => {
    sockets.forEach(one => one.terminate());
    await server?.stop('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
});

test('a live screen goes on after it was merged into its old record', async () => {
    const display = await connect(hallway);
    const { status, body } = await send('POST', `/api/devices/${old.stored.id}/merge`, {
        sourceIds: [hallway.stored.id],
    });
    expect([status, body.merged]).toEqual([200, 1]);
    expect(body.deviceId).toBe(hallway.stored.id);

    // The browser still gets in, and hears that it has other settings
    expect((await beat(hallway)).status).toBe(200);
    await until(() => display.heard.length);
    expect(display.heard).toEqual([expect.objectContaining({ type: 'core.mgmt.reload' })]);
    expect(display.closed).toBeNull();

    const screens = (await send('GET', '/api/devices')).body;
    expect(screens.map(one => one.name).sort()).toEqual(['Attic', 'Cellar', 'Old hallway', 'Shed']);
    expect(screens.find(one => one.name === 'Old hallway')).toMatchObject({
        id: hallway.stored.id,
        location: 'Hall',
        plexUsername: 'ada',
        settingsOverride: { displayRotation: 90 },
        wsConnected: true,
    });
    // And it still takes part in film night
    const { settings } = (await send('GET', '/api/film-night')).body;
    expect(settings.screens).toEqual([hallway.stored.id, attic.stored.id]);
    display.socket.close();
});

test('two screens that are both connected are not merged', async () => {
    const [one, two] = [await connect(attic), await connect(cellar)];
    const { status, body } = await send('POST', `/api/devices/${attic.stored.id}/merge`, {
        sourceIds: [cellar.stored.id],
    });
    expect([status, body.error]).toEqual([409, 'more_than_one_connected']);
    expect((await beat(cellar)).status).toBe(200);
    one.socket.close();
    two.socket.close();
});

test('after another mode under Look a screen asks for its own settings', async () => {
    await send('PATCH', `/api/devices/${attic.stored.id}`, {
        settingsOverride: { mode: 'cinema', cinemaMode: true, wallartMode: { enabled: false } },
    });
    const display = await connect(attic);
    let atThatMoment;
    display.socket.on('message', data => {
        if (JSON.parse(data).kind === 'config-updated') atThatMoment ||= configOf(cellar);
    });
    await configOf(cellar); // Kept by the server for a while
    expect((await save({ cinemaMode: false, wallartMode: { enabled: true } })).status).toBe(200);
    await until(() => display.heard.length);
    expect(display.heard).toEqual([{ kind: 'config-updated', payload: {} }]);
    // By then the new settings are there
    expect((await atThatMoment).wallartMode.enabled).toBe(true);
    expect((await configOf(attic)).cinemaMode).toBe(true);
    display.socket.close();
});

test('other settings in a profile do the same, and a profile has to exist', async () => {
    const made = await send('POST', '/api/profiles', { id: 'kids', settings: {} });
    expect(made.status).toBe(201);
    const route = `/api/devices/${cellar.stored.id}`;
    expect(await send('PATCH', route, { profileId: 'nope' })).toMatchObject({
        status: 400,
        body: { error: 'profile_not_found' },
    });
    expect((await send('PATCH', route, { profileId: 'kids' })).status).toBe(200);
    const display = await connect(cellar);
    await send('PATCH', '/api/profiles/kids', { settings: { cinemaMode: true } });
    await until(() => display.heard.length);
    expect(display.heard).toEqual([{ kind: 'config-updated', payload: {} }]);
    expect((await configOf(cellar)).cinemaMode).toBe(true);
    expect((await send('PATCH', route, { profileId: null })).status).toBe(200);
    display.socket.close();
});

test('a profile with an odd id or description is not made', async () => {
    for (const body of [
        { id: {}, name: 'D' },
        { id: '../x' },
        { id: 'x'.repeat(65) },
        { name: 'E', description: {} },
    ])
        expect([body, (await send('POST', '/api/profiles', body)).status]).toEqual([body, 400]);
});

test('a profile without an id gets one, and one that is gone does not stop other changes', async () => {
    const made = await send('POST', '/api/profiles', { id: '', name: 'Guests' });
    expect([made.status, made.body.id.length > 0]).toEqual([201, true]);
    const { stored } = orphan;
    const answer = await send('PATCH', `/api/devices/${stored.id}`, {
        name: 'Shed 2',
        profileId: 'long-gone',
    });
    expect(answer.status).toBe(200);
});

test('a name given while connecting with a code is cut as well', async () => {
    const { body } = await send('POST', `/api/devices/${orphan.stored.id}/pairing-code`, {});
    const answer = await fetch(`${server.url}/api/devices/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: body.code, token: body.token, name: 'y'.repeat(5000) }),
    });
    expect(answer.status).toBe(200);
    const { name } = (await send('GET', `/api/devices/${orphan.stored.id}`)).body;
    expect(name).toHaveLength(100);
});

test('a name is text, and not longer than a name can be', async () => {
    const route = `/api/devices/${cellar.stored.id}`;
    for (const body of [{ name: {} }, { name: 5 }, { location: [1] }, { name: 'x'.repeat(101) }])
        expect([body, (await send('PATCH', route, body)).status]).toEqual([body, 400]);
    expect((await send('PATCH', route, { name: 'x'.repeat(100) })).status).toBe(200);
    expect((await send('PATCH', route, { name: 'Cellar' })).status).toBe(200);
    // Everybody on the network can do this
    const answer = await fetch(`${server.url}/api/devices/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'y'.repeat(50000), installId: 'z'.repeat(20000) }),
    });
    const { deviceId } = await answer.json();
    const { name, installId } = (await send('GET', `/api/devices/${deviceId}`)).body;
    expect([name.length, installId.length]).toEqual([100, 256]);
    await send('DELETE', `/api/devices/${deviceId}`);
});

test('mode.cycle goes to the next mode, and the screen stays there', async () => {
    const display = await connect(attic);
    await beat(attic);
    const { stored } = attic;
    for (const [now, next] of [
        ['cinema', 'screensaver'],
        ['screensaver', 'wallart'],
        ['wallart', 'cinema'],
    ]) {
        display.heard.length = 0;
        await fetch(`${server.url}/api/devices/heartbeat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                deviceId: stored.id,
                secret: attic.secret,
                status: { mode: now },
            }),
        });
        await send('POST', `/api/devices/${stored.id}/command`, { type: 'mode.cycle' });
        await until(() => display.heard.length);
        expect(display.heard[0]).toMatchObject({ type: 'mode.navigate', payload: { mode: next } });
        const { cinemaMode, wallartMode } = await configOf(attic, '?nocache=1');
        expect([cinemaMode, wallartMode.enabled]).toEqual([next === 'cinema', next === 'wallart']);
    }
    // Once more, before the display has reported its new mode
    display.heard.length = 0;
    await send('POST', `/api/devices/${stored.id}/command`, { type: 'mode.cycle' });
    await until(() => display.heard.length);
    expect(display.heard[0].payload).toEqual({ mode: 'screensaver' });
    display.socket.close();
});

test('a screen cannot make the browser of the owner open another address', async () => {
    const poster = '/image?server=Home&path=%2Flibrary%2Fmetadata%2F1%2Fthumb%2F2';
    const seen = async () =>
        (await send('GET', '/api/devices')).body.find(one => one.id === attic.stored.id)
            .currentState;
    await beat(attic, { mode: 'cinema', title: 'Fathom', posterUrl: poster });
    expect(await seen()).toMatchObject({ title: 'Fathom', posterUrl: poster });
    await beat(attic, {
        mode: 'cinema',
        posterUrl: '/admin/logout',
        backgroundUrl: { a: 1 },
        more: 'x'.repeat(1000),
    });
    const after = await seen();
    expect(after).toMatchObject({ title: 'Fathom', posterUrl: null, backgroundUrl: null });
    expect(after).not.toHaveProperty('more');
    // And more than a screen has to tell is not even read
    expect((await beat(attic, { title: 'x'.repeat(300 * 1024) })).status).toBe(413);
});

test('a removed screen is disconnected at once', async () => {
    const display = await connect(cellar);
    expect((await send('DELETE', `/api/devices/${cellar.stored.id}`)).status).toBe(200);
    await until(() => display.closed);
    expect(display.closed).toEqual([1008, 'Device removed']);
    expect((await beat(cellar)).status).toBe(401);
});

test('with "always different" screens hear at once what the others show', async () => {
    expect((await save({ syncEnabled: 'different' })).status).toBe(200);
    expect((await configOf(attic, '?nocache=1')).syncEnabled).toBe('different');
    const display = await connect(attic);
    const show = async (screen, shows) =>
        (
            await beat(screen, { mode: 'cinema', apart: { shows, takes: 'cinema:', stays: false } })
        ).json();
    expect((await show(attic, 'a')).otherScreens).toMatchObject({ shows: 'a', screens: [] });
    expect((await show(hallway, 'b')).otherScreens.screens).toEqual([
        expect.objectContaining({ shows: 'a' }),
    ]);
    const last = () => display.heard.filter(one => one.kind === 'other-screens').pop();
    await until(() => last()?.payload.screens.length);
    expect(last().payload.screens[0].shows).toBe('b');
    // With another choice it hears nothing of it any more
    expect(await (await beat(hallway, { mode: 'cinema', apart: null })).json()).not.toHaveProperty(
        'otherScreens'
    );
    display.socket.close();
});

test('a profile can have a choice of its own', async () => {
    const { body: profile } = await send('POST', '/api/profiles', {
        name: 'Hall',
        settings: { syncEnabled: 'different' },
    });
    await save({ syncEnabled: false });
    await send('PATCH', `/api/devices/${attic.stored.id}`, { profileId: profile.id });
    expect((await configOf(attic, '?nocache=2')).syncEnabled).toBe('different');
    expect((await configOf(orphan, '?nocache=2')).syncEnabled).toBe(false);
    expect((await save({ syncEnabled: 'sometimes' })).status).toBe(400);
});
