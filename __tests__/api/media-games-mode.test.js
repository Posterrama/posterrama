const express = require('express');
const request = require('supertest');

const mockFetchMedia = jest.fn();
let mockErrors = 0;
jest.mock(
    '../../sources/romm',
    () =>
        class {
            fetchMedia(...args) {
                return mockFetchMedia(...args);
            }
            get metrics() {
                return { errorCount: mockErrors };
            }
        }
);

const createMediaRouter = require('../../routes/media');
const { schemas } = require('../../middleware/validate');

const pass = (req, res, next) => next();
const game = { key: 'romm_R_1', type: 'game', title: 'Salt Racer', posterUrl: '/g.png' };

function createApp(rommServer = {}, cache = []) {
    const config = {
        wallartMode: { gamesOnly: false },
        mediaServers: [{ type: 'romm', enabled: true, name: 'R', url: 'http://r', ...rommServer }],
    };
    const app = express();
    app.use(
        createMediaRouter({
            config,
            logger: { info() {}, warn() {}, error() {}, debug() {} },
            isDebug: false,
            fsp: {},
            fetch: jest.fn(),
            ApiError: Error,
            NotFoundError: Error,
            asyncHandler: fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next),
            isAuthenticated: pass,
            getPlexClient: jest.fn(),
            processPlexItem: jest.fn(),
            getPlexLibraries: jest.fn(),
            shuffleArray: items => items,
            getPlaylistCache: () => ({ cache }),
            isPlaylistRefreshing: () => false,
            readConfig: async () => config,
            cacheDiskManager: {},
            validateGetMediaQuery: pass,
            validateMediaKeyParam: pass,
            validateImageQuery: pass,
            apiCacheMiddleware: { media: pass },
        })
    );
    return app;
}
const titles = async app =>
    (await request(app).get('/get-media?gamesOnly=1').expect(200)).body.map(item => item.title);

describe('games mode', () => {
    let now;
    beforeEach(() => {
        mockErrors = 0;
        now = Date.now();
        jest.spyOn(Date, 'now').mockImplementation(() => now);
    });

    test('a display can ask for games while the general setting is off, from all platforms', async () => {
        mockFetchMedia.mockResolvedValue([game]);
        expect(await titles(createApp())).toEqual(['Salt Racer']);
        expect(mockFetchMedia).toHaveBeenLastCalledWith([], 'game', 2000);
    });

    test('games stay on screen while RomM is down', async () => {
        const app = createApp({ selectedPlatforms: ['1'] });
        mockFetchMedia.mockResolvedValue([game]);
        await titles(app);
        expect(await titles(app)).toEqual(['Salt Racer']);
        expect(mockFetchMedia).toHaveBeenCalledTimes(1);

        now += 61 * 1000;
        mockErrors = 1;
        mockFetchMedia.mockResolvedValue([]);
        expect(await titles(app)).toEqual(['Salt Racer']);
        expect(await titles(app)).toEqual(['Salt Racer']);
        // Asked once, not again for every display
        expect(mockFetchMedia).toHaveBeenCalledTimes(2);

        now += 61 * 1000;
        mockErrors = 0;
        expect(await titles(app)).toEqual([]);
    });

    test('the games of one platform that fails stay', async () => {
        const app = createApp();
        const other = { ...game, key: 'romm_R_2', title: 'Moss Golf' };
        mockFetchMedia.mockResolvedValue([game, other]);
        await titles(app);
        now += 61 * 1000;
        mockErrors = 1;
        const added = { ...game, key: 'romm_R_3', title: 'Lamp Chess' };
        mockFetchMedia.mockResolvedValue([other, added]);
        expect((await titles(app)).sort()).toEqual(['Lamp Chess', 'Moss Golf', 'Salt Racer']);
    });
});

test.each([
    ['cinema', true],
    ['anything', false],
])('mode=%s in the media query', (mode, allowed) => {
    expect(!schemas.getMediaQuery.validate({ mode }).error).toBe(allowed);
});

test('film cards use the playlist without Plex, and nobody sees where the files are', async () => {
    const film = {
        key: 'jellyfin_J_1',
        type: 'movie',
        title: 'Salt',
        filePaths: ['/volume1/films/Salt.mkv'],
        fileDetails: [{ file: '/volume1/films/Salt.mkv' }],
    };
    const { body } = await request(createApp({}, [film]))
        .get('/get-media?filmCards=1')
        .expect(200);
    expect(body).toEqual([{ key: 'jellyfin_J_1', type: 'movie', title: 'Salt' }]);
});
