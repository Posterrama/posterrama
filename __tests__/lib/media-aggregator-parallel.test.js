/**
 * Tests for parallel media fetching in media-aggregator.js
 * Verifies that sources are fetched in parallel and performance is improved
 */

const { getPlaylistMedia } = require('../../lib/media-aggregator');

// Mock all source dependencies
jest.mock('../../sources/plex.js');
jest.mock('../../sources/jellyfin.js');
jest.mock('../../sources/romm.js');
jest.mock('../../lib/plex-helpers.js');
jest.mock('../../lib/jellyfin-helpers.js');

const PlexSource = require('../../sources/plex.js');

describe('Media Aggregator - Parallel Fetching (#20)', () => {
    let mockLogger;
    let mockConfig;
    let mockProcessPlexItem;
    let mockShuffleArray;

    beforeEach(() => {
        jest.clearAllMocks();

        mockLogger = {
            debug: jest.fn(),
            info: jest.fn(),
            warn: jest.fn(),
            error: jest.fn(),
        };

        mockProcessPlexItem = jest.fn(item => item);
        mockShuffleArray = jest.fn(arr => arr);

        mockConfig = {
            mediaServers: [],
            rottenTomatoesMinimumScore: 7,
            localDirectory: null,
        };
    });

    describe('Parallel server fetching', () => {
        test('should fetch from multiple Plex servers in parallel', async () => {
            const startTimes = [];
            const endTimes = [];

            // Mock two Plex servers with delays
            PlexSource.mockImplementation(() => ({
                fetchMedia: jest.fn(async (_libraries, type) => {
                    startTimes.push(Date.now());
                    await new Promise(resolve => setTimeout(resolve, 100)); // Simulate 100ms fetch
                    endTimes.push(Date.now());
                    return type === 'movie' ? [{ id: 'movie1', title: 'Test Movie' }] : [];
                }),
                getMetrics: jest.fn(() => ({ lastFetch: new Date().toISOString() })),
            }));

            mockConfig.mediaServers = [
                {
                    type: 'plex',
                    name: 'Plex Server 1',
                    enabled: true,
                    movieLibraryNames: ['Movies'],
                    showLibraryNames: [],
                },
                {
                    type: 'plex',
                    name: 'Plex Server 2',
                    enabled: true,
                    movieLibraryNames: ['Movies'],
                    showLibraryNames: [],
                },
            ];

            const result = await getPlaylistMedia({
                config: mockConfig,
                processPlexItem: mockProcessPlexItem,
                shuffleArray: mockShuffleArray,
                localDirectorySource: null,
                logger: mockLogger,
                isDebug: false,
            });

            // Verify both servers were called
            expect(PlexSource).toHaveBeenCalledTimes(2);

            // Verify parallel execution: the second fetch starts before the first one ends
            expect(startTimes.length).toBeGreaterThanOrEqual(2);
            expect(startTimes[1]).toBeLessThan(Math.min(...endTimes));

            // Verify results were aggregated
            expect(result.media).toBeDefined();
            expect(result.media.length).toBeGreaterThan(0);
            expect(result.errors).toBeDefined();
            expect(Array.isArray(result.errors)).toBe(true);
        });

        test('should continue fetching if one server fails', async () => {
            PlexSource.mockImplementation(server => {
                if (server.name === 'Plex Server 1') {
                    throw new Error('Server 1 failed');
                }
                return {
                    fetchMedia: jest.fn(async () => [{ id: 'movie1', title: 'Test Movie' }]),
                    getMetrics: jest.fn(() => ({ lastFetch: new Date().toISOString() })),
                };
            });

            mockConfig.mediaServers = [
                {
                    type: 'plex',
                    name: 'Plex Server 1',
                    enabled: true,
                    movieLibraryNames: ['Movies'],
                    showLibraryNames: [],
                },
                {
                    type: 'plex',
                    name: 'Plex Server 2',
                    enabled: true,
                    movieLibraryNames: ['Movies'],
                    showLibraryNames: [],
                },
            ];

            const result = await getPlaylistMedia({
                config: mockConfig,
                processPlexItem: mockProcessPlexItem,
                shuffleArray: mockShuffleArray,
                localDirectorySource: null,
                logger: mockLogger,
                isDebug: false,
            });

            // Verify server 2's media was still fetched despite server 1 failure
            expect(result.media).toBeDefined();
            expect(result.media.length).toBeGreaterThan(0);

            // Verify error was tracked
            expect(result.errors).toBeDefined();
            expect(result.errors.length).toBeGreaterThan(0);
            expect(result.errors[0]).toMatchObject({
                source: 'Plex Server 1',
                type: 'plex',
                operation: 'fetchMedia',
            });

            expect(mockLogger.error).toHaveBeenCalledWith(
                expect.stringContaining('completely failed'),
                expect.any(Object)
            );
        });
    });

    test('films and series of one server, and your own files, are read at the same time', async () => {
        const asked = [];
        let answer;
        const all = new Promise(resolve => (answer = resolve));
        // Hangs when one of them waits for another
        const read = async (_libraries, type) => {
            asked.push(type);
            if (asked.length === 5) answer();
            await all;
            return [{ id: type, title: `Made-up ${type}`, type }];
        };
        PlexSource.mockImplementation(() => ({ fetchMedia: read, getMetrics: () => ({}) }));
        const { media, errors } = await getPlaylistMedia({
            config: {
                ...mockConfig,
                mediaServers: [
                    {
                        type: 'plex',
                        name: 'Plex Server',
                        enabled: true,
                        movieLibraryNames: ['Movies'],
                        showLibraryNames: ['Series'],
                    },
                ],
                localDirectory: { enabled: true, rootPath: '/made-up' },
            },
            processPlexItem: mockProcessPlexItem,
            shuffleArray: mockShuffleArray,
            localDirectorySource: { fetchMedia: read, getMetrics: () => ({}) },
            logger: mockLogger,
            isDebug: false,
        });
        expect(asked.sort()).toEqual(['background', 'motion', 'movie', 'poster', 'show']);
        expect(media.length).toBeGreaterThanOrEqual(4);
        expect(errors).toEqual([]);
    });

    describe('Performance improvements', () => {
        test('should be significantly faster than sequential', async () => {
            // Mock 3 servers, each taking 500ms
            PlexSource.mockImplementation(() => ({
                fetchMedia: jest.fn(async () => {
                    await new Promise(resolve => setTimeout(resolve, 500));
                    return [{ id: 'movie1', title: 'Test Movie' }];
                }),
                getMetrics: jest.fn(() => ({ lastFetch: new Date().toISOString() })),
            }));

            mockConfig.mediaServers = [
                {
                    type: 'plex',
                    name: 'Server 1',
                    enabled: true,
                    movieLibraryNames: ['Movies'],
                    showLibraryNames: [],
                },
                {
                    type: 'plex',
                    name: 'Server 2',
                    enabled: true,
                    movieLibraryNames: ['Movies'],
                    showLibraryNames: [],
                },
                {
                    type: 'plex',
                    name: 'Server 3',
                    enabled: true,
                    movieLibraryNames: ['Movies'],
                    showLibraryNames: [],
                },
            ];

            const start = Date.now();
            await getPlaylistMedia({
                config: mockConfig,
                processPlexItem: mockProcessPlexItem,
                shuffleArray: mockShuffleArray,
                localDirectorySource: null,
                logger: mockLogger,
                isDebug: false,
            });
            const duration = Date.now() - start;

            // Sequential would take at least 3 * 500ms = 1500ms
            expect(duration).toBeLessThan(1400);

            // Verify parallel fetch log message
            expect(mockLogger.info).toHaveBeenCalledWith(
                expect.stringContaining('Parallel Fetch'),
                expect.any(Object)
            );
        });
    });

    describe('Error resilience', () => {
        test('should handle complete source failures gracefully', async () => {
            PlexSource.mockImplementation(() => {
                throw new Error('Plex initialization failed');
            });

            mockConfig.mediaServers = [
                {
                    type: 'plex',
                    name: 'Plex Server',
                    enabled: true,
                    movieLibraryNames: ['Movies'],
                    showLibraryNames: [],
                },
            ];

            mockConfig.localDirectory = { enabled: true, rootPath: '/made-up' };

            // Should not throw, should return empty media with errors tracked
            const result = await getPlaylistMedia({
                config: mockConfig,
                processPlexItem: mockProcessPlexItem,
                shuffleArray: mockShuffleArray,
                localDirectorySource: {
                    fetchMedia: jest.fn().mockRejectedValue(new Error('The folder is gone')),
                },
                logger: mockLogger,
                isDebug: false,
            });

            expect(result.media).toEqual([]);
            expect(result.errors).toBeDefined();
            expect(result.errors.map(error => error.type)).toEqual(['plex', 'local']);
            expect(mockLogger.error).toHaveBeenCalled();
        });
    });

    test('other sources do not wait for the media servers, and the order is fixed', async () => {
        let releaseServer;
        let started;
        const ownFilesStarted = new Promise(resolve => (started = resolve));
        PlexSource.mockImplementation(() => ({
            fetchMedia: jest.fn(async () => {
                await new Promise(resolve => (releaseServer = resolve));
                return [{ id: 'plex' }];
            }),
            fetchErrors: [{ type: 'movie', message: 'partly failed' }],
            getMetrics: jest.fn(() => ({})),
        }));

        const pending = getPlaylistMedia({
            config: {
                ...mockConfig,
                mediaServers: [
                    { type: 'plex', name: 'Slow', enabled: true, movieLibraryNames: ['Movies'] },
                ],
                localDirectory: { enabled: true, rootPath: '/made-up' },
            },
            processPlexItem: mockProcessPlexItem,
            shuffleArray: mockShuffleArray,
            localDirectorySource: {
                fetchMedia: jest.fn(async (_libraries, type) => {
                    started();
                    return type === 'poster' ? [{ id: 'own', title: 'Own Poster', type }] : [];
                }),
                getMetrics: jest.fn(() => ({})),
            },
            logger: mockLogger,
            isDebug: false,
        });

        await ownFilesStarted; // would hang if your own files waited for the server
        await new Promise(resolve => setImmediate(resolve));
        releaseServer();
        const { media, errors } = await pending;

        expect(media).toHaveLength(2);
        expect([media[0].id, media[1].title]).toEqual(['plex', 'Own Poster']);
        expect(errors.map(error => error.source)).toEqual(['Slow']);
    });
});
