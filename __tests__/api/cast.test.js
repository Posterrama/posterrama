/**
 * Who plays in a film and what was stopped halfway: against small servers that answer as Plex and
 * Jellyfin do.
 */
const express = require('express');
const request = require('supertest');
const logger = require('../../utils/logger');
const createRouter = require('../../routes/cast');
const { createCast } = require('../../lib/cast');
const { getJellyfinClient, invalidateJellyfinClient } = require('../../lib/jellyfin-helpers');
const { startFakeServer, listenToLog } = require('../../test-support/fakeServer');

const SECRETS = ['plex-secret', 'jellyfin-secret'];
const KEY = 'plex-Front-Room-103';
const ID = 'a'.repeat(32);
const MINUTE = 60000;
const now = () => Math.round(Date.now() / 1000);

let app;
let config;
let loggedIn;
let plex;
let jellyfin;
let logged;
/** What each server has; a test changes it */
let has;

const film = (ratingKey, title, year, more) => ({
    ratingKey: String(ratingKey),
    type: 'movie',
    title,
    year,
    thumb: `/library/metadata/${ratingKey}/thumb/1`,
    ...more,
});

beforeEach(async () => {
    loggedIn = true;
    has = {
        film: film(103, 'Salt', 2021, {
            Role: [
                { id: 7, tag: 'Ada Quill', role: 'The Captain', thumb: '/library/people/7' },
                { id: 8, tag: 'Ben Marrow', thumb: 'https://elsewhere.example/8.jpg' },
                { id: 7, tag: 'Ada Quill', role: 'Her sister' },
                { tag: 'Nobody knows' },
            ],
        }),
        sections: [
            { key: '1', type: 'movie', title: 'Films' },
            { key: '2', type: 'show', title: 'Series' },
            { key: '3', type: 'movie', title: 'Private' },
            { key: '4', type: 'artist', title: 'Music' },
        ],
        withActor: {
            '1|7': [
                film(103, 'Salt', 2021),
                film(203, 'Salt', 2021),
                film(104, 'Fathom', 2022),
                film(105, 'Moth', 2010, { viewCount: 2 }),
            ],
            '2|7': [film(301, 'Red Kites', 2018, { type: 'show', viewedLeafCount: 3 })],
        },
        onDeck: [],
        people: [
            {
                Id: 'p1',
                Name: 'Ada Quill',
                Role: 'The Captain',
                Type: 'Actor',
                PrimaryImageTag: 'x',
            },
            { Id: 'p2', Name: 'Cal Ridge', Type: 'Director' },
        ],
        users: [
            { Id: 'guest', LastActivityDate: '2026-01-01T00:00:00Z' },
            { Id: 'ada', LastActivityDate: '2026-12-01T00:00:00Z' },
            { Id: 'gone', LastActivityDate: '2026-12-31T00:00:00Z', Policy: { IsDisabled: true } },
        ],
        items: [],
        says: {},
    };
    const container = MediaContainer => [200, { MediaContainer }];
    plex = await startFakeServer(({ path, query }) => {
        if (path in has.says) return has.says[path];
        if (path === '/library/metadata/103')
            return has.film ? container({ Metadata: [has.film] }) : [404, ''];
        if (path === '/library/sections') return container({ Directory: has.sections });
        const [, section, what] = /^\/library\/sections\/(\d)\/(\w+)$/.exec(path) || [];
        if (what === 'onDeck') return container({ Metadata: section === '1' ? has.onDeck : [] });
        if (what === 'all')
            return container({ Metadata: has.withActor[`${section}|${query.actor}`] });
        return [404, ''];
    });
    jellyfin = await startFakeServer(({ path, query }) => {
        if (path === '/Users/Me') return [400, ''];
        if (path === '/Users') return [200, has.users];
        if (path === '/Library/VirtualFolders')
            return [
                200,
                [
                    { ItemId: 'f1', Name: 'Films', CollectionType: 'movies' },
                    { ItemId: 'f2', Name: 'Series', CollectionType: 'tvshows' },
                    { ItemId: 'f3', Name: 'Songs', CollectionType: 'music' },
                ],
            ];
        if (path === '/Items' && query.Ids)
            return [200, { Items: [{ Id: ID, Name: 'Salt', Type: 'Movie', People: has.people }] }];
        if (path === '/Items') return [200, { Items: query.ParentId === 'f1' ? has.items : [] }];
        return /^\/System/.test(path) ? [200, {}] : [404, ''];
    });
    config = {
        mediaServers: [
            {
                type: 'plex',
                name: 'Front-Room',
                enabled: true,
                hostname: '127.0.0.1',
                port: plex.port,
                token: 'plex-secret',
                movieLibraryNames: ['Films'],
                showLibraryNames: ['Series'],
            },
            {
                type: 'jellyfin',
                name: 'Attic',
                enabled: true,
                hostname: '127.0.0.1',
                port: jellyfin.port,
                apiKey: 'jellyfin-secret',
            },
        ],
    };
    app = express();
    app.use(
        createRouter({
            config,
            isAuthenticated: (req, res, next) =>
                loggedIn ? next() : res.status(401).json({ error: 'Log in' }),
            asyncHandler: fn => (req, res, next) => fn(req, res, next).catch(next),
            getJellyfinClient,
            getTitles: () => [
                { key: 'local-salt', type: 'movie', title: 'Salt', year: 2021 },
                { key: KEY, type: 'movie', title: 'Salt', year: 2021 },
            ],
        })
    );
    logged = listenToLog(logger);
});
afterEach(async () => {
    const said = logged();
    jest.restoreAllMocks();
    invalidateJellyfinClient();
    await Promise.all([plex, jellyfin].map(one => one.stop()));
    for (const secret of SECRETS) expect(said).not.toContain(secret);
});

