/**
 * What the playlist does when a media server answers half: titles without details, libraries that
 * are suddenly empty or gone, reading only what failed; and how many titles it takes.
 */
jest.mock('../../lib/plex-helpers.js', () => ({
    ...jest.requireActual('../../lib/plex-helpers.js'),
    getPlexClient: jest.fn(),
    getPlexLibraries: jest.fn(),
}));

const { getPlexClient, getPlexLibraries, processPlexItem } = require('../../lib/plex-helpers.js');
const errorHandler = require('../../utils/source-error-handler');
const {
    getPlaylistMedia,
    resetPreviousItems,
    libraryLimits,
} = require('../../lib/media-aggregator');

const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
const film = (id, extra) => ({
    ratingKey: `${id}`,
    key: `/library/metadata/${id}`,
    type: 'movie',
    title: `Film ${id}`,
    summary: 'From the list',
    librarySectionTitle: 'Films',
    thumb: '/t',
    ...extra,
});

let servers;
let config;

const run = async (options = {}) => {
    const result = await getPlaylistMedia({
        config,
        processPlexItem,
        shuffleArray: items => items,
        localDirectorySource: null,
        logger,
        isDebug: false,
        ...options,
    });
    return { ...result, titles: result.media.map(item => item.title).sort() };
};

function addServer(name, films) {
    const state = { films, detailsFail: false, scanning: false, listed: 0, libraries: ['Films'] };
    servers[name] = state;
    config.mediaServers.push({
        type: 'plex',
        name,
        enabled: true,
        hostname: `${name}.test`,
        movieLibraryNames: ['Films'],
    });
    return state;
}

beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.clearAllMocks();
    errorHandler.DEFAULT_RETRY_CONFIG.maxRetries = 0;
    resetPreviousItems();
    servers = {};
    config = { mediaServers: [] };
    getPlexLibraries.mockImplementation(async server => {
        const { libraries, scanning } = servers[server.name];
        return new Map(
            libraries.map(name => [name, { key: '1', type: 'movie', refreshing: scanning }])
        );
    });
    getPlexClient.mockImplementation(async server => ({
        query: async path => {
            const state = servers[server.name];
            if (/\/all\?/.test(path)) {
                state.listed++;
                if (state.films instanceof Error) throw state.films;
                return { MediaContainer: { Metadata: state.films } };
            }
            if (state.detailsFail === true) throw new Error('timeout');
            const id = path.match(/metadata\/(\d+)/)[1];
            if (state.detailsFail === id) throw new Error('this one is broken');
            const found = state.films.find(item => item.ratingKey === id);
            return { MediaContainer: { Metadata: [{ ...found, tagline: 'From the details' }] } };
        },
    }));
});

afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    errorHandler.DEFAULT_RETRY_CONFIG.maxRetries = 3;
});

describe('titles without details', () => {
    test('come from the list and are reported', async () => {
        addServer('Home', [film(1), film(2)]).detailsFail = true;
        const { titles, errors } = await run();
        expect(titles).toEqual(['Film 1', 'Film 2']);
        expect(errors).toEqual([expect.objectContaining({ source: 'Home' })]);
    });

    test('keep their previous version', async () => {
        const home = addServer('Home', [film(1)]);
        await run();
        home.detailsFail = true;
        home.films = [film(1), film(2)];
        const { media } = await run();
        expect(media.map(item => [item.title, item.tagline || null])).toEqual([
            ['Film 1', 'From the details'],
            ['Film 2', null],
        ]);
    });

    test('do not bring back titles that were removed from the server', async () => {
        const home = addServer('Home', [film(1), film(2)]);
        await run();
        home.detailsFail = true;
        home.films = [film(1)];
        expect((await run()).titles).toEqual(['Film 1']);
    });
});

test('one broken title among many is a minor failure, half of them is not', async () => {
    const many = count => Array.from({ length: count }, (_, i) => film(i + 1));
    const home = addServer('Home', many(20));
    home.detailsFail = '3';
    expect((await run()).errors).toEqual([expect.objectContaining({ minor: true })]);
    home.films = many(4);
    expect((await run()).errors).toEqual([expect.objectContaining({ minor: false })]);
});

