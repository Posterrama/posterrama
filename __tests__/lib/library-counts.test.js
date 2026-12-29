/** Numbers next to the genres, age ratings and qualities in the admin */
const express = require('express');
const request = require('supertest');
const createQualityRatingsRouter = require('../../routes/quality-ratings');
const {
    getPlexGenres,
    getPlexGenresWithCounts,
    getPlexQualitiesWithCounts,
} = require('../../lib/plex-helpers');
const PlexHttpClient = require('../../utils/plex-http-client');
const { JellyfinHttpClient } = require('../../utils/jellyfin-http-client');
const { getRatingsWithCounts, getJellyfinQualitiesWithCounts } = require('../../utils/ratings');

const sections = {
    1: { title: 'Films', type: 'movie' },
    2: { title: 'Series', type: 'show' },
    3: { title: 'Kids', type: 'movie' },
    4: { title: 'Records', type: 'artist' },
};
const media = (...resolutions) => resolutions.map(videoResolution => ({ videoResolution }));
const titles = {
    1: [
        { ratingKey: 1, contentRating: 'PG', Media: media('1080', '1080', '4k') },
        { ratingKey: 2, contentRating: 'R', Media: media('1080') },
        ...Array.from({ length: 700 }, (_, i) => ({
            ratingKey: 100 + i,
            contentRating: 'G',
            // Of the last one Plex does not know the size; the filter shows it as SD
            Media: media(i < 699 ? 'sd' : undefined),
        })),
    ],
    2: [{ ratingKey: 3, contentRating: 'PG' }],
    3: [{ ratingKey: 4, contentRating: 'PG', Media: media('720') }],
    4: [{ ratingKey: 5, contentRating: 'PG' }],
};
const genres = { 1: 'Drama', 2: 'Drama', 3: 'Animation' };
const plex = {
    query: async path => {
        if (path === '/library/sections') {
            return {
                MediaContainer: {
                    Directory: Object.entries(sections).map(([key, s]) => ({ key, ...s })),
                },
            };
        }
        const url = new URL(path, 'http://plex');
        const section = url.pathname.split('/')[3];
        if (/genre$/.test(url.pathname)) {
            return { MediaContainer: { Directory: [{ key: '9', title: genres[section] }] } };
        }
        const start = Number(url.searchParams.get('X-Plex-Container-Start')) || 0;
        const size = Number(url.searchParams.get('X-Plex-Container-Size') ?? 1e9);
        const all = titles[section];
        return {
            MediaContainer: { totalSize: all.length, Metadata: all.slice(start, start + size) },
        };
    },
};
const server = extra => ({ type: 'plex', name: 'P', enabled: true, _directClient: plex, ...extra });
const chosen = { movieLibraryNames: ['Films'], showLibraryNames: ['Series'] };