const ask = async (path, query) => {
    const answer = await request(app).get(path).query(query).expect(200);
    expect(answer.headers['cache-control']).toBe('no-store');
    for (const secret of SECRETS) expect(answer.text).not.toContain(secret);
    return answer.body;
};
const cast = (key = KEY) => ask('/api/cast', { key });
const halfway = async () => (await ask('/api/halfway')).films;

test('only for who is logged in', async () => {
    loggedIn = false;
    await request(app).get('/api/cast').query({ key: KEY }).expect(401);
    await request(app).get('/api/halfway').expect(401);
    expect(plex.asked).toEqual([]);
});

describe('who plays in it', () => {
    test('Plex: each person once, with the other titles at home, watched ones first', async () => {
        const { title, people } = await cast();
        expect(title).toBe('Salt');
        expect(people.map(one => [one.name, one.role])).toEqual([
            ['Ada Quill', 'The Captain / Her sister'],
            ['Ben Marrow', ''],
        ]);
        expect(people[0].photoUrl).toBe('/image?server=Front-Room&path=%2Flibrary%2Fpeople%2F7');
        // Not from a website that the image route does not read
        expect(people[1]).toMatchObject({ photoUrl: null, titles: [] });
        // Without the film itself, also not its second copy
        expect(people[0].titles).toEqual([
            {
                key: 'plex-Front-Room-301',
                title: 'Red Kites',
                year: 2018,
                isSeries: true,
                isSeen: true,
                posterUrl: '/image?server=Front-Room&path=%2Flibrary%2Fmetadata%2F301%2Fthumb%2F1',
            },
            expect.objectContaining({ title: 'Moth', isSeen: true }),
            expect.objectContaining({ title: 'Fathom', isSeen: false }),
        ]);
    });

    test('a poster pack has the cast of that film on the server', async () => {
        expect((await cast('local-salt')).people).toHaveLength(2);
        expect((await cast('local-other')).people).toEqual([]);
    });

    test('a library that Posterrama may not show is never looked at', async () => {
        await cast();
        expect(plex.asked.some(one => one.path.startsWith('/library/sections/3'))).toBe(false);
        expect(plex.asked.some(one => one.path.startsWith('/library/sections/4'))).toBe(false);
        for (const one of plex.asked) expect(one.headers['x-plex-token']).toBe('plex-secret');
    });

    test('is asked once in a while only', async () => {
        const first = await cast();
        const asked = plex.asked.length;
        expect(await cast()).toEqual(first);
        expect(plex.asked).toHaveLength(asked);
    });

    test('the other titles do not come: the people are there, and it looks again later', async () => {
        has.says['/library/sections/1/all'] = [500, ''];
        expect((await cast()).people.map(one => one.titles)).toEqual([null, null]);
        delete has.says['/library/sections/1/all'];
        expect((await cast()).people[0].titles).toHaveLength(3);
    });

    test('a slow server is not waited for', async () => {
        has.says['/library/sections/2/all'] = null;
        const castOf = createCast({
            config,
            getJellyfinClient,
            getTitles: () => [],
            waitMs: 80,
        });
        const begin = Date.now();
        const { people } = await castOf(KEY);
        expect(Date.now() - begin).toBeLessThan(1500);
        expect(people.map(one => one.titles)).toEqual([null, null]);
    });

    test('strange questions, a film that is gone and a server that is off', async () => {
        await request(app).get('/api/cast').expect(400);
        await request(app).get('/api/cast?key[a]=1').expect(400);
        await request(app)
            .get('/api/cast')
            .query({ key: 'x'.repeat(600) })
            .expect(400);
        expect(await cast('plex-Front-Room-103/../../x')).toEqual({ title: '', people: [] });
        has.film = { ratingKey: '103', title: 'Salt' };
        expect(await cast()).toEqual({ title: 'Salt', people: [] });
        await plex.stop();
        const { body } = await request(app).get('/api/cast').query({ key: KEY }).expect(502);
        expect(body.error).toBe('The server of this film does not answer');
    });

    test('Jellyfin: the same, watched by who used it last', async () => {
        has.items = [
            { Id: ID, Name: 'Salt', Type: 'Movie' },
            {
                Id: 'b2',
                Name: 'Fathom',
                Type: 'Movie',
                ProductionYear: 2022,
                ImageTags: { Primary: 'x' },
                UserData: { Played: true },
            },
        ];
        const { people } = await cast(`jellyfin_Attic_${ID}`);
        expect(people).toEqual([
            {
                id: 'p1',
                name: 'Ada Quill',
                role: 'The Captain',
                photoUrl: '/image?server=Attic&path=%2FItems%2Fp1%2FImages%2FPrimary',
                titles: [
                    {
                        key: 'jellyfin_Attic_b2',
                        title: 'Fathom',
                        year: 2022,
                        isSeries: false,
                        isSeen: true,
                        posterUrl: '/image?server=Attic&path=%2FItems%2Fb2%2FImages%2FPrimary',
                    },
                ],
            },
        ]);
        const others = jellyfin.asked.filter(one => one.query.PersonIds);
        expect(others.map(one => one.query.ParentId).sort()).toEqual(['f1', 'f2']);
        for (const one of others) expect(one.query.UserId).toBe('ada');
    });
});

