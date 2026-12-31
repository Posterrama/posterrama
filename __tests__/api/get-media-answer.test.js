/** What /get-media, its by-key variant, the lookup and the artist cards answer */
const express = require('express');
const request = require('supertest');
const createMediaRouter = require('../../routes/media');
const PlexSource = require('../../sources/plex');
const { processPlexItem } = require('../../lib/plex-helpers');
const { validateGetMediaQuery, validateMediaKeyParam } = require('../../middleware/validate');
const { compressionMiddleware } = require('../../middleware');

const pass = (req, res, next) => next();
class HttpError extends Error {
    constructor(status, message) {
        super(message || status);
        this.status = message ? status : 404;
    }
}
function createApp({ items = [], plex, query = pass, jellyfin, isChosen }) {
    const app = express();
    app.use(compressionMiddleware());
    app.use(
        createMediaRouter({
            config: {
                mediaServers: [
                    { name: 'Home', type: 'plex', enabled: true, movieLibraryNames: ['Films'] },
                ],
            },
            logger: { info() {}, warn() {}, error() {}, debug() {} },
            isDebug: false,
            asyncHandler: fn => (req, res, next) => fn(req, res, next).catch(next),
            ApiError: HttpError,
            NotFoundError: HttpError,
            isAuthenticated: pass,
            validateGetMediaQuery: query,
            validateMediaKeyParam,
            validateImageQuery: pass,
            apiCacheMiddleware: { media: pass },
            isChosen,
            cacheDiskManager: {},
            shuffleArray: list => list,
            getPlexClient: async () => plex,
            processPlexItem,
            getPlexLibraries: async () => new Map([['Records', { key: '3', type: 'artist' }]]),
            getPlaylistCache: () => ({ cache: items }),
            isPlaylistRefreshing: () => false,
            readConfig: async () => ({ mediaServers: [jellyfin].filter(Boolean) }),
        })
    );
    app.use((error, req, res, _next) => res.status(error.status || 500).json({}));
    return app;
}

const film = {
    key: 'plex-Home-1',
    title: 'Paper Lantern',
    type: 'movie',
    runtimeMs: 6e6,
    aspectRatio: '2.39',
    rottenTomatoes: { score: 91 },
    audioTracks: [{ codec: 'truehd', atmos: true, channels: 8 }],
    cast: Array.from({ length: 60 }, (_, i) => ({
        name: `Actor ${i}`,
        role: 'Someone',
        id: i,
        thumbUrl: `/image?server=Home&path=/${i}`,
    })),
    subtitles: Array.from({ length: 40 }, (_, i) => ({ index: i, language: 'Dutch' })),
    writersDetailed: [{ name: 'Bo Nobody' }],
    filePaths: ['/secret/path'],
};

