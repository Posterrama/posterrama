const express = require('express');
const request = require('supertest');
const createMediaRouter = require('../../routes/media');

test('an item from the playlist is found by its own key, whatever the source', async () => {
    const next = (_req, _res, done) => done();
    // Also stands in for the cache middleware, which has one function per duration
    const pass = new Proxy((...args) => next(...args), { get: () => next });
    const asyncHandler = fn => (req, res, next) => fn(req, res, next).catch(next);
    class ApiError extends Error {
        constructor(status, message) {
            super(message);
            this.status = status;
        }
    }
    const item = { key: 'jellyfin_My Server_abc123', title: 'Moth' };
    // Dependencies this route does not use are replaced by a function that does nothing
    const deps = new Proxy(
        {
            config: { mediaServers: [] },
            asyncHandler,
            ApiError,
            getPlaylistCache: () => ({ cache: [item] }),
            logger: { info() {}, warn() {}, error() {}, debug() {} },
        },
        { get: (target, name) => (name in target ? target[name] : pass) }
    );
    const app = express();
    app.use(createMediaRouter(deps));
    app.use((err, req, res, _next) => res.status(err.status || 500).json({ error: err.message }));

    const found = await request(app).get('/get-media-by-key/jellyfin_My%20Server_abc123');
    expect(found.status).toBe(200);
    expect(found.body.title).toBe('Moth');
    expect((await request(app).get('/get-media-by-key/unknown')).status).toBe(400);
});