describe('what was stopped halfway', () => {
    const stopped = (id, title, at, more) =>
        film(id, title, 2021, {
            duration: 100 * MINUTE,
            viewOffset: at * MINUTE,
            lastViewedAt: now() - id,
            ...more,
        });

    test('films only, the last one first, and not what was hardly begun or as good as done', async () => {
        has.onDeck = [
            stopped(300, 'Fathom', 50),
            stopped(200, 'Salt', 40),
            stopped(201, 'Only looked', 1),
            stopped(207, 'Put on for a moment', 4),
            stopped(202, 'At the titles', 95),
            stopped(203, 'Last winter', 50, { lastViewedAt: now() - 200 * 86400 }),
            stopped(204, 'A short one', 10, { duration: 20 * MINUTE }),
            stopped(205, 'An episode', 20, { type: 'episode' }),
            film(206, 'Not begun', 2020, { duration: 100 * MINUTE }),
        ];
        has.items = [
            {
                Id: 'b2',
                Name: 'Moth',
                Type: 'Movie',
                RunTimeTicks: 97 * MINUTE * 10000,
                UserData: {
                    PlaybackPositionTicks: 30 * MINUTE * 10000,
                    LastPlayedDate: new Date().toISOString(),
                },
            },
        ];
        const films = await halfway();
        expect(films.map(one => one.title)).toEqual(['Moth', 'Salt', 'Fathom']);
        expect(films[0]).toMatchObject({
            key: 'jellyfin_Attic_b2',
            at: 30 * MINUTE,
            length: 97 * MINUTE,
            posterUrl: null,
        });
        expect(films[1]).toMatchObject({
            key: 'plex-Front-Room-200',
            at: 40 * MINUTE,
            length: 100 * MINUTE,
            posterUrl: '/image?server=Front-Room&path=%2Flibrary%2Fmetadata%2F200%2Fthumb%2F1',
        });
        // Only the chosen film library, and only what somebody themselves was watching
        const parts = plex.asked.filter(one => one.path.endsWith('onDeck'));
        expect(parts.map(one => one.path)).toEqual(['/library/sections/1/onDeck']);
        const query = jellyfin.asked.find(one => one.query.Filters)?.query;
        expect(query).toMatchObject({ UserId: 'ada', Filters: 'IsResumable', ParentId: 'f1' });
    });

    test('one server is off: the films of the other', async () => {
        has.onDeck = [stopped(200, 'Salt', 40)];
        await jellyfin.stop();
        expect((await halfway()).map(one => one.title)).toEqual(['Salt']);
        has.says['/library/sections'] = [200, '<html>'];
        expect(await halfway()).toEqual([]);
        config.mediaServers = undefined;
        expect(await halfway()).toEqual([]);
    });
});
