/**
 * A source that fails keeps the items of the previous refresh; a source that is empty,
 * disabled or configured differently does not.
 */
jest.mock('../../lib/plex-helpers.js');
jest.mock('../../lib/jellyfin-helpers.js');

const plexHelpers = require('../../lib/plex-helpers.js');
const jellyfinHelpers = require('../../lib/jellyfin-helpers.js');
const errorHandler = require('../../utils/source-error-handler');
const { getPlaylistMedia, resetPreviousItems } = require('../../lib/media-aggregator');

const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };

describe('media aggregator: failing sources', () => {
    let plexLibraries;
    let plexDown;
    let config;

    const run = async (overrides = {}) => {
        const { media, errors } = await getPlaylistMedia({
            config: { ...config, ...overrides },
            processPlexItem: async item => ({ key: `plex-${item.ratingKey}`, title: item.title }),
            shuffleArray: arr => arr,
            localDirectorySource: null,
            logger,
            isDebug: false,
        });
        return { keys: media.map(m => m.key).sort(), errors };
    };

    beforeEach(() => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        errorHandler.DEFAULT_RETRY_CONFIG.maxRetries = 0;
        resetPreviousItems();

        plexDown = false;
        plexLibraries = {
            Movies: [
                { ratingKey: '1', title: 'One' },
                { ratingKey: '2', title: 'Two' },
            ],
            Kids: [{ ratingKey: '3', title: 'Three' }],
        };
        plexHelpers.getPlexLibraries.mockImplementation(async () => {
            if (plexDown) throw new Error('connect ECONNREFUSED');
            return new Map(Object.keys(plexLibraries).map(name => [name, { key: name }]));
        });
        plexHelpers.getPlexClient.mockResolvedValue({
            query: async path => {
                const match = path.match(/^\/library\/sections\/(\w+)\/all/);
                if (!match) return { MediaContainer: {} };
                const items = plexLibraries[match[1]];
                if (items instanceof Error) throw items;
                return { MediaContainer: { Metadata: items } };
            },
        });
        config = {
            mediaServers: [
                {
                    type: 'plex',
                    name: 'Home',
                    enabled: true,
                    hostname: 'plex.test',
                    movieLibraryNames: ['Movies', 'Kids'],
                },
            ],
        };
    });

    afterEach(() => {
        errorHandler.DEFAULT_RETRY_CONFIG.maxRetries = 3;
        jest.restoreAllMocks();
    });

    test('a server that is down keeps its items, also over several refreshes', async () => {
        expect(await run()).toEqual({ keys: ['plex-1', 'plex-2', 'plex-3'], errors: [] });

        plexDown = true;
        for (let i = 0; i < 2; i++) {
            const result = await run();
            expect(result.keys).toEqual(['plex-1', 'plex-2', 'plex-3']);
            expect(result.errors).toEqual([
                expect.objectContaining({ source: 'Home', type: 'plex', operation: 'fetchMedia' }),
            ]);
        }

        plexDown = false;
        plexLibraries.Movies = [{ ratingKey: '9', title: 'Nine' }];
        expect(await run()).toEqual({ keys: ['plex-3', 'plex-9'], errors: [] });
    });

    test('one failing library keeps its items next to the fresh ones of the others', async () => {
        await run();
        plexLibraries.Kids = new Error('socket hang up');
        plexLibraries.Movies = [
            { ratingKey: '1', title: 'One' },
            { ratingKey: '4', title: 'Four' },
        ];

        const result = await run();

        expect(result.keys).toEqual(expect.arrayContaining(['plex-1', 'plex-3', 'plex-4']));
        expect(new Set(result.keys).size).toBe(result.keys.length);
        expect(result.errors).toHaveLength(1);
    });

    test('a source that succeeds without items becomes empty', async () => {
        await run();
        plexLibraries.Movies = [];
        plexLibraries.Kids = [];

        expect(await run()).toEqual({ keys: [], errors: [] });

        // ... and stays empty when it fails afterwards
        plexDown = true;
        expect((await run()).keys).toEqual([]);
    });

    test('a disabled or removed source loses its items, even if it fails when it returns', async () => {
        await run();
        const [server] = config.mediaServers;

        expect((await run({ mediaServers: [{ ...server, enabled: false }] })).keys).toEqual([]);
        plexDown = true;
        expect((await run()).keys).toEqual([]);

        plexDown = false;
        await run();
        expect((await run({ mediaServers: [] })).keys).toEqual([]);
    });

    test('items fetched with other settings do not come back', async () => {
        await run();
        plexDown = true;
        const [server] = config.mediaServers;

        const result = await run({
            mediaServers: [{ ...server, movieLibraryNames: ['Kids'] }],
        });

        expect(result.keys).toEqual([]);
        expect(result.errors).toHaveLength(1);
    });

    test('a Jellyfin page that fails keeps the pages that arrived plus the previous items', async () => {
        let failPage = false;
        const item = n => ({ Id: `j${n}`, Name: `Item ${n}`, Type: 'Movie' });
        jellyfinHelpers.getJellyfinLibraries.mockResolvedValue(new Map([['Films', { id: 'f' }]]));
        jellyfinHelpers.processJellyfinItem.mockImplementation(async i => ({ key: i.Id }));
        jellyfinHelpers.getJellyfinClient.mockResolvedValue({
            getItems: async ({ startIndex }) => {
                if (startIndex === 1000 && failPage) throw new Error('timeout');
                return { TotalRecordCount: 2001, Items: [item(startIndex)] };
            },
        });
        const mediaServers = [
            { type: 'jellyfin', name: 'JF', enabled: true, movieLibraryNames: ['Films'] },
        ];

        expect((await run({ mediaServers })).keys).toEqual(['j0', 'j1000', 'j2000']);
        failPage = true;
        const result = await run({ mediaServers });

        expect(result.keys).toEqual(['j0', 'j1000', 'j2000']);
        expect(result.errors).toEqual([
            expect.objectContaining({ source: 'JF', message: expect.stringContaining('timeout') }),
        ]);
    });
});