describe('Plex', () => {
    test('genres of the chosen libraries, or of all when none are chosen', async () => {
        expect(await getPlexGenres(server(chosen))).toEqual(['Drama']);
        expect(await getPlexGenres(server())).toEqual(['Animation', 'Drama']);
        const count = async extra => (await getPlexGenresWithCounts(server(extra))).genres;
        expect(await count(chosen)).toEqual([{ genre: 'Drama', count: 703 }]);
        expect(await count()).toEqual([
            { genre: 'Animation', count: 1 },
            { genre: 'Drama', count: 703 },
        ]);
    });

    test('qualities: a title with several files counts once per quality', async () => {
        const count = async extra => (await getPlexQualitiesWithCounts(server(extra))).qualities;
        expect(await count(chosen)).toEqual([
            { quality: 'SD', count: 700 },
            { quality: '1080p', count: 2 },
            { quality: '4K', count: 1 },
        ]);
        expect(await count()).toContainEqual({ quality: '720p', count: 1 });
    });

    test('say so when a library cannot be read', async () => {
        const broken = {
            query: async path => {
                if (/sections\/1\//.test(path)) throw new Error('500');
                return plex.query(path);
            },
        };
        const { genres, partial } = await getPlexGenresWithCounts(
            server({ ...chosen, _directClient: broken })
        );
        expect(genres).toEqual([{ genre: 'Drama', count: 1 }]);
        expect(partial).toBe(true);
        expect(
            await getPlexQualitiesWithCounts(server({ ...chosen, _directClient: broken }))
        ).toEqual({ qualities: [], partial: true });
        expect((await getPlexGenresWithCounts(server(chosen))).partial).toBe(false);
    });

    test('age ratings that cannot be read are not an empty list', async () => {
        const count = query => new PlexHttpClient({ query }, server(chosen)).getRatingsWithCounts();
        await expect(count(() => Promise.reject(new Error('gone')))).rejects.toThrow('gone');
        await expect(
            count(path => (/all/.test(path) ? Promise.reject(new Error('500')) : plex.query(path)))
        ).rejects.toThrow('500');
    });

    test('age ratings, without music', async () => {
        const count = extra => new PlexHttpClient(plex, server(extra)).getRatingsWithCounts();
        expect(await count(chosen)).toEqual([
            { rating: 'G', count: 700 },
            { rating: 'PG', count: 2 },
            { rating: 'R', count: 1 },
        ]);
        expect(await count()).toContainEqual({ rating: 'PG', count: 3 });
    });
});

describe('Jellyfin', () => {
    const libraries = new Map([
        ['Films', { id: 'a', name: 'Films', type: 'movies' }],
        ['Kids', { id: 'b', name: 'Kids', type: 'movies' }],
        ['Mixed', { id: 'c', name: 'Mixed', type: 'mixed' }],
    ]);
    const sizes = { a: 4500, b: 1, c: 0 };
    function client() {
        const jellyfin = new JellyfinHttpClient({ hostname: 'h', port: 1, apiKey: 'k' });
        const get = jest.fn(async (_url, { params }) => {
            const size = sizes[params.ParentId];
            const Items = Array.from({ length: size }, (_, i) => ({
                Genres: i === size - 1 ? ['Drama', 'Rare', 'Rare'] : ['Drama'],
                OfficialRating: 'PG',
            })).slice(params.StartIndex, params.StartIndex + params.Limit);
            return { data: { Items, TotalRecordCount: size } };
        });
        jellyfin.http = { get };
        return { jellyfin, get };
    }

    test('what cannot be read is not an empty list', async () => {
        const { jellyfin } = client();
        jellyfin.warnThrottled = () => {};
        jellyfin.http = { get: () => Promise.reject(new Error('gone')) };
        await expect(jellyfin.getGenresWithCounts(['a', 'c'])).rejects.toThrow('gone');
        await expect(jellyfin.getRatingsWithCounts(['a'])).rejects.toThrow('gone');
    });

    test('genres come from every title, not from the first fifty', async () => {
        const { jellyfin, get } = client();
        expect(await jellyfin.getGenresWithCounts(['a', 'c'])).toEqual({
            genres: [
                { genre: 'Drama', count: 4500 },
                { genre: 'Rare', count: 1 },
            ],
            partial: false,
        });
        expect(get).toHaveBeenCalledTimes(4);
        expect(await jellyfin.getGenres(['b'])).toEqual(['Drama', 'Rare']);
    });

    test('age ratings of the chosen libraries, or of all when none are chosen', async () => {
        const count = extra =>
            getRatingsWithCounts({
                sourceType: 'jellyfin',
                config: { mediaServers: [{ type: 'jellyfin', enabled: true, ...extra }] },
                getJellyfinClient: async () => client().jellyfin,
                getJellyfinLibraries: async () => libraries,
                logger: { warn() {}, error() {} },
            });
        expect(await count({ movieLibraryNames: ['Kids'] })).toEqual([{ rating: 'PG', count: 1 }]);
        expect(await count({})).toEqual([{ rating: 'PG', count: 4501 }]);
    });

    test('qualities come from every film', async () => {
        const jellyfin = new JellyfinHttpClient({ hostname: 'h', port: 1, apiKey: 'k' });
        const films = Array.from({ length: 1201 }, (_, i) => ({
            MediaStreams: [{ Type: 'Video', Width: i ? 1920 : 3840, Height: i ? 1080 : 2160 }],
        }));
        jellyfin.getItems = async ({ startIndex, limit }) => ({
            Items: films.slice(startIndex, startIndex + limit),
            TotalRecordCount: films.length,
        });
        expect(await jellyfin.getQualitiesWithCounts(['a'])).toEqual({
            qualities: [
                { quality: '1080p', count: 1200 },
                { quality: '4K', count: 1 },
            ],
            partial: false,
        });
    });

    test('qualities of a server that does not tell everything', async () => {
        const jellyfin = new JellyfinHttpClient({ hostname: 'h', port: 1, apiKey: 'k' });
        jellyfin.warnThrottled = () => {};
        jellyfin.getItems = async ({ parentId }) => {
            if (parentId === 'down') throw new Error('down');
            const MediaStreams = [{ Type: 'Video', Width: 1920, Height: 1080 }];
            return { Items: [{ MediaStreams }], TotalRecordCount: 1 };
        };
        expect(await jellyfin.getQualitiesWithCounts(['a', 'down'])).toEqual({
            qualities: [{ quality: '1080p', count: 1 }],
            partial: true,
        });
        await expect(jellyfin.getQualitiesWithCounts(['down'])).rejects.toThrow('down');
    });

    test.each(['plex', 'jellyfin'])('the counts of %s say so when a server failed', async type => {
        const count = async () => {
            throw new Error('down');
        };
        const app = express();
        app.use(
            createQualityRatingsRouter({
                logger: { warn() {} },
                isDebug: false,
                readConfig: async () => ({ mediaServers: [{ type, name: 'One', enabled: true }] }),
                asyncHandler: handler => handler,
                isAuthenticated: (req, res, next) => next(),
                getPlexQualitiesWithCounts: count,
                getJellyfinQualitiesWithCounts: count,
            })
        );
        const { body } = await request(app).get(`/api/admin/${type}-qualities-with-counts`);
        expect(body).toEqual({ qualities: [], partial: true });
    });

    test('qualities of the chosen libraries', async () => {
        const asked = async serverConfig => {
            const getQualitiesWithCounts = jest.fn(async () => ({ qualities: [], partial: false }));
            await getJellyfinQualitiesWithCounts({
                serverConfig,
                getJellyfinClient: async () => ({ getQualitiesWithCounts }),
                getJellyfinLibraries: async () => libraries,
                logger: { warn() {}, error() {} },
            });
            return getQualitiesWithCounts.mock.calls[0]?.[0];
        };
        expect(await asked({ movieLibraryNames: ['Kids'] })).toEqual(['b']);
        expect(await asked({ movieLibraryNames: ['Mixed'] })).toEqual(['c']);
        expect(await asked({})).toEqual(['a', 'b']);
    });
});
