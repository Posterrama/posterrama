/** Asking Radarr for a film, against a small server that answers as Radarr does */
const express = require('express');
const request = require('supertest');
const logger = require('../../utils/logger');
const createRouter = require('../../routes/wanted');
const { startFakeServer, listenToLog } = require('../../test-support/fakeServer');

const COVER = 'https://image.tmdb.org/t/p/original/1.jpg'; // What Radarr really says
const film = (tmdbId, title, more) => ({
    tmdbId,
    title,
    year: 2024,
    runtime: 118,
    genres: ['Drama'],
    overview: `${title} is made up.`,
    images: [{ coverType: 'poster', remoteUrl: COVER }],
    remotePoster: COVER,
    ...more,
});

let app;
let config;
let loggedIn;
let radarr;
let films;
let profiles;
let folders;
let adding;
let logged;

beforeEach(async () => {
    loggedIn = true;
    films = [
        film(123, 'Orbit Nine'),
        film(124, 'Night Bus', { id: 4, hasFile: false, monitored: true }),
        film(125, 'Fathom', { id: 5, hasFile: true, movieFileId: 9 }),
    ];
    profiles = [
        { id: 4, name: 'HD-1080p', items: [] },
        { id: 6, name: 'Ultra-HD' },
    ];
    folders = [
        { id: 1, path: '/films', accessible: true, freeSpace: 1 },
        { id: 2, path: '/away', accessible: false },
        { id: 3, path: '/more' },
    ];
    adding = () => [201, { id: 9 }];
    radarr = await startFakeServer(({ method, path, query, body }) => {
        if (method === 'POST') return adding(body);
        if (path === '/api/v3/qualityprofile') return [200, profiles];
        if (path === '/api/v3/rootfolder') return [200, folders];
        if (path !== '/api/v3/movie/lookup') return [404, ''];
        const [, id] = /^tmdb:(\d+)$/.exec(query.term) || [];
        return [200, id ? films.filter(one => one.tmdbId === Number(id)) : films];
    });
    config = {
        comingSoon: {
            enabled: false,
            sources: [
                { type: 'sonarr', enabled: true, url: 'http://127.0.0.1:1', apiKey: 'other' },
                { type: 'radarr', enabled: false, url: radarr.url, apiKey: 'radarr-secret' },
            ],
        },
    };
    app = express();
    app.use(express.json());
    app.use(
        createRouter({
            config,
            isAuthenticated: (req, res, next) =>
                loggedIn ? next() : res.status(401).json({ error: 'Log in' }),
        })
    );
    logged = listenToLog(logger);
});
afterEach(async () => {
    const said = logged();
    jest.restoreAllMocks();
    await radarr.stop();
    expect(said).not.toContain('radarr-secret');
    for (const { url, headers } of radarr.asked) {
        expect(url).not.toContain('radarr-secret');
        expect(headers['x-api-key']).toBe('radarr-secret');
    }
});

const choices = () => request(app).get('/api/wanted');
const search = title => request(app).get('/api/wanted/search').query({ title });
const add = wish => request(app).post('/api/wanted').send(wish);
const added = () => radarr.asked.filter(one => one.method === 'POST');

test('only for who is logged in', async () => {
    loggedIn = false;
    await choices().expect(401);
    await search('Orbit').expect(401);
    await add({ id: 123 }).expect(401);
    expect(radarr.asked).toEqual([]);
});

test('without Radarr there is nothing to choose from', async () => {
    for (const comingSoon of [
        undefined,
        { sources: [] },
        { sources: [{ type: 'radarr', url: radarr.url, apiKey: '' }] },
    ]) {
        config.comingSoon = comingSoon;
        const { body } = await choices().expect(200);
        expect(body).toEqual({ isSet: false, profiles: [], folders: [] });
        expect((await search('Orbit').expect(400)).body.error).toBe('Connect Radarr first');
        await add({ id: 123 }).expect(400);
    }
    expect(radarr.asked).toEqual([]);
});

test('the profiles and folders, also while the coming films are not shown', async () => {
    const answer = await choices().expect(200);
    expect(answer.headers['cache-control']).toBe('no-store');
    expect(answer.body).toEqual({
        isSet: true,
        profiles: [
            { id: 4, name: 'HD-1080p' },
            { id: 6, name: 'Ultra-HD' },
        ],
        folders: ['/films', '/more'],
    });
});

