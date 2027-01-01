/**
 * Starting a film on a player: against small servers that answer as Plex, Jellyfin and Kodi do, as
 * far as is known. Not tried next to real ones.
 */
const express = require('express');
const request = require('supertest');
const logger = require('../../utils/logger');
const createRouter = require('../../routes/play');
const { getJellyfinClient, invalidateJellyfinClient } = require('../../lib/jellyfin-helpers');
const { startFakeServer, listenToLog } = require('../../test-support/fakeServer');

const SECRETS = ['plex-secret', 'passing-key', 'jellyfin-secret', 'kodi-secret'];
const KEY = 'plex-Front-Room-103';
const ID = 'a'.repeat(32);
const JELLYFIN_KEY = `jellyfin_Attic_${ID}`;
const TV = {
    name: 'Living room',
    machineIdentifier: 'tv-1',
    product: 'Plex for Apple TV',
    protocolCapabilities: 'timeline,playback,navigation',
};
const SESSION = {
    Id: 'session-1',
    DeviceName: 'Bedroom',
    Client: 'Jellyfin Android TV',
    SupportsRemoteControl: true,
    PlayableMediaTypes: ['Audio', 'Video'],
};

let app;
let config;
let loggedIn;
let titles;
let plex;
let jellyfin;
let kodi;
let logged;
/** What each server has; a test changes it */
let has;

