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
                { key: 'lidarr_1', title: 'Low Tide Songs', type: 'music', comingSoon: true },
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
    expect(await titles('?mode=cinema')).toEqual([
        'Seven Quiet Trains',
        'Nine Umbrellas',
        'Low Tide Songs',
    ]);
    expect(await titles('?mode=cinema&titles=coming')).toEqual([
        'Nine Umbrellas',
        'Low Tide Songs',
    ]);
    expect(await titles('?mode=cinema&titles=library')).toEqual(['Seven Quiet Trains']);
    await request(app).get('/get-media?titles=other').expect(400);
});

test('the cover of an album only comes where it stays whole', async () => {
    expect(await titles('')).toEqual(['Seven Quiet Trains', 'Nine Umbrellas']);
    expect(await titles('?mode=wallart')).not.toContain('Low Tide Songs');
    expect(await titles('?albums=1')).toContain('Low Tide Songs');
    await request(app).get('/get-media?albums=all').expect(400);
});

test('a screen can ask for the films of a day and for faces, and only in the right words', async () => {
    await request(app).get('/get-media?mode=cinema&sample=1&faces=1&day=12-31').expect(200);
    await request(app).get('/get-media?sample=1&day=13-40').expect(400);
    await request(app).get('/get-media?sample=1&faces=all').expect(400);
});
