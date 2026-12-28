/**
 * How the Plex source reads a library: in pages, each title once, a few at a time, and without
 * losing titles when Plex cannot give their details.
 */
const PlexSource = require('../../sources/plex');
const { processPlexItem } = require('../../lib/plex-helpers');
const { DEFAULT_RETRY_CONFIG } = require('../../utils/source-error-handler');

const film = (id, extra = {}) => ({
    ratingKey: String(id),
    key: `/library/metadata/${id}`,
    type: 'movie',
    title: `Film ${id}`,
    year: 2000,
    thumb: `/thumb/${id}`,
    ...extra,
});

let nextServer = 0;

/** A Plex with one library of films; `details` answers for a single title */
function setup({ films, server = {}, details, rtMinScore = 0, libraries, genres = [] }) {
    const asked = [];
    const load = { now: 0, max: 0 };
    const plex = {
        query: async path => {
            asked.push(path);
            const url = new URL(path, 'http://plex');
            if (/\/genre$/.test(url.pathname)) return { MediaContainer: { Directory: genres } };
            if (/\/all$/.test(url.pathname)) {
                const start = Number(url.searchParams.get('X-Plex-Container-Start')) || 0;
                const size = Number(url.searchParams.get('X-Plex-Container-Size') || films.length);
                return {
                    MediaContainer: {
                        totalSize: films.length,
                        Metadata: films.slice(start, start + size),
                    },
                };
            }
            load.max = Math.max(load.max, ++load.now);
            await new Promise(resolve => setImmediate(resolve));
            load.now--;
            const id = path.match(/\/library\/metadata\/(\d+)/)[1];
            const found = films.find(f => f.ratingKey === id);
            return details ? details(id, found) : { MediaContainer: { Metadata: [found] } };
        },
    };
    const source = new PlexSource(
        { name: `Plex ${++nextServer}`, type: 'plex', ...server },
        async () => plex,
        processPlexItem,
        async () => libraries || new Map([['Films', { key: '1', type: 'movie' }]]),
        items => items,
        rtMinScore,
        false
    );
    return { source, asked, load };
}
const titles = items => items.map(item => item.title);
const many = (count, extra) =>
    Array.from({ length: count }, (_, i) => film(i + 1, extra ? extra(i + 1) : {}));

beforeAll(() => {
    DEFAULT_RETRY_CONFIG.baseDelay = 1;
    jest.spyOn(console, 'error').mockImplementation(() => {});
});

describe('reading a library', () => {
    test('asks for pages and gets every title', async () => {
        const { source, asked } = setup({ films: many(1201) });
        expect(await source.fetchFilteredItems(['Films'], 'movie')).toHaveLength(1201);
        const lists = asked.filter(path => /\/all\?/.test(path));
        expect(lists).toHaveLength(3);
        lists.forEach(path => expect(path).toMatch(/X-Plex-Container-Size=500/));
    });

    test('asks for each title once and for a few at a time', async () => {
        const { source, asked, load } = setup({ films: many(60) });
        expect(await source.fetchMedia(['Films'], 'movie', 50)).toHaveLength(50);
        expect(asked.filter(path => /metadata/.test(path))).toHaveLength(50);
        expect(load.max).toBeGreaterThan(1);
        expect(load.max).toBeLessThanOrEqual(8);
    });

    test('an unreadable listing is a failure, not an empty library', async () => {
        const { source } = setup({ films: [] });
        source.plex = { query: async () => '<html>' };
        expect(await source.fetchMedia(['Films'], 'movie', 5)).toEqual([]);
        expect(source.fetchErrors).toEqual([
            expect.objectContaining({ type: 'movie', message: expect.stringMatching(/Films/) }),
        ]);
    });
});

describe('titles without details', () => {
    const failures = {
        'a server error': async () => {
            throw Object.assign(new Error('500'), { response: { status: 500 } });
        },
        'a refusal': async () => {
            throw Object.assign(new Error('401'), { response: { status: 401 } });
        },
        'an unreadable answer': async () => 'not json {',
    };

    test.each(Object.entries(failures))('%s: shows what the list tells', async (_name, details) => {
        const { source, asked } = setup({ films: many(40), details });
        const items = await source.fetchMedia(['Films'], 'movie', 40);
        expect(titles(items)).toEqual(titles(many(40)));
        expect(items[0].posterUrl).toContain('/image?server=');
        expect(source.fetchErrors).toEqual([
            expect.objectContaining({
                type: 'movie',
                message: expect.stringContaining('40 of the titles'),
            }),
        ]);
        expect(source.itemsWithoutDetails.size).toBe(40);
        // Does not go on asking a server that never answers
        expect(asked.filter(path => /metadata/.test(path)).length).toBeLessThan(40);
    });

    test('a title that was removed in the meantime is left out', async () => {
        const { source } = setup({
            films: many(3),
            details: async (id, found) => {
                if (id === '2') {
                    throw Object.assign(new Error('404'), { response: { status: 404 } });
                }
                return { MediaContainer: { Metadata: [found] } };
            },
        });
        expect(titles(await source.fetchMedia(['Films'], 'movie', 3))).toEqual([
            'Film 1',
            'Film 3',
        ]);
        expect(source.fetchErrors).toEqual([]);
    });
});