beforeEach(async () => {
    loggedIn = true;
    titles = [];
    has = {
        plexTitle: { ratingKey: '103', type: 'movie', title: 'Salt', year: 2021 },
        clients: [TV],
        plexSays: {},
        sessions: [SESSION],
        jellyfinTitle: { Id: ID, Type: 'Movie', Name: 'Salt', ProductionYear: 2021 },
        jellyfinSays: 204,
        kodiFilms: [{ movieid: 7, title: 'Salt', year: 2021, label: 'Salt' }],
        kodiOpens: 'OK',
    };
    const container = MediaContainer => [200, { MediaContainer }];
    plex = await startFakeServer(({ path }) => {
        if (has.plexSays[path]) return has.plexSays[path];
        if (path === '/library/metadata/103')
            return has.plexTitle ? container({ Metadata: [has.plexTitle] }) : [404, ''];
        if (path === '/clients')
            return container({ size: has.clients.length, Server: has.clients });
        if (path === '/identity') return container({ machineIdentifier: 'server-1' });
        if (path === '/playQueues') return container({ playQueueID: 55 });
        if (path === '/security/token') return container({ token: 'passing-key' });
        if (path === '/player/playback/playMedia')
            return [200, '<Response code="200" status="OK"/>', { 'content-type': 'text/xml' }];
        return [404, ''];
    });
    jellyfin = await startFakeServer(({ method, path }) => {
        if (path === '/Items') return [200, { Items: [has.jellyfinTitle].filter(Boolean) }];
        if (path === '/Sessions') return [200, has.sessions];
        // Asked when it is connected
        if (/^\/(System|Users)/.test(path)) return [200, path === '/Users' ? [] : {}];
        if (method === 'POST' && path === '/Sessions/session-1/Playing')
            return [has.jellyfinSays, ''];
        return [404, ''];
    });
    kodi = await startFakeServer(({ body }) => [
        200,
        body.map(({ id, method }) => ({
            id,
            result:
                method === 'VideoLibrary.GetMovies'
                    ? { movies: has.kodiFilms }
                    : has.kodiOpens || undefined,
        })),
    ]);
    config = {
        mediaServers: [
            {
                type: 'plex',
                name: 'Front-Room',
                enabled: true,
                hostname: '127.0.0.1',
                port: plex.port,
                token: 'plex-secret',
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
    process.env.KODI_PASSWORD = 'kodi-secret';
    app = express();
    app.use(express.json());
    app.use(
        createRouter({
            config,
            isAuthenticated: (req, res, next) =>
                loggedIn ? next() : res.status(401).json({ error: 'Log in' }),
            asyncHandler: fn => (req, res, next) => fn(req, res, next).catch(next),
            getJellyfinClient,
            getTitles: () => titles,
        })
    );
    logged = listenToLog(logger);
});
afterEach(async () => {
    const said = logged();
    jest.restoreAllMocks();
    invalidateJellyfinClient();
    delete process.env.KODI_PASSWORD;
    await Promise.all([plex, jellyfin, kodi].map(one => one.stop()));
    // Whatever happened: no secret in the log
    for (const secret of SECRETS) expect(said).not.toContain(secret);
});

const useKodi = () => {
    config.players = {
        kodi: { enabled: true, hostname: '127.0.0.1', port: kodi.port, username: 'lamp' },
    };
};
const list = async (key = KEY) => {
    const answer = await request(app).get('/api/play').query({ key }).expect(200);
    for (const secret of SECRETS) expect(answer.text).not.toContain(secret);
    return answer.body;
};
const start = (player, key = KEY) => request(app).post('/api/play').send({ key, player });
const LIVING_ROOM = { id: 'plex:tv-1', name: 'Living room', source: 'plex', detail: 'Apple TV' };

test('only for who is logged in, and never kept', async () => {
    const { headers } = await request(app).get('/api/play').query({ key: KEY });
    expect(headers['cache-control']).toBe('no-store');
    loggedIn = false;
    plex.asked.length = 0;
    await request(app).get('/api/play').query({ key: KEY }).expect(401);
    await start('plex:tv-1').expect(401);
    expect(plex.asked).toEqual([]);
});

test('something is missing or strange', async () => {
    await request(app).get('/api/play').expect(400);
    await request(app).get('/api/play?key[a]=1').expect(400);
    const { body } = await start(undefined).expect(400);
    expect(body).toEqual({ error: 'Choose a film and a player first' });
    await start({ id: 'plex:tv-1' }).expect(400);
    await start('plex:tv-1', 'x'.repeat(600)).expect(400);
    expect(await list('plex-Elsewhere-103')).toEqual({ title: '', players: [] });
    expect(await list('plex-Front-Room-103/../../security')).toEqual({ title: '', players: [] });
    await start('plex:tv-1', 'plex-Front-Room-1?x=1').expect(404);
    expect(plex.asked).toEqual([]);
});

test('goes on where somebody stopped, on every kind of player', async () => {
    useKodi();
    const from = (72 * 60 + 5) * 1000 + 400;
    const go = (player, key = KEY) =>
        request(app).post('/api/play').send({ key, player, from }).expect(200);
    await go('plex:tv-1');
    const onPlex = () => plex.asked.filter(one => one.path === '/player/playback/playMedia');
    expect(onPlex()[0].query.offset).toBe(String(from));
    await go('jellyfin:session-1', JELLYFIN_KEY);
    const onJellyfin = () => jellyfin.asked.filter(one => one.method === 'POST');
    expect(onJellyfin()[0].query.startPositionTicks).toBe(String(from * 10000));
    await go('kodi:player');
    expect(kodi.asked.at(-1).body[0].params).toEqual({
        item: { movieid: 7 },
        options: { resume: { hours: 1, minutes: 12, seconds: 5 } },
    });
    // Without it at the beginning
    await start('plex:tv-1').expect(200);
    expect(onPlex()[1].query.offset).toBe('0');
    await start('jellyfin:session-1', JELLYFIN_KEY).expect(200);
    expect(onJellyfin()[1].query.startPositionTicks).toBeUndefined();
    await start('kodi:player').expect(200);
    expect(kodi.asked.at(-1).body[0].params).toEqual({ item: { movieid: 7 } });
    for (const strange of [-1, 1.5, '60', 1e12, null])
        await request(app)
            .post('/api/play')
            .send({ key: KEY, player: 'plex:tv-1', from: strange })
            .expect(400);
});

describe('Plex', () => {
    test('lists only players that can be operated', async () => {
        has.clients = [
            TV,
            { name: 'Old remote', machineIdentifier: 'x', protocolCapabilities: 'timeline' },
            { name: 'Says nothing', machineIdentifier: 'y' },
            { machineIdentifier: 'z', protocolCapabilities: 'playback' },
        ];
        expect(await list()).toEqual({ title: 'Salt', players: [LIVING_ROOM] });
        for (const one of plex.asked) {
            expect(one.headers['x-plex-token']).toBe('plex-secret');
            expect(one.url).not.toContain('plex-secret');
        }
    });

    test('a poster pack of a film that is on a server plays from there', async () => {
        const pack = { key: 'local-salt', type: 'movie', title: 'SALT', year: 2021 };
        titles = [pack, { key: KEY, type: 'movie', title: 'Salt', year: 2021 }];
        expect((await list('local-salt')).players).toEqual([LIVING_ROOM]);
        // Another film with that name, or two of them without a year to tell them apart
        pack.year = 1999;
        expect((await list('local-salt')).players).toEqual([]);
        delete pack.year;
        expect((await list('local-salt')).players).toEqual([LIVING_ROOM]);
        titles.push({ key: 'plex-Front-Room-999', type: 'movie', title: 'Salt', year: 1999 });
        expect((await list('local-salt')).players).toEqual([]);
    });

    test('nothing is open: an empty list, however Plex says it', async () => {
        for (const said of [{ size: 0 }, { Server: null }, {}]) {
            has.plexSays['/clients'] = [200, { MediaContainer: said }];
            expect(await list()).toEqual({ title: 'Salt', players: [] });
        }
        has.plexSays['/clients'] = [200, '<MediaContainer/>'];
        expect((await list()).players).toEqual([]);
    });

    test('starts the film with a queue and a key that passes', async () => {
        expect((await start('plex:tv-1').expect(200)).body).toEqual({ ok: true });
        const queue = plex.asked.find(one => one.path === '/playQueues');
        expect(queue.method).toBe('POST');
        expect(queue.query).toEqual({
            type: 'video',
            uri: 'server://server-1/com.plexapp.plugins.library/library/metadata/103',
            shuffle: '0',
            repeat: '0',
            continuous: '0',
            own: '1',
        });
        const play = plex.asked.find(one => one.path === '/player/playback/playMedia');
        expect(play.headers['x-plex-target-client-identifier']).toBe('tv-1');
        expect(play.headers['x-plex-client-identifier']).toMatch(/^posterrama-[\da-f]{16}$/);
        expect(play.query).toMatchObject({
            providerIdentifier: 'com.plexapp.plugins.library',
            machineIdentifier: 'server-1',
            protocol: 'http',
            port: String(plex.port),
            key: '/library/metadata/103',
            containerKey: '/playQueues/55?window=100&own=1',
            token: 'passing-key',
        });
        // This computer has another address for a TV
        expect(play.query.address).not.toBe('127.0.0.1');
        expect(Number(play.query.commandID)).toBeGreaterThan(0);
        expect(play.url).not.toContain('plex-secret');
    });

    test('without a key that passes it goes without one, never with the real one', async () => {
        has.plexSays['/security/token'] = [500, ''];
        await start('plex:tv-1').expect(200);
        const play = plex.asked.find(one => one.path === '/player/playback/playMedia');
        expect(play.query.token).toBeUndefined();
        expect(play.url).not.toContain('plex-secret');
    });

    test('a player that went away, or was never there, gets nothing', async () => {
        has.clients = [];
        const { body } = await start('plex:tv-1').expect(404);
        expect(body.error).toBe('This player is not there now. Open its app and try again');
        await start('jellyfin:session-1').expect(404);
        await start('constructor').expect(404);
        expect(plex.asked.some(one => one.path === '/playQueues')).toBe(false);
        expect(jellyfin.asked).toEqual([]);
    });

    test('the player does not do it: a sentence, without the key in the log', async () => {
        has.plexSays['/player/playback/playMedia'] = [500, ''];
        const { body } = await start('plex:tv-1').expect(502);
        expect(body.error).toBe('The player did not start the film. Try it on the player itself');
        // The connection breaks: then the error has the whole address in it, with the key
        has.plexSays['/player/playback/playMedia'] = 'break';
        await start('plex:tv-1').expect(502);
        expect(logged()).toContain('Plex did not start the film');
        has.plexSays['/playQueues'] = [200, { MediaContainer: {} }];
        await start('plex:tv-1').expect(502);
    });

    test('a series, and a film that is not there any more', async () => {
        has.plexTitle = { ratingKey: '103', type: 'show', title: 'Red Kites' };
        expect(await list()).toEqual({ title: 'Red Kites', players: [] });
        await start('plex:tv-1').expect(400);
        has.plexTitle = null;
        expect(await list()).toEqual({ title: '', players: [] });
        await start('plex:tv-1').expect(404);
    });

    test('Plex is off', async () => {
        await plex.stop();
        titles = [{ key: KEY, type: 'movie', title: 'Salt', year: 2021 }];
        expect(await list()).toEqual({ title: 'Salt', players: [] });
        const { body } = await start('plex:tv-1').expect(502);
        expect(body.error).toBe('Plex does not answer. Is it on?');
    });

    test('a server that is turned off in Posterrama is not asked', async () => {
        config.mediaServers[0].enabled = false;
        expect((await list()).players).toEqual([]);
        expect(plex.asked).toEqual([]);
    });
});

describe('Jellyfin and Emby', () => {
    test('lists players that can be operated and show a film, and starts it', async () => {
        has.sessions = [
            SESSION,
            { ...SESSION, Id: 'a', SupportsRemoteControl: false },
            { ...SESSION, Id: 'b', PlayableMediaTypes: ['Audio'] },
            { ...SESSION, Id: 'c', PlayableMediaTypes: undefined },
        ];
        expect(await list(JELLYFIN_KEY)).toEqual({
            title: 'Salt',
            players: [
                {
                    id: 'jellyfin:session-1',
                    name: 'Bedroom',
                    source: 'jellyfin',
                    detail: 'Jellyfin Android TV',
                },
            ],
        });
        await start('jellyfin:session-1', JELLYFIN_KEY).expect(200, { ok: true });
        const play = jellyfin.asked.find(one => one.method === 'POST');
        expect(play.path).toBe('/Sessions/session-1/Playing');
        expect(play.query).toMatchObject({ playCommand: 'PlayNow', itemIds: ID });
        // An earlier key without the name of the server
        expect((await list(`jellyfin_${ID}`)).players).toHaveLength(1);
    });

    test('says so when it does not start, or the player left', async () => {
        has.jellyfinSays = 500;
        const { body } = await start('jellyfin:session-1', JELLYFIN_KEY).expect(502);
        expect(body.error).toMatch(/did not start/);
        has.sessions = [];
        await start('jellyfin:session-1', JELLYFIN_KEY).expect(404);
        has.jellyfinTitle = { Id: ID, Type: 'Series', Name: 'Red Kites' };
        expect(await list(JELLYFIN_KEY)).toEqual({ title: 'Red Kites', players: [] });
    });
});

describe('Kodi', () => {
    beforeEach(useKodi);
    const KODI = { id: 'kodi:player', name: 'Kodi', source: 'kodi', detail: '' };

    test('is there when it has the film too, and opens its own', async () => {
        has.kodiFilms = [
            { movieid: 3, title: 'Salt', year: 1999 },
            { movieid: 6, title: 'Salt', year: 2020 },
            { movieid: 7, title: 'Salt', year: 2021 },
        ];
        expect((await list()).players).toEqual([LIVING_ROOM, KODI]);
        await start('kodi:player').expect(200, { ok: true });
        expect(kodi.asked[0].body[0]).toMatchObject({
            method: 'VideoLibrary.GetMovies',
            params: { filter: { field: 'title', operator: 'is', value: 'Salt' } },
        });
        expect(kodi.asked.at(-1).body[0]).toMatchObject({
            method: 'Player.Open',
            params: { item: { movieid: 7 } },
        });
        expect(plex.asked.some(one => one.path === '/playQueues')).toBe(false);
    });

    test('is not there for a film that it does not have', async () => {
        for (const films of [[], [{ movieid: 3, title: 'Salt', year: 1999 }], undefined]) {
            has.kodiFilms = films;
            expect((await list()).players).toEqual([LIVING_ROOM]);
        }
        const { body } = await start('kodi:player').expect(404);
        expect(body.error).toBe('This film is not in Kodi');
        expect(kodi.asked.some(one => one.body[0].method === 'Player.Open')).toBe(false);
    });

    test('without a year only when there is one film with that title', async () => {
        delete has.plexTitle.year;
        expect((await list()).players).toContainEqual(KODI);
        has.kodiFilms.push({ movieid: 8, title: 'Salt', year: 2010 });
        expect((await list()).players).not.toContainEqual(KODI);
    });

    test('plays a film of Plex while Plex is off, and is left out when it is off itself', async () => {
        await plex.stop();
        titles = [{ key: KEY, type: 'movie', title: 'Salt', year: 2021 }];
        expect(await list()).toEqual({ title: 'Salt', players: [KODI] });
        await start('kodi:player').expect(200);
        has.kodiOpens = '';
        await start('kodi:player').expect(502);
        await kodi.stop();
        expect((await list()).players).toEqual([]);
        const { body } = await start('kodi:player').expect(502);
        expect(body.error).toBe('Kodi does not answer. Is it on?');
    });

    test('a film that is still on its way starts nowhere', async () => {
        titles = [{ key: 'radarr_1', type: 'movie', title: 'Salt', year: 2021, comingSoon: true }];
        expect(await list('radarr_1')).toEqual({ title: 'Salt', players: [] });
    });

    test('is not waited for longer than a few seconds', async () => {
        kodi.answer = () => null;
        const begin = Date.now();
        expect((await list()).players).toEqual([LIVING_ROOM]);
        expect(Date.now() - begin).toBeLessThan(5000);
    });
});
