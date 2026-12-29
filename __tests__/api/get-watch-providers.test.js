const nock = require('nock');
const request = require('supertest');

describe('GET /get-watch-providers', () => {
    let serverModule;
    let app;

    beforeAll(() => {
        process.env.TMDB_API_KEY = 'test_tmdb_key';
        jest.resetModules();
        // Ensure local developer config.json (which may contain a real TMDB key) doesn't affect the test.
        jest.doMock('../../config.json', () => ({
            tmdbSource: {
                enabled: true,
                apiKey: '',
            },
        }));
        serverModule = require('../../server');
        app = serverModule.app || serverModule;
    });

    afterAll(() => {
        delete process.env.TMDB_API_KEY;
        nock.cleanAll();
        nock.enableNetConnect();
    });

    beforeEach(() => {
        nock.disableNetConnect();
        // Allow the local supertest HTTP server (random port) while blocking internet.
        nock.enableNetConnect(/^(localhost|127\.0\.0\.1)(:\d+)?$/);
    });

    afterEach(() => {
        // Ensure no stray mocks leak across tests
        nock.cleanAll();
    });

    const offer = (id, name) => ({
        provider_id: id,
        provider_name: name,
        logo_path: `/${id}.jpg`,
    });

    test('returns the streaming services of the region, and asks TMDB only once', async () => {
        const tmdb = nock('https://api.themoviedb.org')
            .get('/3/tv/1399/watch/providers')
            .query({ api_key: 'test_tmdb_key' })
            .reply(200, {
                results: {
                    US: {
                        flatrate: [offer(8, 'Netflix')],
                        ads: [offer(8, 'Netflix'), offer(9, 'Free TV')],
                        buy: [offer(2, 'A shop')],
                    },
                    NL: { flatrate: [offer(1, 'Other country')] },
                },
            });

        for (let i = 0; i < 2; i++) {
            const res = await request(app).get('/get-watch-providers?tmdbId=1399&type=tv');
            expect(res.status).toBe(200);
            expect(res.body).toEqual({
                success: true,
                region: 'US',
                providers: [
                    { name: 'Netflix', logo: 'https://image.tmdb.org/t/p/w92/8.jpg' },
                    { name: 'Free TV', logo: 'https://image.tmdb.org/t/p/w92/9.jpg' },
                ],
            });
        }
        expect(tmdb.isDone()).toBe(true);
    });

    test('asks for the country that is chosen, wherever it was saved', async () => {
        const config = require('../../config/index');
        const before = [config.tmdbSource, config.streamingSources];
        nock('https://api.themoviedb.org')
            .persist()
            .get(/watch\/providers/)
            .query(true)
            .reply(200, { results: { NL: { flatrate: [offer(1, 'Dutch one')] } } });
        const region = async id =>
            (await request(app).get(`/get-watch-providers?tmdbId=${id}`)).body.region;
        try {
            // Saved by an older version: only with the streaming services
            config.streamingSources = [{ category: 'streaming_netflix', watchRegion: 'NL' }];
            expect(await region(77)).toBe('NL');
            config.tmdbSource = { ...config.tmdbSource, watchRegion: 'DE' };
            expect(await region(78)).toBe('DE');
        } finally {
            [config.tmdbSource, config.streamingSources] = before;
        }
    });

    test('gives an empty list when TMDB fails, and does not remember that', async () => {
        const url = '/get-watch-providers?tmdbId=603';
        nock('https://api.themoviedb.org')
            .get('/3/movie/603/watch/providers')
            .query(true)
            .reply(500)
            .get('/3/movie/603/watch/providers')
            .query(true)
            .reply(200, { results: {} });

        const failed = await request(app).get(url);
        expect(failed.status).toBe(200);
        expect(failed.body).toMatchObject({ success: false, providers: [] });
        const next = await request(app).get(url);
        expect(next.body).toMatchObject({ success: true, providers: [] });
    });

    test.each(['', '?tmdbId=abc', '?tmdbId=1/../../x', '?tmdbId=1&tmdbId=2'])(
        'refuses an invalid id: %s',
        async query => {
            const res = await request(app).get('/get-watch-providers' + query);
            expect(res.status).toBe(400);
        }
    );
});