describe('a library that is suddenly empty', () => {
    test('keeps its titles for ten minutes and is then really empty', async () => {
        const home = addServer('Home', [film(1)]);
        await run();
        home.films = [];
        const now = Date.now();
        jest.spyOn(Date, 'now').mockReturnValue(now);
        expect(await run()).toMatchObject({
            titles: ['Film 1'],
            errors: [{ message: 'Films: suddenly empty' }],
        });
        Date.now.mockReturnValue(now + 9 * 60 * 1000);
        expect((await run()).titles).toEqual(['Film 1']);
        Date.now.mockReturnValue(now + 11 * 60 * 1000);
        expect(await run()).toMatchObject({ titles: [], errors: [] });
    });

    test('keeps its titles as long as the server is scanning it', async () => {
        const home = addServer('Home', [film(1)]);
        await run();
        Object.assign(home, { films: [], scanning: true });
        const now = Date.now();
        jest.spyOn(Date, 'now').mockReturnValue(now);
        await run();
        Date.now.mockReturnValue(now + 60 * 60 * 1000);
        expect((await run()).titles).toEqual(['Film 1']);
    });

    test('a library that never had titles is just empty', async () => {
        addServer('Home', []);
        expect(await run()).toMatchObject({ titles: [], errors: [] });
    });
});

test('a chosen library that is gone is reported once per refresh, the others are shown', async () => {
    const home = addServer('Home', [film(1)]);
    config.mediaServers[0].movieLibraryNames = ['Films', 'Old films'];
    const warn = jest.spyOn(require('../../utils/logger'), 'warn').mockImplementation(() => {});
    const { titles, errors, missingLibraries } = await run();
    expect(warn.mock.calls.filter(([message]) => /Old films/.test(message))).toHaveLength(1);
    expect(titles).toEqual(['Film 1']);
    expect(errors).toEqual([]);
    expect(missingLibraries).toEqual([{ server: 'Home', type: 'plex', name: 'Old films' }]);
    expect(home.listed).toBe(1);
});

test('reads only the failed sources again when asked to', async () => {
    const good = addServer('Good', [film(1)]);
    const bad = addServer('Bad', new Error('connect ECONNREFUSED'));
    expect((await run()).titles).toEqual(['Film 1']);

    bad.films = [film(2)];
    good.films = [film(3)];
    expect(await run({ onlyFailed: true })).toMatchObject({
        titles: ['Film 1', 'Film 2'],
        errors: [],
    });
    expect(good.listed).toBe(1);

    // Everything is read as usual again, also what was skipped
    expect((await run()).titles).toEqual(['Film 2', 'Film 3']);

    // The kept answer is not used after a change of the settings
    config.mediaServers[0].ratingFilter = ['PG'];
    const before = good.listed;
    await run({ onlyFailed: true });
    expect(good.listed).toBe(before + 1);
});

describe('libraryLimits', () => {
    test('defaults, own numbers and the range', () => {
        expect(libraryLimits({})).toEqual({ movies: 300, shows: 100 });
        expect(libraryLimits({ libraryLimits: { movies: 25 } })).toEqual({
            movies: 25,
            shows: 100,
        });
        expect(libraryLimits({ libraryLimits: { movies: 1, shows: 99999 } })).toEqual({
            movies: 10,
            shows: 1000,
        });
        expect(libraryLimits({ libraryLimits: { movies: 'x', shows: null } })).toEqual({
            movies: 300,
            shows: 100,
        });
    });

    test('decide how many titles are used, and both numbers are told', async () => {
        addServer(
            'Home',
            Array.from({ length: 40 }, (_, i) => film(i + 1))
        );
        config.libraryLimits = { movies: 12 };
        const { media, counts } = await run();
        expect(media).toHaveLength(12);
        expect(counts).toEqual([
            {
                server: 'Home',
                type: 'plex',
                movies: { available: 40, used: 12 },
                shows: { available: 0, used: 0 },
            },
        ]);
    });
});