describe('/get-media', () => {
    test('gives what the pages use, and everything on request', async () => {
        const app = createApp({ items: [film], query: validateGetMediaQuery });
        const [item] = (await request(app).get('/get-media')).body;
        for (const field of ['runtimeMs', 'aspectRatio', 'rottenTomatoes', 'audioTracks']) {
            expect(item[field]).toEqual(film[field]);
        }
        expect(item).not.toHaveProperty('subtitles');
        expect(item).not.toHaveProperty('writersDetailed');
        expect(item.cast).toHaveLength(20);
        expect(item.cast[0]).toEqual({
            name: 'Actor 0',
            role: 'Someone',
            thumbUrl: '/image?server=Home&path=/0',
        });

        const { filePaths, ...everything } = film;
        expect(filePaths).toHaveLength(1);
        for (const full of ['1', 'true']) {
            const { body } = await request(app).get('/get-media').query({ full });
            expect(body).toEqual([everything]);
        }
        // The playlist itself stays whole
        expect(film.cast).toHaveLength(60);
    });

    test('is compressed', async () => {
        const { headers } = await request(createApp({ items: [film] }))
            .get('/get-media')
            .set('Accept-Encoding', 'gzip');
        expect(headers['content-encoding']).toBe('gzip');
    });

    test.each(['1', 'true'])('musicMode=%s asks for music', async value => {
        const music = jest.spyOn(PlexSource.prototype, 'fetchMusic');
        music.mockResolvedValue([{ title: 'An album' }]);
        const app = createApp({ items: [film], query: validateGetMediaQuery });
        const { body } = await request(app).get('/get-media').query({ musicMode: value });
        expect(body).toEqual([{ title: 'An album' }]);
        // Screens share it: every album of a library is a lot of work for Plex
        for (const count of [3, 20, 50])
            await request(app).get('/get-media').query({ musicMode: value, count });
        expect(music).toHaveBeenCalledTimes(1);
        music.mockRestore();
    });

    test.each(['1', 'true'])('filmCards=%s asks for more films', async value => {
        const films = jest.spyOn(PlexSource.prototype, 'fetchMedia');
        films.mockResolvedValue([{ title: 'Another film' }]);
        const app = createApp({ items: [film], query: validateGetMediaQuery });
        const { body } = await request(app).get('/get-media').query({ filmCards: value });
        expect(body).toEqual([{ title: 'Another film' }]);
        films.mockRestore();
    });

    test('a film card gets only what it shows, and for an actor only who is in more films', async () => {
        const person = name => ({ name, thumbUrl: `/${name}.jpg`, id: 7, role: 'Somebody' });
        const films = jest.spyOn(PlexSource.prototype, 'fetchMedia').mockResolvedValue([
            {
                title: 'One',
                directorsDetailed: [person('Maker')],
                cast: [person('Often'), person('Once'), null],
                audioTracks: [{}],
                overview: 'Long',
            },
            { title: 'Two', cast: ['Often'], collections: ['Set'] },
        ]);
        const app = createApp({ items: [film], query: validateGetMediaQuery });
        const ask = async query =>
            (
                await request(app)
                    .get('/get-media')
                    .query({ filmCards: '1', ...query })
            ).body;
        const face = name => ({ name, thumbUrl: `/${name}.jpg` });
        expect(await ask({ cards: 'director' })).toEqual([
            { title: 'One', directorsDetailed: [face('Maker')] },
            { title: 'Two' },
        ]);
        expect(await ask({ cards: 'actor' })).toEqual([
            { title: 'One', cast: [face('Often')] },
            { title: 'Two', cast: ['Often'] },
        ]);
        expect((await ask({ cards: 'actor', alone: '1' }))[0].cast).toHaveLength(2);
        expect((await ask({}))[1]).toEqual({ title: 'Two', cast: ['Often'], collections: ['Set'] });
        films.mockRestore();
    });

    describe('film cards', () => {
        const ask = (app, count = 1000) =>
            request(app)
                .get('/get-media')
                .query({ filmCards: '1', count })
                .then(({ body }) => body.map(({ title }) => title));
        let films;
        beforeEach(() => {
            films = jest.spyOn(PlexSource.prototype, 'fetchMedia');
        });
        afterEach(() => films.mockRestore());
        const answer = (titles, errors = []) =>
            films.mockImplementationOnce(async function () {
                this.fetchErrors = errors;
                await new Promise(resolve => setTimeout(resolve, 20));
                return titles.map(title => ({ title }));
            });

        test('screens that ask at the same time share one answer', async () => {
            answer(['One']);
            const app = createApp({ items: [film] });
            const answers = await Promise.all([ask(app), ask(app), ask(app)]);
            expect(answers).toEqual([['One'], ['One'], ['One']]);
            expect(await ask(app)).toEqual(['One']);
            expect(films).toHaveBeenCalledTimes(1);
        });

        test('another number is not another question to Plex', async () => {
            answer(['One', 'Two', 'Three']);
            const app = createApp({ items: [film] });
            expect(await ask(app, 1)).toEqual(['One']);
            expect(await ask(app, 2)).toEqual(['One', 'Two']);
            expect(await ask(app)).toEqual(['One', 'Two', 'Three']);
            expect(films).toHaveBeenCalledTimes(1);
        });

        test('half an answer is not kept', async () => {
            answer(['One'], [{ type: 'movie', message: 'Kids: down' }]);
            answer(['One', 'Two'], [{ type: 'movie', message: 'One title', minor: true }]);
            const app = createApp({ items: [film] });
            expect(await ask(app)).toEqual(['One']);
            expect(await ask(app)).toEqual(['One', 'Two']);
            expect(await ask(app)).toEqual(['One', 'Two']);
            expect(films).toHaveBeenCalledTimes(2);
        });

        test('Plex that is down is asked again', async () => {
            answer([], [{ type: 'movie', message: 'down' }]);
            answer(['One']);
            const app = createApp({ items: [film] });
            expect(await ask(app)).toEqual([film.title]);
            expect(await ask(app)).toEqual(['One']);
        });
    });
});

test.each(["Tom & Ada's", 'media.home', 'Films (4K) [new]', 'Zolder één'])(
    'finds an item of the server %s by its key',
    async name => {
        const key = `plex-${name}-1`;
        const app = createApp({ items: [{ ...film, key }] });
        const url = `/get-media-by-key/${encodeURIComponent(key)}`;
        expect((await request(app).get(url)).body.title).toBe(film.title);
        expect((await request(app).get('/get-media-by-key/a%00b')).status).toBe(400);
    }
);

