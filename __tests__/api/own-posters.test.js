/**
 * Own posters: their folder, the uploads, and what a screen gets to know about them. With real
 * files, and with the local directory off as a source.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const request = require('supertest');

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(600, 7)]);
const OTHER = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(700, 9)]);

let root;
let app;
let config;
let loggedIn;
let cleared;
let device;
let profile;

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-own-'));
    config = {
        localDirectory: { enabled: false, rootPath: path.join(root, 'media') },
        ownPosters: { enabled: true, every: 5, order: 'random' },
    };
    loggedIn = true;
    cleared = [];
    device = null;
    profile = null;
    app = express();
    app.use(
        require('../../routes/own-posters')({
            config,
            isAuthenticated: (req, res, next) => (loggedIn ? next() : res.status(401).end()),
            asyncHandler: fn => (req, res, next) => fn(req, res, next).catch(next),
            cacheManager: { clear: what => cleared.push(what) },
        })
    );
    app.use(
        '/get-config',
        require('../../routes/config-public')({
            config,
            validateGetConfigQuery: (req, res, next) => next(),
            cacheMiddleware: () => (req, res, next) => next(),
            isDebug: false,
            deviceStore: { getById: async () => device, findByInstallId: async () => null },
            profilesStore: { getById: async () => profile },
        })
    );
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const own = (...names) => path.join(root, 'media', 'own', ...names);
const upload = (name, content = JPEG, ifExists = 'ask') =>
    request(app)
        .post('/api/own-posters')
        .field('ifExists', ifExists)
        .attach('files', content, name);
const forScreen = async (query = '') =>
    (await request(app).get(`/get-config${query}`).expect(200)).body.ownPosters;
const names = async () =>
    (await request(app).get('/api/own-posters').expect(200)).body.pictures.map(one => one.name);

test('an uploaded picture is in the folder of its own, can be seen and deleted', async () => {
    expect(await names()).toEqual([]);
    await upload('House rules.jpg').expect(200);
    await upload('Cinema night.jpg', OTHER).expect(200);
    // Only the pictures: no files with details next to them
    expect(fs.readdirSync(own()).sort()).toEqual(['Cinema night.jpg', 'House rules.jpg']);
    expect(await names()).toEqual(['Cinema night.jpg', 'House rules.jpg']);
    expect(cleared).toEqual(['GET', 'GET']);

    const { pictures } = await forScreen();
    expect(pictures.map(one => one.title)).toEqual(['Cinema night', 'House rules']);
    loggedIn = false; // A screen is not logged in
    const picture = await request(app).get(pictures[1].url).expect(200);
    expect(picture.headers['content-type']).toBe('image/jpeg');
    expect(picture.body.equals(JPEG)).toBe(true);

    loggedIn = true;
    await request(app).delete('/api/own-posters/House%20rules.jpg').expect(200);
    await request(app).delete('/api/own-posters/House%20rules.jpg').expect(404);
    expect(await names()).toEqual(['Cinema night.jpg']);
    expect(cleared).toHaveLength(3);
});

test('a name that is taken is asked about, and a replaced picture gets another address', async () => {
    await upload('Rules.jpg').expect(200);
    fs.utimesSync(own('Rules.jpg'), 1000, 1000);
    const [{ url }] = (await forScreen()).pictures;
    expect((await upload('Rules.jpg', OTHER).expect(409)).body.code).toBe('exists');
    await upload('Rules.jpg', OTHER, 'replace').expect(200);
    expect(await names()).toEqual(['Rules.jpg']);
    expect(fs.readFileSync(own('Rules.jpg')).equals(OTHER)).toBe(true);
    expect((await forScreen()).pictures[0].url).not.toBe(url);
});

test('takes only pictures, and only in its own folder', async () => {
    await upload('Rules.jpg', Buffer.from('just some text')).expect(400);
    await upload('Film.mp4').expect(400);
    await request(app)
        .post('/api/own-posters?targetDirectory=posters')
        .field('targetDirectory', 'posters')
        .attach('files', JPEG, 'Notice.jpg')
        .expect(200);
    expect(await names()).toEqual(['Notice.jpg']);
    expect(fs.existsSync(path.join(root, 'media', 'posters'))).toBe(false);
});

test('needs a login for everything but the pictures, and gives no other files', async () => {
    fs.mkdirSync(own(), { recursive: true });
    fs.writeFileSync(path.join(root, 'secret.jpg'), JPEG);
    fs.writeFileSync(own('notes.txt'), 'x');
    fs.writeFileSync(own('.hidden.jpg'), JPEG);
    fs.symlinkSync(path.join(root, 'secret.jpg'), own('link.jpg'));
    expect(await names()).toEqual([]);
    for (const name of ['notes.txt', '.hidden.jpg', 'link.jpg', '..%2F..%2Fsecret.jpg', 'no.jpg'])
        await request(app).get(`/own-posters/${name}`).expect(404);
    await request(app).delete('/api/own-posters/..%2F..%2Fsecret.jpg').expect(404);
    expect(fs.existsSync(path.join(root, 'secret.jpg'))).toBe(true);

    loggedIn = false;
    await request(app).get('/api/own-posters').expect(401);
    await upload('Rules.jpg').expect(401);
    await request(app).delete('/api/own-posters/notes.txt').expect(401);
});

test('a screen gets them only when they are on, also by its profile or its own settings', async () => {
    await upload('Rules.jpg').expect(200);
    config.ownPosters = undefined; // An existing configuration
    expect(await forScreen()).toEqual({
        enabled: false,
        every: 10,
        order: 'in-turn',
        pictures: [],
    });

    device = { id: 'tv', profileId: 'hall' };
    profile = { id: 'hall', settings: { ownPosters: { enabled: true, every: 4 } } };
    expect(await forScreen('?deviceId=tv')).toMatchObject({
        enabled: true,
        every: 4,
        pictures: [{ title: 'Rules' }],
    });
    device.settingsOverride = { ownPosters: { every: 1 } };
    expect((await forScreen('?deviceId=tv')).every).toBe(2);
    device.settingsOverride = { ownPosters: { enabled: false } };
    expect(await forScreen('?deviceId=tv')).toMatchObject({ enabled: false, pictures: [] });
});

test('they are never among the titles of your own files', async () => {
    await upload('Rules.jpg').expect(200);
    fs.mkdirSync(path.join(root, 'media', 'posters'));
    fs.writeFileSync(path.join(root, 'media', 'posters', 'Paper Lantern (2001).jpg'), OTHER);
    const LocalDirectorySource = require('../../sources/local');
    const source = new LocalDirectorySource({ ...config.localDirectory, enabled: true });
    const items = await source.fetchMedia([], 'poster', 100);
    expect(items.map(item => item.title)).toEqual(['Paper Lantern']);
});
