/**
 * What the admin is told about a source that does not answer.
 */
const express = require('express');
const request = require('supertest');

jest.mock('../../utils/logger', () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
}));

const playlist = require('../../lib/playlist-cache');

const settings = {
    mediaServers: [
        { type: 'plex', enabled: true, hostname: 'plex.test', port: 32400, token: 'made-up' },
        { type: 'romm', enabled: true, url: 'http://romm.test' },
    ],
    localDirectory: { enabled: true },
};
const refresh = errors =>
    playlist.refreshPlaylistCache({
        getPlaylistMediaWrapper: async () => ({ media: [], errors }),
        shuffleArray: list => list,
        totalCap: 10,
    });
const failed = (timestamp, more) => ({
    source: 'Home',
    type: 'plex',
    message: 'fetch failed',
    timestamp,
    ...more,
});

const app = express();
app.use(
    require('../../routes/admin-storage')({
        config: {},
        isAuthenticated: (_req, _res, next) => next(),
        asyncHandler: handler => handler,
        isDebug: false,
        readConfig: async () => settings,
        cacheManager: {},
        apiCache: {},
        cacheDiskManager: {},
        getPlaylistCache: playlist.getPlaylistCache,
    })
);
const status = async () => (await request(app).get('/api/admin/source-status')).body;

test('says what is wrong since when, until the source answers again', async () => {
    await refresh([failed('2024-05-01T10:00:00.000Z')]);
    const first = {
        lastError: 'fetch failed',
        lastErrorMs: Date.parse('2024-05-01T10:00:00.000Z'),
        failedServer: 'Home',
    };
    expect((await status()).plex).toMatchObject(first);

    // Every time it is tried again the error has a new time, but it is the same failure
    await refresh([failed('2024-05-01T10:02:00.000Z')]);
    expect((await status()).plex).toMatchObject(first);

    await refresh([]);
    expect((await status()).plex).not.toHaveProperty('lastError');

    await refresh([failed('2024-05-02T09:00:00.000Z')]);
    expect((await status()).plex.lastErrorMs).toBe(Date.parse('2024-05-02T09:00:00.000Z'));
});

test('a few titles that could not be read are not worth a message', async () => {
    await refresh([failed('2024-05-01T10:00:00.000Z', { minor: true })]);
    expect((await status()).plex).not.toHaveProperty('lastError');
});

test('RomM and own files are there too', async () => {
    await refresh([
        failed('2024-05-01T10:00:00.000Z', { type: 'local', source: 'Local Directory' }),
    ]);
    expect(await status()).toMatchObject({
        romm: { enabled: true, configured: true },
        local: { enabled: true, configured: true, lastError: 'fetch failed' },
        jellyfin: { enabled: false },
    });
});
