const express = require('express');
const request = require('supertest');
const createRouter = require('../../routes/admin-libraries');
const { ApiError } = require('../../utils/errors');

test('the Jellyfin libraries can be listed again and again', async () => {
    const get = jest.fn(async url => ({
        data: url.includes('VirtualFolders')
            ? [{ Name: 'Films', ItemId: '1', CollectionType: 'movies' }]
            : { TotalRecordCount: 14 },
    }));
    const app = express();
    app.use(express.json());
    app.use(
        createRouter({
            logger: { info() {}, warn() {}, error() {}, debug() {} },
            isDebug: false,
            readConfig: async () => ({
                mediaServers: [
                    {
                        type: 'jellyfin',
                        name: 'JF',
                        hostname: 'https://jf.lan',
                        port: '8096',
                        movieLibraryNames: ['Films', 'Old films'],
                    },
                ],
            }),
            asyncHandler: fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next),
            isAuthenticated: (req, res, next) => next(),
            ApiError,
            createJellyfinClient: async () => ({ http: { get } }),
            fetchJellyfinLibraries: jest.fn(),
            getPlexGenres: jest.fn(),
            getPlexGenresWithCounts: jest.fn(),
        })
    );
    for (let i = 0; i < 2; i++) {
        const { body } = await request(app)
            .post('/api/admin/jellyfin-libraries')
            .send({ hostname: 'jf.lan', port: 8096, apiKey: 'k' })
            .expect(200);
        expect(body.libraries).toEqual([expect.objectContaining({ name: 'Films' })]);
        expect(body.missingLibraries).toEqual([
            { server: 'JF', type: 'jellyfin', name: 'Old films' },
        ]);
    }
});

test('the genres are asked over https when the address says so', async () => {
    const createJellyfinClient = jest.fn(async () => ({ getGenres: async () => ['Drama'] }));
    const app = express().use(
        createRouter({
            config: { getTimeout: () => 1000 },
            logger: { info() {}, warn() {}, error() {}, debug() {} },
            isDebug: false,
            readConfig: async () => ({
                mediaServers: [
                    { type: 'jellyfin', enabled: true, hostname: 'https://jf.lan', port: 8443 },
                ],
            }),
            asyncHandler: fn => fn,
            isAuthenticated: (req, res, next) => next(),
            ApiError,
            createJellyfinClient,
            fetchJellyfinLibraries: async () => [{ ItemId: '1' }],
        })
    );
    const { body } = await request(app).get('/api/admin/jellyfin-genres-all').expect(200);
    expect(body.genres).toEqual(['Drama']);
    expect(createJellyfinClient.mock.calls[0][0].hostname).toBe('https://jf.lan');
});
