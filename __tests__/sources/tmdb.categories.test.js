const TMDBSource = require('../../sources/tmdb');

function setup(options, more) {
    const asked = [];
    const addresses = [];
    const source = new TMDBSource({ apiKey: 'k', name: 'T', ...options }, items => items, false);
    source.request = async url => {
        const { pathname, searchParams } = new URL(url);
        asked.push(pathname);
        addresses.push(new URL(url));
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
                      poster_path: `/${id}.jpg`,
                      ...more,
                  })),
              };
        return { ok: true, status: 200, data, json: async () => data };
    };
    return { source, asked, addresses };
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

describe('a title', () => {
    test('says whether it is a film or a series, as the other sources do', async () => {
        const film = await setup({ category: 'popular' }).source.fetchMedia('movie', 20);
        const series = await setup({ category: 'tv_popular' }).source.fetchMedia('tv', 20);
        expect(film.map(item => item.type)).toEqual(['movie', 'movie']);
        expect(series.map(item => [item.type, item.mediaType])).toEqual([
            ['show', 'tv'],
            ['show', 'tv'],
        ]);
    });

    test('has its story as overview, and only the first sentence as tagline', async () => {
        const overview = 'A lamp goes out. Nobody in the village dares to look why.';
        const { source } = setup({ category: 'popular' }, { overview });
        const [item] = await source.fetchMedia('movie', 20);
        expect(item).toMatchObject({ overview, tagline: 'A lamp goes out.' });
        const named = 'Dr. J. Halloway and Mrs. Varga say "Go!" Nobody does.';
        const [other] = await setup({ category: 'popular' }, { overview: named }).source.fetchMedia(
            'movie',
            20
        );
        expect(other.tagline).toBe('Dr. J. Halloway and Mrs. Varga say "Go!"');
        const [silent] = await setup({ category: 'popular' }).source.fetchMedia('movie', 20);
        expect(silent).toMatchObject({ overview: '', tagline: '' });
    });

    test('without a poster is left out before the wanted number is taken', async () => {
        const { source } = setup({ category: 'popular' });
        const { request } = source;
        source.request = async url => {
            const answer = await request(url);
            if (answer.data.results) answer.data.results[0].poster_path = null;
            return answer;
        };
        const items = await source.fetchMedia('movie', 1);
        expect(items.map(item => item.title)).toEqual(['Title 2']);
    });
});

test.each([
    ['latest', 'movie', 'primary_release_date'],
    ['tv_latest', 'tv', 'first_air_date'],
])('the newest titles (%s) are a list, and not the last record', async (category, type, date) => {
    const { source, addresses } = setup({ category });
    expect(await source.fetchMedia(type, 40)).toHaveLength(4);
    const [first, second] = addresses.filter(one => !one.pathname.includes('genre'));
    expect(first.pathname).toBe(`/3/discover/${type}`);
    expect(first.searchParams.get('sort_by')).toBe(`${date}.desc`);
    // Nothing that has yet to come out
    expect(first.searchParams.get(`${date}.lte`)).toBe(new Date().toISOString().slice(0, 10));
    expect(second.searchParams.get('page')).toBe('2');
});
