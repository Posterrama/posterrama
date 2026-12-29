const express = require('express');
const request = require('supertest');
const createPublicApiRouter = require('../../routes/public-api');

test('the stored age ratings are dropped after a save, also when they were just being read', async () => {
    let films = 1;
    let hold = Promise.resolve();
    const listed = jest.fn(async () => {
        const Metadata = Array.from({ length: films }, () => ({ contentRating: 'PG' }));
        await hold;
        return { MediaContainer: { Metadata } };
    });
    const query = async path =>
        path === '/library/sections'
            ? { MediaContainer: { Directory: [{ key: '1', type: 'movie', title: 'Films' }] } }
            : listed();
    const ratingCache = { invalidateCache: jest.fn(async () => {}) };
    const router = createPublicApiRouter({
        config: { mediaServers: [{ type: 'plex', enabled: true }] },
        logger: { info() {}, warn() {}, error() {}, debug() {} },
        ratingCache,
        ratingsUtil: require('../../utils/ratings'),
        getPlexClient: async () => ({ query }),
        isAuthenticated: (req, res, next) => next(),
        asyncHandler: fn => fn,
        isDebug: false,
    });
    const app = express().use(router);
    const read = async () =>
        (await request(app).get('/api/sources/plex/ratings-with-counts')).body.data[0].count;

    expect(await read()).toBe(1);
    films = 2;
    expect(await read()).toBe(1);
    await router.clearRatings();
    expect(ratingCache.invalidateCache).toHaveBeenCalledWith('plex');

    let release;
    hold = new Promise(resolve => (release = resolve));
    const early = read();
    while (listed.mock.calls.length < 2) await new Promise(r => setTimeout(r, 5));
    await router.clearRatings();
    films = 3;
    release();
    expect(await early).toBe(2);
    expect(await read()).toBe(3);
});

test('a library that cannot be read is told, and the rest is not kept as the whole list', async () => {
    let broken = true;
    const libraries = [
        { key: '1', type: 'movie', title: 'Films' },
        { key: '2', type: 'show', title: 'Series' },
    ];
    const query = async path => {
        if (path === '/library/sections') return { MediaContainer: { Directory: libraries } };
        if (broken && path.includes('/sections/2/')) throw new Error('500');
        const contentRating = path.includes('/sections/2/') ? 'TV-14' : 'PG';
        return { MediaContainer: { Metadata: [{ contentRating }] } };
    };
    const router = createPublicApiRouter({
        config: { mediaServers: [{ type: 'plex', enabled: true }] },
        logger: { info() {}, warn() {}, error() {}, debug() {} },
        ratingCache: { invalidateCache: jest.fn(async () => {}) },
        ratingsUtil: require('../../utils/ratings'),
        getPlexClient: async () => ({ query }),
        isAuthenticated: (req, res, next) => next(),
        asyncHandler: fn => fn,
        isDebug: false,
    });
    const app = express().use(router);
    const read = async () => (await request(app).get('/api/sources/plex/ratings-with-counts')).body;

    expect(await read()).toMatchObject({ data: [{ rating: 'PG', count: 1 }], partial: true });
    broken = false;
    const whole = await read();
    expect(whole.data.map(one => one.rating)).toEqual(['PG', 'TV-14']);
    expect(whole).not.toHaveProperty('partial');
    expect((await read()).cached).toBe(true);
});

test('the same for Jellyfin, also for its genres', async () => {
    const { JellyfinHttpClient } = require('../../utils/jellyfin-http-client');
    const client = new JellyfinHttpClient({
        hostname: 'jf.lan',
        port: 8096,
        apiKey: 'made-up-key',
    });
    let broken = true;
    client.warnThrottled = () => {};
    client.http.get = async (_path, { params }) => {
        if (broken && params.ParentId === '2') throw new Error('500');
        const title = params.ParentId === '2' ? ['TV-14', 'Drama'] : ['PG', 'Comedy'];
        const Items = [{ OfficialRating: title[0], Genres: [title[1]] }];
        return { data: { Items, TotalRecordCount: 1 } };
    };
    const libraries = new Map([
        ['Films', { id: '1', type: 'movies' }],
        ['Series', { id: '2', type: 'tvshows' }],
    ]);
    const router = createPublicApiRouter({
        config: { mediaServers: [{ type: 'jellyfin', enabled: true, name: 'Attic' }] },
        logger: { info() {}, warn() {}, error() {}, debug() {} },
        ratingCache: { invalidateCache: jest.fn(async () => {}) },
        ratingsUtil: require('../../utils/ratings'),
        getJellyfinClient: async () => client,
        getJellyfinLibraries: async () => libraries,
        isAuthenticated: (req, res, next) => next(),
        asyncHandler: fn => fn,
        isDebug: false,
    });
    const app = express().use(router);
    const read = async () =>
        (await request(app).get('/api/sources/jellyfin/ratings-with-counts')).body;

    expect(await read()).toMatchObject({ data: [{ rating: 'PG', count: 1 }], partial: true });
    expect((await client.getGenresWithCounts(['1', '2'])).partial).toBe(true);
    broken = false;
    expect((await read()).data).toHaveLength(2);
    expect((await client.getGenresWithCounts(['1', '2'])).partial).toBe(false);
});
