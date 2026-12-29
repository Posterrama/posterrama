/** TMDB gives a short and a long key. People copy either one, so both have to work everywhere. */
const fs = require('fs');
const path = require('path');
const TMDBSource = require('../../sources/tmdb');
const { tmdbRequest, findTmdbKey } = require('../../utils/tmdb-request');

const LONG = 'eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJtYWRlLXVwIn0.made_up-signature';
const address = key => `https://api.themoviedb.org/3/movie/7/videos?api_key=${key}&page=2`;

test('the short key stays in the address', () => {
    expect(tmdbRequest(address('0123abc'))).toEqual([address('0123abc')]);
    const options = { method: 'GET' };
    expect(tmdbRequest(address('0123abc'), options)).toEqual([address('0123abc'), options]);
});

test('the long key goes into a header, and not into the address', () => {
    const [url, options] = tmdbRequest(address(LONG), { headers: { Accept: 'x' } });
    expect(url).toBe('https://api.themoviedb.org/3/movie/7/videos?page=2');
    expect(options.headers).toEqual({ Accept: 'x', Authorization: `Bearer ${LONG}` });
});

describe('the TMDB source', () => {
    const realFetch = global.fetch;
    afterEach(() => (global.fetch = realFetch));
    /** Answers like TMDB: each key only in its own place */
    const films = async apiKey => {
        global.fetch = async (url, options) => {
            const right =
                new URL(url).searchParams.get('api_key') === '0123abc' ||
                options?.headers?.Authorization === `Bearer ${LONG}`;
            if (!right) return Response.json({}, { status: 401 });
            if (url.includes('/genre/')) return Response.json({ genres: [] });
            return Response.json({
                results: [{ id: 1, title: 'Paper Comet', poster_path: '/a.jpg', genre_ids: [] }],
            });
        };
        const source = new TMDBSource({ apiKey, name: 'T', category: 'popular' }, x => x, false);
        const titles = (await source.fetchMedia('movie', 1)).map(item => item.title);
        return { titles, problems: source.fetchErrors.map(error => error.message) };
    };

    test.each([
        ['short', '0123abc'],
        ['long', LONG],
    ])('gives films with the %s key', async (_, key) => {
        expect(await films(key)).toEqual({ titles: ['Paper Comet'], problems: [] });
    });

    test('says which key it needs when TMDB refuses this one', async () => {
        const { titles, problems } = await films('omdb1234');
        expect(titles).toEqual([]);
        expect(problems[0]).toContain('API Read Access Token');
        expect(problems[0]).toContain('IMDb');
    });
});

test('the text of the example settings is no key', () => {
    process.env.TMDB_API_KEY = '0123abc';
    try {
        const settings = apiKey => ({ tmdbSource: { apiKey } });
        expect(findTmdbKey(settings('your-api-key-here'))).toBe('0123abc');
        expect(findTmdbKey(settings('of-my-own'))).toBe('of-my-own');
        delete process.env.TMDB_API_KEY;
        expect(findTmdbKey(settings('your-api-key-here'))).toBeNull();
    } finally {
        delete process.env.TMDB_API_KEY;
    }
});

test('nothing asks TMDB without it', () => {
    const root = path.join(__dirname, '../..');
    const files = ['routes/admin-tmdb.js', 'routes/media.js', 'lib/local-directory-init.js'];
    for (const file of [...files, 'utils/healthCheck.js', 'sources/tmdb.js']) {
        const code = fs.readFileSync(path.join(root, file), 'utf8');
        const requests = code.match(/api\.themoviedb\.org\/3\//g) || [];
        const through = code.match(/\.\.\.tmdbRequest\(/g) || [];
        expect([file, through.length >= Math.max(1, requests.length)]).toEqual([file, true]);
    }
});
