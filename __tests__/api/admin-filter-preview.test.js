/** How many titles are left with a filter: a server that does not answer gives no number */
const express = require('express');
const request = require('supertest');

let query;
let app;
beforeEach(() => {
    process.env.ADMIN_FILTER_PREVIEW_TIMEOUT_MS = '300';
    jest.resetModules();
    require('../../utils/source-error-handler').DEFAULT_RETRY_CONFIG.maxRetries = 0;
    query = async () => ({ MediaContainer: { Metadata: [{ ratingKey: '1', type: 'movie' }] } });
    app = express();
    app.use(
        require('../../routes/admin-filter-preview')({
            config: { mediaServers: [{ type: 'plex', name: 'P', enabled: true }] },
            isAuthenticated: (req, res, next) => next(),
            asyncHandler: fn => fn,
            isDebug: false,
            getPlexClient: async () => ({ query: path => query(path) }),
            getPlexLibraries: async () => new Map([['Films', { key: '1' }]]),
            getJellyfinClient: jest.fn(),
            getJellyfinLibraries: jest.fn(),
        })
    );
});
afterEach(() => {
    delete process.env.ADMIN_FILTER_PREVIEW_TIMEOUT_MS;
});
const counts = async () => {
    const { body } = await request(app)
        .post('/api/admin/filter-preview')
        .send({ plex: { movies: ['Films'] }, filtersPlex: {} });
    return body.counts;
};

test.each([
    ['an error', () => Promise.reject(new Error('500'))],
    ['a late answer', () => new Promise(done => setTimeout(done, 500))],
])('%s is not 0 titles, and is not remembered', async (_, trouble) => {
    const works = query;
    query = trouble;
    expect(await counts()).toEqual({ plex: null, jellyfin: 0 });
    await new Promise(done => setTimeout(done, 300));
    query = works;
    expect(await counts()).toEqual({ plex: 1, jellyfin: 0 });
});
