/**
 * The settings as a form for the app on the phone: everything the admin can choose is in it, and
 * what it says to send keeps exactly what was chosen.
 */
const express = require('express');
const request = require('supertest');
const createRouter = require('../../routes/settings-form');
const { allLookFields } = require('../../public/admin-ui/look-settings.js');
const { allSystemFields } = require('../../public/admin-ui/system-settings.js');

let app;
let config;
let screens;
let profiles;
let loggedIn;
let living;
beforeEach(() => {
    loggedIn = true;
    living = false;
    config = {
        cinemaMode: true,
        mediaServers: [{ type: 'plex', enabled: true, token: 'a-secret' }],
        cinema: { design: 'classic' },
        mqtt: { enabled: true, broker: { host: 'broker.test', password: 'another-secret' } },
    };
    screens = {
        hall: {
            id: 'hall',
            settingsOverride: { mode: 'wallart', cinema: { pinnedMediaKey: 'plex-Den-7' } },
        },
        bar: { id: 'bar', profileId: 'warm' },
    };
    profiles = { warm: { id: 'warm', settings: { cinema: { design: 'museum' } } } };
    app = express();
    app.use(express.json());
    app.use(
        createRouter({
            isAuthenticated: (req, res, next) =>
                loggedIn ? next() : res.status(401).json({ error: 'Log in' }),
            asyncHandler: work => (req, res, next) => work(req, res, next).catch(next),
            readConfig: async () => JSON.parse(JSON.stringify(config)),
            deviceStore: { getById: async id => screens[id] },
            profilesStore: { getById: async id => profiles[id] },
            hasLiving: () => living,
        })
    );
});
const form = async (body = {}) =>
    (await request(app).post('/api/settings/form').send(body).expect(200)).body;
const topicsOf = one => [...one.groups.flatMap(group => group.topics), ...one.system];
const fieldsOf = one => topicsOf(one).flatMap(topic => topic.fields);
const field = (one, key) => fieldsOf(one).find(known => known.key === key);

test('is for who is logged in, and for screens that exist', async () => {
    await request(app).post('/api/settings/form').send({ screen: 'gone' }).expect(404);
    await request(app)
        .post('/api/settings/form')
        .send({ set: [1] })
        .expect(400);
    loggedIn = false;
    await request(app).post('/api/settings/form').send({}).expect(401);
});

test('gives nothing away that is secret', async () => {
    const text = JSON.stringify(await form());
    expect(text).not.toMatch(/a-secret|another-secret/);
});

test('every setting of the admin can come in it', async () => {
    const seen = new Set();
    const visited = new Set();
    // Chooses everything that can be chosen, and looks what comes with it
    const walk = async () => {
        const next = [{}];
        for (const set of next) {
            const one = await form({ set });
            for (const known of fieldsOf(one)) seen.add(known.key);
            for (const known of [...fieldsOf(one), { key: 'mode', options: one.modes }])
                for (const [i, choice] of [
                    known.on && { set: known.on },
                    ...(known.options || []),
                ].entries()) {
                    const id = `${one.mode}|${known.key}|${i}`;
                    if (!choice || choice.isOn || visited.has(id)) continue;
                    visited.add(id);
                    next.push({ ...set, ...choice.set });
                }
        }
    };
    config.mediaServers.push(
        { type: 'romm', enabled: true, url: 'http://romm.test' },
        { type: 'jellyfin', enabled: true }
    );
    config.mediaServers[0].musicLibraryNames = ['Music'];
    living = true;
    await walk();
    const missing = [...allLookFields(), ...allSystemFields()]
        .map(one => one.field.key)
        .filter(key => !seen.has(key));
    expect([...new Set(missing)]).toEqual(['serverPort']);
}, 120000);

test('Living Posters are only in it where they can be made', async () => {
    expect(field(await form(), 'cinema.living.enabled')).toBeUndefined();
    living = true;
    expect(field(await form(), 'cinema.living.enabled')).toBeDefined();
});

test('a choice for all screens says what to send, with everything that goes along', async () => {
    const before = await form();
    expect(before).toMatchObject({ mode: 'cinema', changed: [], save: [], reset: null });
    const museum = before.looks.find(one => one.title === 'Museum');
    const after = await form({ set: museum.set });
    expect(after.looks.find(one => one.isOn).title).toBe('Museum');
    expect(after.preview.cinema.design).toBe('museum');
    expect(after.save).toEqual([
        {
            method: 'POST',
            path: '/api/admin/config',
            body: { config: { cinema: { design: 'museum' } }, env: {} },
        },
    ]);
});

test('for one screen only that screen changes, and keeps what hangs there', async () => {
    const before = await form({ screen: 'hall' });
    expect(before.mode).toBe('wallart');
    expect(before.system).toEqual([]);
    const cinema = before.modes.find(one => one.id === 'cinema');
    const { save, changed } = await form({ screen: 'hall', set: cinema.set });
    expect(changed).toEqual(['cinemaMode', 'wallartMode.enabled']);
    expect(save).toEqual([
        {
            method: 'PATCH',
            path: '/api/devices/hall',
            body: {
                settingsOverride: {
                    mode: 'cinema',
                    cinemaMode: true,
                    wallartMode: { enabled: false },
                    cinema: { pinnedMediaKey: 'plex-Den-7' },
                },
            },
        },
    ]);
    expect(before.reset.body).toEqual({
        settingsOverride: { cinema: { pinnedMediaKey: 'plex-Den-7' } },
    });
});

test('a screen goes along with its profile', async () => {
    const one = await form({ screen: 'bar' });
    expect(field(one, 'cinema.design').value).toBe('museum');
    expect(one.reset).toBeNull();
});

test('nothing else can be changed through it', async () => {
    const { changed, save } = await form({
        set: { mediaServers: [], serverPort: 1, '__proto__.x': 1, 'cinema.design': 'scene' },
    });
    expect(changed).toEqual(['cinema.design']);
    expect(save).toHaveLength(1);
    expect({}.x).toBeUndefined();
});

test('backups, the smart home and a restart have a way of their own', async () => {
    const { save, restarts } = await form({
        set: { 'backups.retention': 9, 'mqtt.broker.port': 1884, 'siteServer.enabled': true },
    });
    expect(restarts).toBe(true);
    expect(save.map(one => one.path)).toEqual([
        '/api/admin/config',
        '/api/admin/config-backups/schedule',
        '/api/admin/mqtt/reconnect',
        '/api/admin/restart-app',
    ]);
    expect(save[1].body).toMatchObject({ retention: 9, enabled: true });
});

test('says what is not right', async () => {
    const wrong = await form({ set: { 'backups.retention': 900 } });
    expect(field(wrong, 'backups.retention').problem).toBe('From 1 to 60');
    const right = await form({ set: { 'backups.retention': 7 } });
    expect(field(right, 'backups.retention').problem).toBe('');
});
