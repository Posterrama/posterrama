const PlexSource = require('../../sources/plex');

const source = server =>
    new PlexSource(
        { name: 'P', type: 'plex', ...server },
        async () => ({}),
        async item => item,
        async () => new Map(),
        list => list,
        0,
        false
    );

const now = Math.floor(Date.now() / 1000);
const old = now - 400 * 86400;

describe('album selection', () => {
    const albums = [
        { title: 'C', parentTitle: 'Zed', addedAt: old + 1, viewCount: 1 },
        { title: 'B', parentTitle: 'Abe', addedAt: now, viewCount: 0 },
        { title: 'A', parentTitle: 'Abe', addedAt: old + 2, viewCount: 9 },
    ];
    const select = (filters, count) =>
        source()
            .selectAlbums(albums, filters, count)
            .map(a => a.title);

    test('follows the sort mode', () => {
        expect(select({ sortMode: 'recent' }, 2)).toEqual(['B', 'A']);
        expect(select({ sortMode: 'popular' }, 2)).toEqual(['A', 'C']);
        expect(select({ sortMode: 'alphabetical' }, 0)).toEqual(['A', 'B', 'C']);
        expect(select({ sortMode: 'random' }, 2)).toHaveLength(2);
        expect(select({}, 2)).toHaveLength(2);
    });

    test('gives each group its share of the requested number', () => {
        const group = (name, extra) =>
            Array.from({ length: 20 }, () => ({ name, addedAt: old, ...extra }));
        const all = [
            ...group('other'),
            ...group('recent', { addedAt: now }),
            ...group('popular', { userRating: 9 }),
        ];
        const count = (weights, name) =>
            source()
                .applySortWeights(all, weights, 10)
                .filter(a => a.name === name).length;
        expect(count({ recent: 100, popular: 0, random: 0 }, 'recent')).toBe(10);
        expect(count({ recent: 0, popular: 100, random: 0 }, 'popular')).toBe(10);
        expect(count({ recent: 50, popular: 50, random: 0 }, 'recent')).toBe(5);
        expect(
            source().applySortWeights(all, { recent: 0, popular: 0, random: 0 }, 10)
        ).toHaveLength(10);
    });

    test('the minimum rating uses the rating given by the user', () => {
        const rated = [{ title: 'x', userRating: 8 }, { title: 'y', rating: 8 }, { title: 'z' }];
        const result = source().applyMusicFiltering(rated, { minRating: 7 });
        expect(result.map(a => a.title)).toEqual(['x', 'y']);
    });
});

test('a quality filter leaves shows alone, which have no media info of their own', () => {
    const result = source({ qualityFilter: '4K' }).applyContentFiltering([
        { type: 'show', title: 'Show', Media: [] },
        { type: 'movie', title: 'HD', Media: [{ videoResolution: '1080' }] },
        { type: 'movie', title: 'UHD', Media: [{ videoResolution: '4k' }] },
    ]);
    expect(result.map(i => i.title)).toEqual(['Show', 'UHD']);
});
