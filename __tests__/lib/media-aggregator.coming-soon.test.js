/** What is on its way from Radarr, Sonarr and Lidarr between the titles of the library */
const http = require('http');

jest.mock('../../lib/plex-helpers.js', () => ({
    ...jest.requireActual('../../lib/plex-helpers.js'),
    getPlexClient: jest.fn(),
    getPlexLibraries: jest.fn(),
}));

const { getPlexClient, getPlexLibraries, processPlexItem } = require('../../lib/plex-helpers.js');
const errorHandler = require('../../utils/source-error-handler');
const { getPlaylistMedia, resetPreviousItems } = require('../../lib/media-aggregator');
const { chooseComing, isInLibrary, rememberTitles } = require('../../lib/coming-soon');

const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
const inDays = days => new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
const images = [{ coverType: 'poster', remoteUrl: 'https://artworks.thetvdb.com/banners/a.jpg' }];
const comingFilm = (id, title, days, extra) => ({
    id,
    tmdbId: id,
    title,
    year: 2027,
    monitored: true,
    hasFile: false,
    inCinemas: inDays(days),
    images,
    ...extra,
});
const comingEpisode = (id, title, days, episodeNumber = 1) => ({
    seriesId: id,
    seasonNumber: 1,
    episodeNumber,
    airDateUtc: inDays(days),
    monitored: true,
    hasFile: false,
    series: { id, tvdbId: id, title, year: 2027, images },
});

let library;
let plexFails;
let servers;
let config;

async function arr(entries) {
    const state = { entries, status: 200, asked: 0 };
    const server = http.createServer((req, res) => {
        state.asked++;
        res.writeHead(state.status);
        res.end(JSON.stringify(state.entries));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    state.url = `http://127.0.0.1:${server.address().port}`;
    servers.push(server);
    return state;
}

const run = async (options = {}) => {
    const { media, errors } = await getPlaylistMedia({
        config,
        processPlexItem,
        shuffleArray: items => items,
        localDirectorySource: null,
        logger,
        isDebug: false,
        ...options,
    });
    const coming = media.filter(item => item.comingSoon);
    return { media, errors, coming: coming.map(item => item.title) };
};

beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    errorHandler.DEFAULT_RETRY_CONFIG.maxRetries = 0;
    resetPreviousItems();
    servers = [];
    plexFails = false;
    library = [{ title: 'Old Film', year: 2001 }];
    config = {
        mediaServers: [
            { type: 'plex', name: 'P', enabled: true, hostname: 'p', movieLibraryNames: ['Films'] },
        ],
        comingSoon: { enabled: true, daysAhead: 60, maxItems: 20, sources: [] },
    };
    getPlexLibraries.mockImplementation(
        async () => new Map([['Films', { key: '1', type: 'movie' }]])
    );
    getPlexClient.mockImplementation(async () => ({
        query: async path => {
            if (plexFails) throw new Error('away');
            const films = library.map((film, i) => ({
                ratingKey: `${i}`,
                key: `/library/metadata/${i}`,
                type: 'movie',
                thumb: '/t',
                ...film,
            }));
            if (/\/all\?/.test(path)) return { MediaContainer: { Metadata: films } };
            return { MediaContainer: { Metadata: [films[path.match(/metadata\/(\d+)/)[1]]] } };
        },
    }));
});

afterEach(async () => {
    for (const server of servers) await new Promise(resolve => server.close(resolve));
    jest.restoreAllMocks();
});

const use = (type, { url }, extra) =>
    config.comingSoon.sources.push({ type, enabled: true, url, apiKey: 'arr-secret', ...extra });

test('nothing changes and nothing is asked while it is off', async () => {
    const radarr = await arr([comingFilm(1, 'New Film', 5)]);
    use('radarr', radarr);
    config.comingSoon.enabled = false;
    expect((await run()).coming).toEqual([]);
    delete config.comingSoon;
    expect((await run()).media.map(item => item.title)).toEqual(['Old Film']);
    expect(radarr.asked).toBe(0);
});

test('films and series that are on their way come between the titles of the library', async () => {
    use('radarr', await arr([comingFilm(1, 'New Film', 5)]));
    use('sonarr', await arr([comingEpisode(2, 'New Series', 3)]));
    const { media, errors, coming } = await run();
    expect(errors).toEqual([]);
    expect(coming).toEqual(['New Series', 'New Film']);
    expect(media.map(item => item.title)).toContain('Old Film');
    expect(JSON.stringify(media)).not.toContain('arr-secret');
});

test('an album with the name of a film in the library is still on its way', async () => {
    const album = {
        id: 1,
        foreignAlbumId: 'one',
        title: 'Old Film',
        monitored: true,
        releaseDate: inDays(5),
        artist: { artistName: 'The Made Up Trio' },
        images: [{ coverType: 'cover', url: '/MediaCover/Albums/1/cover.jpg' }],
    };
    library[0].year = new Date(inDays(5)).getFullYear();
    use('lidarr', await arr([album]));
    const { errors, coming } = await run();
    expect(errors).toEqual([]);
    expect(coming).toEqual(['Old Film']);
});