test('a key cannot reach another address of the media server', async () => {
    const plex = { query: jest.fn(async () => ({})) };
    const url = `/get-media-by-key/${encodeURIComponent('plex-Home-1/../../accounts')}`;
    expect((await request(createApp({ plex })).get(url)).status).toBe(404);
    expect(plex.query).not.toHaveBeenCalled();
});

test('looking up a Jellyfin item asks for its details', async () => {
    const get = jest.fn(async () => ({
        data: { Items: [{ Id: 'a1', Name: 'Moth', Type: 'Movie', Overview: 'Wings' }] },
    }));
    const jellyfin = {
        type: 'jellyfin',
        name: 'JF',
        enabled: true,
        _directClient: { http: { get } },
    };
    const lookUp = key =>
        request(createApp({ jellyfin, isChosen: one => one === 'jellyfin_JF_a1' }))
            .get('/api/media/lookup')
            .query({ key });
    // Left out of the playlist, and not chosen for a screen: only the admin may know about it
    expect((await lookUp('jellyfin_JF_a2')).body).toEqual({ result: null });
    expect(get).not.toHaveBeenCalled();
    const { body } = await lookUp('jellyfin_JF_a1');
    expect(body.result).toMatchObject({ title: 'Moth', overview: 'Wings' });
    expect(get.mock.calls[0][1].params.Fields).toMatch(/Overview.*People|People.*Overview/);
});

describe('/get-music-artists', () => {
    const artists = 120;
    const albums = Array.from({ length: artists * 2 }, (_, i) => ({
        ratingKey: String(1000 + i),
        key: `/library/metadata/${1000 + i}/children`,
        type: 'album',
        title: `Album ${i}`,
        year: 1990 + (i % 30),
        thumb: `/album/${i}`,
        parentRatingKey: String(100 + (i % artists)),
        parentTitle: `Band ${i % artists}`,
    }));
    const createPlex = () => {
        const asked = [];
        return {
            asked,
            query: async path => {
                asked.push(path);
                if (path === '/library/sections') {
                    return {
                        MediaContainer: { Directory: [{ key: '3', type: 'artist', title: 'R' }] },
                    };
                }
                if (/type=8/.test(path)) {
                    const Metadata = Array.from({ length: artists }, (_, i) => ({
                        ratingKey: String(100 + i),
                        key: `/library/metadata/${100 + i}/children`,
                        title: `Band ${i}`,
                    }));
                    return { MediaContainer: { Metadata } };
                }
                if (/albums/.test(path)) {
                    return { MediaContainer: { totalSize: albums.length, Metadata: albums } };
                }
                const ids = path.match(/metadata\/([\d,]+)/)[1].split(',');
                if (/children/.test(path)) {
                    const own = /type=9/.test(path)
                        ? albums.filter(album => album.parentRatingKey === ids[0])
                        : [{ type: 'track', title: 'A track', thumb: '/x', key: '/track' }];
                    return { MediaContainer: { Metadata: own } };
                }
                const Metadata = ids.map(id => ({
                    ratingKey: id,
                    title: `Band ${id - 100}`,
                    art: `/art/${id}`,
                    Genre: [{ tag: 'Folk' }],
                    Style: [{ tag: 'Quiet' }],
                }));
                return { MediaContainer: { Metadata } };
            },
        };
    };

    test('gives albums, not tracks, in a few requests', async () => {
        const plex = createPlex();
        const app = createApp({ plex });
        const [first, second] = await Promise.all([
            request(app).get('/get-music-artists?count=100'),
            request(app).get('/get-music-artists?count=100'),
        ]);
        expect(first.body).toHaveLength(200);
        expect(new Set(first.body.map(album => album.artist)).size).toBe(100);
        expect(first.body[0]).toMatchObject({
            title: 'Album 0',
            year: 1990,
            artist: 'Band 0',
            posterUrl: '/image?server=Home&path=%2Falbum%2F0',
            artistPhoto: '/image?server=Home&path=%2Fart%2F100',
            artistGenres: ['Folk'],
            artistStyles: ['Quiet'],
        });
        expect(new Set(first.body.map(album => album.key)).size).toBe(200);
        expect(second.body).toEqual(first.body);
        expect(plex.asked.length).toBeLessThan(6);
    });

    test('an empty answer is not kept', async () => {
        const plex = createPlex();
        const { query } = plex;
        plex.query = async () => ({ MediaContainer: {} });
        const app = createApp({ plex });
        expect((await request(app).get('/get-music-artists')).body).toEqual([]);
        plex.query = query;
        expect((await request(app).get('/get-music-artists')).body.length).toBe(100);
    });
});
