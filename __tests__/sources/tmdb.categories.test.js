const TMDBSource = require('../../sources/tmdb');

function setup(options) {
    const asked = [];
    const source = new TMDBSource({ apiKey: 'k', name: 'T', ...options }, items => items, false);
    source.request = async url => {
        const { pathname, searchParams } = new URL(url);
        asked.push(pathname);
        const data = /genre/.test(pathname)
            ? {
                  genres: [
                      { id: 1, name: 'War' },
                      { id: 2, name: 'War & Politics' },
                  ],
              }
            : {
                  results: [1, 2].map(id => ({
                      id: Number(searchParams.get('page')) * 10 + id,
                      title: `Title ${id}`,
                      name: `Title ${id}`,
                      genre_ids: [id],
                      vote_average: 7,
                  })),
              };
        return { ok: true, status: 200, data, json: async () => data };
    };
    return { source, asked };
}

test.each([
    ['popular', 'movie'],
    ['top_rated', 'movie'],
    ['now_playing', 'movie'],
    ['upcoming', 'movie'],
    ['latest', 'movie'],
    [undefined, 'movie'],
    ['tv_popular', 'tv'],
    ['tv_top_rated', 'tv'],
    ['tv_on_the_air', 'tv'],
    ['streaming_netflix', 'both'],
    ['trending_all_day', 'both'],
])('the list %s has %s', async (category, expected) => {
    const { source } = setup({ category });
    expect(source.servesType('movie')).toBe(expected !== 'tv');
    expect(source.servesType('tv')).toBe(expected !== 'movie');
});

test('popular films come without series', async () => {
    const { source, asked } = setup({ category: 'popular' });
    expect(await source.fetchMedia('tv', 20)).toEqual([]);
    expect(asked).toEqual([]);
    expect(await source.fetchMedia('movie', 20)).toHaveLength(2);
    expect(asked).toContain('/3/movie/popular');
});

test('the genre filter matches whole names', () => {
    const { source } = setup({ genreFilter: 'war' });
    const genres = new Map([
        [1, 'War'],
        [2, 'War & Politics'],
    ]);
    const items = [{ genre_ids: [2] }, { genre_ids: [1] }, {}];
    expect(source.applyContentFiltering(items, 'tv', genres)).toEqual([{ genre_ids: [1] }]);
});