describe('minimum Rotten Tomatoes score', () => {
    const scored = value => ({ rating: value, ratingImage: 'rottentomatoes://image.rating.ripe' });
    const withRating = value => ({
        Rating: [{ image: 'rottentomatoes://image.rating.ripe', value, type: 'critic' }],
    });

    test('is applied to the listing before titles are picked', async () => {
        // The first twenty score too low
        const films = many(40, id => scored(id <= 20 ? 3 : 9));
        const { source, asked } = setup({ films, rtMinScore: 60 });
        const items = await source.fetchMedia(['Films'], 'movie', 10);
        expect(items).toHaveLength(10);
        expect(items[0].rottenTomatoes.score).toBe(90);
        expect(source.available.movie).toBe(20);
        expect(asked.filter(path => /metadata/.test(path))).toHaveLength(10);
    });

    test('takes other titles when only the details tell the score', async () => {
        const films = many(40);
        const { source } = setup({
            films,
            rtMinScore: 60,
            details: async (id, found) => ({
                MediaContainer: {
                    Metadata: [{ ...found, ...withRating(Number(id) <= 15 ? 3 : 9) }],
                },
            }),
        });
        const items = await source.fetchMedia(['Films'], 'movie', 10);
        expect(items).toHaveLength(10);
        expect(items.every(item => item.rottenTomatoes.score === 90)).toBe(true);
    });
});

test('reports a chosen library that does not exist and shows the others', async () => {
    const { source } = setup({ films: many(2) });
    expect(await source.fetchMedia(['Films', 'Old films'], 'movie', 5)).toHaveLength(2);
    expect(source.missingLibraries).toEqual([{ type: 'movie', name: 'Old films' }]);
    expect(source.fetchErrors).toEqual([]);
});

test('a genre filter that Plex cannot complete counts as a failure', async () => {
    const { source } = setup({ films: many(1), server: { genreFilter: 'Drama' } });
    const { query } = await source.getPlexClient();
    source.plex = {
        query: path => (/genre/.test(path) ? Promise.reject(new Error('busy')) : query(path)),
    };
    await source.fetchMedia(['Films'], 'movie', 5);
    expect(source.fetchErrors).toHaveLength(1);
});

test('a genre filter matches whole names', () => {
    const { source } = setup({ films: [], server: { genreFilter: 'music,War' } });
    const tagged = (title, ...tags) => ({ title, Genre: tags.map(tag => ({ tag })) });
    const kept = source.applyContentFiltering([
        tagged('a', 'Musical'),
        tagged('b', 'Music'),
        tagged('c', 'War & Politics'),
        tagged('d', 'Drama', 'WAR'),
        tagged('e'),
    ]);
    expect(titles(kept)).toEqual(['b', 'd']);
});

test('titles without an age rating pass a filter, unless the server says otherwise', () => {
    const items = [
        { title: 'a', contentRating: 'PG' },
        { title: 'b' },
        { title: 'c', contentRating: 'R' },
    ];
    const keep = server => titles(setup({ films: [], server }).source.applyContentFiltering(items));
    expect(keep({ ratingFilter: ['PG'] })).toEqual(['a', 'b']);
    expect(keep({ ratingFilter: ['PG'], includeUnrated: true })).toEqual(['a', 'b']);
    expect(keep({ ratingFilter: ['PG'], includeUnrated: false })).toEqual(['a']);
    expect(keep({ includeUnrated: false })).toEqual(['a', 'b', 'c']);
});

test('gives the aspect ratio and names Atmos only when the stream does', async () => {
    const audio = (codec, extra) => ({ streamType: 2, codec, channels: 8, ...extra });
    const Media = [
        {
            aspectRatio: 2.39,
            Part: [
                {
                    Stream: [
                        audio('truehd', { displayTitle: 'English (TRUEHD 7.1)' }),
                        audio('truehd', { extendedDisplayTitle: 'TrueHD Atmos 7.1 (English)' }),
                        audio('eac3', { profile: 'ddp_atmos' }),
                    ],
                },
            ],
        },
    ];
    const { source } = setup({ films: [film(1, { Media })] });
    const [item] = await source.fetchMedia(['Films'], 'movie', 1);
    expect(item.aspectRatio).toBe('2.39');
    expect(item.audioTracks.map(track => track.atmos)).toEqual([false, true, true]);
});

test('a series is read itself, not its seasons', async () => {
    const plex = {
        query: jest.fn(async path => ({
            MediaContainer: {
                Metadata: [
                    /children/.test(path)
                        ? { type: 'season', title: 'Season 1', thumb: '/s' }
                        : { type: 'show', ratingKey: '7', title: 'The series', thumb: '/t' },
                ],
            },
        })),
    };
    const summary = { key: '/library/metadata/7/children', librarySectionTitle: 'Series' };
    const item = await processPlexItem(summary, { type: 'plex', name: 'P' }, plex);
    expect(item).toMatchObject({ title: 'The series', type: 'show', library: 'Series' });
    expect(plex.query).toHaveBeenCalledTimes(1);
});