test('finds films, with what is there already, and without pictures from elsewhere', async () => {
    films.push({ title: 'No number' }, { tmdbId: 126, title: 'Moth' });
    const { body, text } = await search(' orbit ').expect(200);
    expect(radarr.asked[0].query).toEqual({ term: 'orbit' });
    expect(body.films).toEqual([
        {
            id: 123,
            title: 'Orbit Nine',
            year: 2024,
            minutes: 118,
            genres: ['Drama'],
            about: 'Orbit Nine is made up.',
            state: 'new',
        },
        expect.objectContaining({ id: 124, state: 'waiting' }),
        expect.objectContaining({ id: 125, state: 'there' }),
        { id: 126, title: 'Moth', year: 0, minutes: 0, genres: [], about: '', state: 'new' },
    ]);
    expect(text).not.toMatch(/tmdb|image/);
    films = Array.from({ length: 30 }, (_, i) => film(200 + i, `Red Kites ${i}`));
    expect((await search('kites')).body.films).toHaveLength(12);
    await search('').expect(400);
    await search('x'.repeat(201)).expect(400);
    await request(app).get('/api/wanted/search?title[a]=1').expect(400);
});

test('adds a film with the first profile and folder, and lets Radarr look for it', async () => {
    const { body } = await add({ id: 123, profile: null }).expect(200);
    expect(body).toEqual({ ok: true, title: 'Orbit Nine' });
    const [{ path, body: sent }] = added();
    expect(path).toBe('/api/v3/movie');
    expect(sent).toEqual({
        title: 'Orbit Nine',
        tmdbId: 123,
        year: 2024,
        qualityProfileId: 4,
        rootFolderPath: '/films',
        monitored: true,
        minimumAvailability: 'released',
        addOptions: { searchForMovie: true },
    });
    await add({ id: 123, profile: 6, folder: '/more' }).expect(200);
    expect(added()[1].body).toMatchObject({ qualityProfileId: 6, rootFolderPath: '/more' });
});

test('takes only what Radarr has itself', async () => {
    expect((await add({ id: 123, profile: 5 }).expect(400)).body.error).toMatch(/this profile/);
    await add({ id: 123, profile: '4' }).expect(400);
    for (const folder of ['/etc', '/away', '', ['/films']])
        expect((await add({ id: 123, folder }).expect(400)).body.error).toMatch(/this folder/);
    for (const id of [undefined, '123', 0, -1, 1.5, { a: 1 }]) await add({ id }).expect(400);
    expect((await add({ id: 999 }).expect(404)).body.error).toBe('Radarr does not know this film');
    folders = [];
    expect((await add({ id: 123 }).expect(400)).body.error).toMatch(/no folder or profile/);
    expect(added()).toEqual([]);
});

test('a film that is there already is fine, also when somebody else was just first', async () => {
    await add({ id: 124 }).expect(200, { ok: true, title: 'Night Bus' });
    expect(added()).toEqual([]);
    adding = () => {
        films[0] = film(123, 'Orbit Nine', { id: 9 });
        return [400, [{ errorCode: 'MovieExistsValidator' }]];
    };
    await add({ id: 123 }).expect(200, { ok: true, title: 'Orbit Nine' });
});

test('a film that is turned off in Radarr will not come, and says so', async () => {
    films = [film(127, 'Moth', { id: 6, hasFile: false, monitored: false })];
    expect((await search('moth').expect(200)).body.films[0].state).toBe('new');
    expect((await add({ id: 127 }).expect(400)).body.error).toMatch(/not monitored/);
    expect(added()).toEqual([]);
});

test('Radarr refuses, does not know the key, or is off: a sentence', async () => {
    adding = () => [400, [{ errorMessage: 'made-up detail' }]];
    expect((await add({ id: 123 }).expect(502)).body).toEqual({
        error: 'Radarr did not add this film. Try it in Radarr',
    });
    radarr.answer = () => [401, ''];
    expect((await choices().expect(502)).body.error).toMatch(/does not accept the API key/);
    // The answer of another program
    radarr.answer = () => [200, { hello: 1 }];
    await choices().expect(502);
    await radarr.stop();
    const { body } = await search('orbit').expect(502);
    expect(body.error).toMatch(/Nothing answers at 127\.0\.0\.1/);
    expect(JSON.stringify(body)).not.toContain('radarr-secret');
});

test('the key does not go along to another server', async () => {
    const other = await startFakeServer(() => [200, []]);
    adding = () => [307, '', { location: `${other.url}/api/v3/movie` }];
    await add({ id: 123 }).expect(502);
    radarr.answer = () => [302, '', { location: `${other.url}/login` }];
    await choices().expect(502);
    expect(other.asked).toEqual([]);
    await other.stop();
});
