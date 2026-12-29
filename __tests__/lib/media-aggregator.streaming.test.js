/**
 * Streaming providers and TMDB, with only the network replaced
 */
jest.mock('../../utils/logger', () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
}));

const { getPlaylistMedia, resetPreviousItems } = require('../../lib/media-aggregator');
const TMDBSource = require('../../sources/tmdb');

const originalFetch = global.fetch;
let requested;

function answer(url) {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/genre/movie/list') || pathname.endsWith('/genre/tv/list')) {
        return { genres: [{ id: 18, name: 'Drama' }] };
    }
    if (pathname.endsWith('/watch/providers')) return { results: {} };
    const show = pathname.includes('/tv');
    return {
        total_pages: 1,
        results: [
            {
                id: 5,
                genre_ids: [18],
                vote_average: 8,
                poster_path: '/five.jpg',
                ...(show
                    ? { name: 'Show five', first_air_date: '2024-01-01' }
                    : { title: 'Movie five', release_date: '2024-01-01' }),
            },
        ],
    };
}

beforeEach(() => {
    resetPreviousItems();
    requested = [];
    // The source waits between requests to respect the limits of TMDB
    TMDBSource.prototype.rateLimitDelay = async () => {};
    global.fetch = jest.fn(async url => {
        requested.push(String(url));
        return { ok: true, status: 200, json: async () => answer(url) };
    });
});

afterAll(() => {
    global.fetch = originalFetch;
});

const load = config =>
    getPlaylistMedia({
        config: { mediaServers: [], localDirectory: null, ...config },
        processPlexItem: item => item,
        shuffleArray: items => items,
        localDirectorySource: null,
        logger: require('../../utils/logger'),
        isDebug: false,
    });

test('streaming providers as saved by the admin panel use the TMDB key', async () => {
    const { media } = await load({
        tmdbSource: { enabled: false, apiKey: 'the-key' },
        streamingSources: [
            { enabled: true, category: 'streaming_netflix', watchRegion: 'NL', minRating: 0 },
            { enabled: true, category: 'streaming_hbo', watchRegion: 'NL', minRating: 0 },
            { enabled: false, category: 'streaming_hulu', watchRegion: 'NL', minRating: 0 },
        ],
    });

    // Available at both providers, but shown once; the movie and the show share a number
    expect(media.map(item => item.key).sort()).toEqual(['tmdb_movie_5', 'tmdb_tv_5']);
    const discover = requested.filter(url => url.includes('/discover/'));
    expect(discover).toHaveLength(4);
    for (const url of discover) {
        expect(url).toContain('api_key=the-key');
        expect(url).toContain('watch_region=NL');
    }
});

test('a key that is only in the environment works for the posters and the services', async () => {
    process.env.TMDB_API_KEY = 'key-of-env';
    try {
        const { media } = await load({
            tmdbSource: { enabled: true, category: 'popular', apiKey: 'your-api-key-here' },
            streamingSources: [{ enabled: true, category: 'streaming_netflix' }],
        });
        expect(media.map(item => item.source).sort()).toEqual([
            'TMDB',
            'TMDB streaming_netflix',
            'TMDB streaming_netflix',
        ]);
        expect(requested.every(url => url.includes('api_key=key-of-env'))).toBe(true);
        expect(JSON.stringify(media)).not.toContain('key-of-env');
    } finally {
        delete process.env.TMDB_API_KEY;
    }
});

test('without a TMDB key streaming providers are skipped', async () => {
    const { media } = await load({
        tmdbSource: { enabled: false },
        streamingSources: [{ enabled: true, category: 'streaming_netflix' }],
    });
    expect(media).toEqual([]);
    expect(global.fetch).not.toHaveBeenCalled();
});

test('new releases use sort orders that TMDB knows and leave out the future', () => {
    const source = new TMDBSource({ category: 'streaming_new_releases' }, items => items, false);
    const today = new Date().toISOString().slice(0, 10);
    expect(source.getEndpoint('movie', 1)).toContain('sort_by=primary_release_date.desc');
    expect(source.getEndpoint('movie', 1)).toContain(`primary_release_date.lte=${today}`);
    expect(source.getEndpoint('tv', 1)).toContain('sort_by=first_air_date.desc');
    expect(source.getEndpoint('tv', 1)).toContain(`first_air_date.lte=${today}`);
});

test('the genre filter also works for the newest titles', async () => {
    const source = new TMDBSource(
        { category: 'latest', apiKey: 'k', genreFilter: 'Drama' },
        items => items,
        false
    );
    const items = await source.fetchMedia('movie', 5);
    expect(items).toHaveLength(1);
    expect(items[0].genres).toEqual(['Drama']);
});