test('a title in the library is not coming, also when a filter or the limit leaves it out', async () => {
    library.push({ title: 'The Léft Out (2027)', year: 2026, contentRating: 'X' });
    config.mediaServers[0].ratingFilter = 'PG';
    library[0].contentRating = 'PG';
    use('radarr', await arr([comingFilm(1, 'The Left Out', 5), comingFilm(2, 'New Film', 6)]));
    const { media, coming } = await run();
    expect(media.filter(item => !item.comingSoon).map(item => item.title)).toEqual(['Old Film']);
    expect(coming).toEqual(['New Film']);

    // Also while the server is away
    plexFails = true;
    expect((await run()).coming).toEqual(['New Film']);
});

test('a source that fails is reported, keeps its titles, and is the only one read again', async () => {
    const radarr = await arr([comingFilm(1, 'New Film', 5)]);
    const sonarr = await arr([comingEpisode(2, 'New Series', 3)]);
    use('radarr', radarr, { name: 'Films to come' });
    use('sonarr', sonarr);
    await run();

    radarr.status = 503;
    const { media, errors, coming } = await run();
    expect(errors).toEqual([expect.objectContaining({ source: 'Films to come', type: 'radarr' })]);
    expect(JSON.stringify(errors)).not.toContain('arr-secret');
    expect(coming).toEqual(['New Series', 'New Film']);
    expect(media.map(item => item.title)).toContain('Old Film');

    radarr.status = 200;
    radarr.entries = [comingFilm(3, 'Newer Film', 2)];
    const before = sonarr.asked;
    const again = await run({ onlyFailed: true });
    expect(again.coming).toEqual(['Newer Film', 'New Series']);
    expect(again.errors).toEqual([]);
    expect(sonarr.asked).toBe(before);
});

test('at most the chosen number of titles: films and new seasons before running series', () => {
    const now = new Date(2027, 0, 10, 12);
    const item = (key, releaseDate, extra) => ({
        key,
        title: key,
        type: 'movie',
        year: 2027,
        releaseDate,
        releaseKind: 'cinema',
        ...extra,
    });
    const items = [
        item('running', '2027-01-11T20:00:00.000Z', { releaseKind: 'episode', releaseEpisode: 4 }),
        item('late film', '2027-02-01'),
        item('late film', '2027-02-01'), // In two Radarrs
        item('today', '2027-01-10'),
        item('yesterday', '2027-01-09'),
        item('aired', new Date(2027, 0, 10, 11).toISOString(), { releaseKind: 'episode' }),
        item('season', '2027-01-20T20:00:00.000Z', { releaseKind: 'episode', releaseEpisode: 1 }),
    ];
    const choose = maxItems =>
        chooseComing(items, { known: new Set(), maxItems, now }).map(one => one.key);
    expect(choose(20)).toEqual(['today', 'season', 'late film', 'running']);
    expect(choose(2)).toEqual(['today', 'season']);
});

test('knows a title by its numbers or by its name with about the same year', () => {
    const known = new Set();
    rememberTitles(
        known,
        [{ Name: 'Ander & Co', ProductionYear: 2026, ProviderIds: { Tmdb: '77' } }],
        'movie'
    );
    rememberTitles(known, [{ type: 'show', title: 'Same Name', year: 2020 }]);
    const inLibrary = item => isInLibrary({ type: 'movie', year: 2027, ...item }, known);
    expect(inLibrary({ title: 'Another Name', guids: [{ source: 'tmdb', id: '77' }] })).toBe(true);
    expect(inLibrary({ title: 'Ander and Co.' })).toBe(true);
    expect(inLibrary({ title: 'Ander & Co', year: 2029 })).toBe(false);
    // A film and a series can have the same name and the same number
    expect(inLibrary({ title: 'Same Name', year: 2020 })).toBe(false);
    expect(inLibrary({ type: 'show', title: 'Zzz', guids: [{ source: 'tmdb', id: '77' }] })).toBe(
        false
    );
});

test('a new season of a series in the library is news, another episode is not', () => {
    const now = new Date(2027, 0, 10, 12);
    const episode = (key, releaseSeason, releaseEpisode) => ({
        key,
        type: 'show',
        title: 'Same Name',
        year: 2020,
        releaseDate: '2027-01-20T20:00:00.000Z',
        releaseKind: 'episode',
        releaseSeason,
        releaseEpisode,
    });
    const known = new Set();
    rememberTitles(known, [{ type: 'show', title: 'Same Name', year: 2020 }]);
    const items = [episode('season', 3, 1), episode('episode', 3, 2), episode('first', 1, 1)];
    expect(chooseComing(items, { known, maxItems: 20, now }).map(one => one.key)).toEqual([
        'season',
    ]);
});
