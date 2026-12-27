const { completeGenres, countGenres } = require('../../utils/plex-genres');
const PlexSource = require('../../sources/plex');

/** A listing shows two genres at most, like Plex does; `genre=` finds all of them. */
const library = {
    1: ['Short', 'Comedy', 'Drama'],
    2: ['Drama'],
    3: ['Horror'],
};
const genres = ['Short', 'Comedy', 'Drama', 'Horror', 'Unused'];
const plex = {
    query: jest.fn(),
};

beforeEach(() => {
    plex.query.mockImplementation(async path => {
        const url = new URL(path, 'http://plex');
        if (url.pathname.endsWith('/genre')) {
            return {
                MediaContainer: { Directory: genres.map((title, i) => ({ key: `${i}`, title })) },
            };
        }
        const wanted = url.searchParams.get('genre');
        const items = Object.entries(library)
            .filter(([, list]) => wanted === null || list.includes(genres[Number(wanted)]))
            .map(([ratingKey, list]) => ({
                ratingKey,
                title: ratingKey,
                type: 'movie',
                Genre: list.slice(0, 2).map(tag => ({ tag })),
            }));
        return { MediaContainer: { totalSize: items.length, Metadata: items } };
    });
});

test('counts every genre of an item', async () => {
    expect(Object.fromEntries(await countGenres(plex, 1))).toEqual({
        Short: 1,
        Comedy: 1,
        Drama: 2,
        Horror: 1,
    });
});

test('a genre filter finds items whose genre is missing from the listing', async () => {
    const source = new PlexSource(
        { name: 'P', type: 'plex', genreFilter: 'drama' },
        async () => plex,
        async item => item,
        async () => new Map([['Movies', { key: '1', type: 'movie' }]]),
        list => list,
        0,
        false
    );
    const result = await source.fetchMedia(['Movies'], 'movie', 10);
    expect(result.map(i => i.title)).toEqual(['1', '2']);
});

test('keeps the listing when the server does not answer', async () => {
    plex.query.mockRejectedValue(new Error('down'));
    const items = [{ ratingKey: '1', Genre: [] }];
    expect(await completeGenres(plex, 1, items, () => true)).toBe(items);
});
