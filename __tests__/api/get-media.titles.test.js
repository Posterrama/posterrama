/**
 * Only what is on its way, or only what is there already: /get-media?titles=
 */
const express = require('express');
const request = require('supertest');
const { validateGetMediaQuery } = require('../../middleware/validate');

const next = (req, res, go) => go();
const app = express();
app.use(
    require('../../routes/media')({
        config: { mediaServers: [] },
        logger: { info() {}, error() {}, warn() {}, debug() {} },
        asyncHandler: fn => (req, res, go) => Promise.resolve(fn(req, res, go)).catch(go),
        isAuthenticated: next,
        shuffleArray: items => items,
        getPlaylistCache: () => ({
            cache: [
                { key: 'plex-1', title: 'Seven Quiet Trains', type: 'movie' },
                { key: 'radarr_1', title: 'Nine Umbrellas', type: 'movie', comingSoon: true },
            ],
        }),
        isPlaylistRefreshing: () => false,
        validateGetMediaQuery,
        validateMediaKeyParam: next,
        validateImageQuery: next,
        apiCacheMiddleware: { media: next },
        cacheDiskManager: {},
    })
);
const titles = async query =>
    (await request(app).get(`/get-media${query}`).expect(200)).body.map(one => one.title);

test('gives one of the two, and both without asking', async () => {
    expect(await titles('?mode=cinema')).toEqual(['Seven Quiet Trains', 'Nine Umbrellas']);
    expect(await titles('?mode=cinema&titles=coming')).toEqual(['Nine Umbrellas']);
    expect(await titles('?mode=cinema&titles=library')).toEqual(['Seven Quiet Trains']);
    await request(app).get('/get-media?titles=other').expect(400);
});
