/** Radarr and Sonarr, against a small server that answers like they do */
const http = require('http');
const ArrSource = require('../../sources/arr');
const errorHandler = require('../../utils/source-error-handler');
const { buildServerImageRequest, imageServers } = require('../../routes/helpers/image-origin');

const NOW = new Date('2027-01-10T12:00:00Z');
const COVERS = 'https://image.tmdb.org/t/p/original'; // What Radarr really says

const film = (id, extra) => ({
    id,
    tmdbId: 1000 + id,
    title: `Coming Film ${id}`,
    year: 2027,
    monitored: true,
    hasFile: false,
    images: [
        {
            coverType: 'poster',
            url: `/MediaCover/${id}/poster.jpg`,
            remoteUrl: `${COVERS}/${id}.jpg`,
        },
    ],
    ...extra,
});
const series = (id, extra) => ({
    id,
    tvdbId: 5000 + id,
    title: `Coming Series ${id}`,
    year: 2025,
    images: [{ coverType: 'poster', remoteUrl: `https://artworks.thetvdb.com/banners/${id}.jpg` }],
    ...extra,
});
const episode = (seriesId, seasonNumber, episodeNumber, airDateUtc, extra) => ({
    seriesId,
    seasonNumber,
    episodeNumber,
    airDateUtc,
    monitored: true,
    hasFile: false,
    series: series(seriesId),
    ...extra,
});

let server;
let asked;
let answer;
let base;

beforeEach(async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    errorHandler.DEFAULT_RETRY_CONFIG.maxRetries = 0;
    asked = [];
    answer = () => [200, []];
    server = http.createServer((req, res) => {
        const url = new URL(req.url, 'http://x');
        asked.push({
            method: req.method,
            url: req.url,
            path: url.pathname,
            query: url.searchParams,
            key: req.headers['x-api-key'],
        });
        const [status, body, headers] = answer(url);
        res.writeHead(status, { 'content-type': 'application/json', ...headers });
        res.end(typeof body === 'string' ? body : JSON.stringify(body));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    jest.restoreAllMocks();
});

const source = (type, extra, options) =>
    new ArrSource(
        { type, name: `my-${type}`, url: base, apiKey: 'arr-secret', ...extra },
        { daysAhead: 30, now: () => NOW, ...options }
    );

test('asks Radarr for the calendar only by reading, with the key in a header', async () => {
    await source('radarr').fetchComing();
    expect(asked).toHaveLength(1);
    const [{ method, url, path, query, key }] = asked;
    expect([method, path, key]).toEqual(['GET', '/api/v3/calendar', 'arr-secret']);
    expect(url).not.toContain('arr-secret');
    expect(query.get('unmonitored')).toBe('false');
    expect(query.get('start')).toMatch(/^2027-01-1\dT00:00:00Z$/);
    expect(query.get('end')).toMatch(/^2027-02-(09|10)T23:59:59Z$/);
});

test('a film gets the shape of the playlist and the first date that is still to come', async () => {
    answer = () => [
        200,
        [
            film(1, {
                inCinemas: '2026-11-20T00:00:00Z',
                digitalRelease: '2027-01-29T00:00:00Z',
                physicalRelease: '2027-02-05T00:00:00Z',
                imdbId: 'tt0000001',
                overview: 'A made-up story.',
                youTubeTrailerId: 'madeUpFilm1',
                genres: ['Drama'],
                runtime: 101,
                certification: 'PG',
                ratings: { tmdb: { value: 7.12 } },
            }),
            film(2, { inCinemas: '2027-01-15T00:00:00Z' }),
            film(3, { physicalRelease: '2027-01-20T00:00:00Z' }),
        ],
    ];
    const items = await source('radarr').fetchComing();
    expect(items.map(i => [i.title, i.releaseDate, i.releaseKind])).toEqual([
        ['Coming Film 2', '2027-01-15', 'cinema'],
        ['Coming Film 3', '2027-01-20', 'physical'],
        ['Coming Film 1', '2027-01-29', 'digital'],
    ]);
    expect(items[2]).toMatchObject({
        key: 'radarr_1001',
        type: 'movie',
        comingSoon: true,
        source: 'radarr',
        year: 2027,
        overview: 'A made-up story.',
        genres: ['Drama'],
        runtime: 101,
        contentRating: 'PG',
        rating: 7.1,
        imdbUrl: 'https://www.imdb.com/title/tt0000001/',
        // The copy that Radarr keeps, so that nothing is asked from the place it came from
        posterUrl: expect.stringMatching(/^\/image\?server=.*mediacover%2F1%2Fposter\.jpg/i),
        youtubeTrailerId: 'madeUpFilm1',
        guids: expect.arrayContaining([{ source: 'tmdb', id: '1001' }]),
    });
    expect(items[0].youtubeTrailerId).toBeUndefined();
    expect(JSON.stringify(items)).not.toMatch(/arr-secret|image\.tmdb/);
});

test('leaves out films that are there, are not followed, have no date in reach or no poster', async () => {
    const inCinemas = '2027-01-15T00:00:00Z';
    answer = () => [
        200,
        [
            film(1, { inCinemas, hasFile: true }),
            film(2, { inCinemas, monitored: false }),
            film(3, { inCinemas: '2026-12-01T00:00:00Z', digitalRelease: '2027-06-01T00:00:00Z' }),
            film(4, { inCinemas, images: [] }),
            film(5, { inCinemas }),
        ],
    ];
    const items = await source('radarr').fetchComing();
    expect(items.map(i => i.title)).toEqual(['Coming Film 5']);
});

test('a series comes once, with its first episode that is still to come', async () => {
    answer = () => [
        200,
        [
            episode(1, 2, 5, '2027-01-24T20:00:00Z'),
            episode(1, 2, 4, '2027-01-17T20:00:00Z'),
            episode(1, 2, 3, '2027-01-10T08:00:00Z'), // This morning
            episode(2, 1, 1, '2027-01-12T20:00:00Z', { hasFile: true }),
            episode(2, 1, 2, '2027-01-19T20:00:00Z'),
        ],
    ];
    const items = await source('sonarr').fetchComing();
    expect(asked[0].query.get('includeSeries')).toBe('true');
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
        key: 'sonarr_5001',
        type: 'show',
        title: 'Coming Series 1',
        comingSoon: true,
        releaseDate: '2027-01-17T20:00:00.000Z',
        releaseKind: 'episode',
        releaseSeason: 2,
        releaseEpisode: 4,
        source: 'sonarr',
    });
    expect(items[1].releaseEpisode).toBe(2);
});

test('a cover from an unknown place comes from Radarr itself, without the key in the address', async () => {
    const images = [
        {
            coverType: 'poster',
            url: '/radarr/MediaCover/7/poster.jpg?lastWrite=638',
            remoteUrl: 'https://pictures.example/7.jpg',
        },
        { coverType: 'fanart', url: '/login', remoteUrl: 'http://192.168.1.1/admin.jpg' },
    ];
    answer = () => [200, [film(7, { inCinemas: '2027-01-15T00:00:00Z', images })]];
    const config = {
        mediaServers: [],
        comingSoon: {
            enabled: true,
            sources: [
                { type: 'radarr', enabled: true, url: `${base}/radarr`, apiKey: 'arr-secret' },
            ],
        },
    };
    const [server] = imageServers(config);
    const [item] = await new ArrSource(server, { daysAhead: 30, now: () => NOW }).fetchComing();
    expect(item.backgroundUrl).toBeNull();
    const query = new URL(item.posterUrl, 'http://x').searchParams;
    expect(query.get('server')).toBe(server.name);
    const request = buildServerImageRequest(server, query.get('path'));
    expect(request.url).toBe(`${base}/radarr/api/v3/mediacover/7/poster.jpg?lastWrite=638`);
    expect(request.headers).toEqual({ 'X-Api-Key': 'arr-secret' });
    for (const path of [
        '/api/v3/movie/7',
        '/api/v3/mediacover/../command/x.jpg',
        '/api/v3/system/backup/x.jpg',
    ])
        expect(() => buildServerImageRequest(server, path)).toThrow('Not an image path');
});

describe('testing the connection', () => {
    test('says which program and version answers', async () => {
        answer = () => [200, { appName: 'Sonarr', version: '4.0.1' }];
        await expect(source('sonarr').testConnection()).resolves.toEqual({
            name: 'Sonarr',
            version: '4.0.1',
        });
        expect(asked[0]).toMatchObject({ method: 'GET', path: '/api/v3/system/status' });
    });

    test('notices the other program, a page instead of an answer and a wrong key', async () => {
        answer = () => [200, { appName: 'Radarr', version: '5' }];
        await expect(source('sonarr').testConnection()).rejects.toMatchObject({
            appName: 'Radarr',
        });
        answer = () => [200, '<html></html>'];
        await expect(source('sonarr').testConnection()).rejects.toMatchObject({
            response: { status: 404 },
        });
        answer = () => [401, {}];
        await expect(source('sonarr').testConnection()).rejects.toMatchObject({
            response: { status: 401 },
        });
    });

    test('follows Radarr to its own folder, but never takes the key to another server', async () => {
        answer = url =>
            url.pathname.startsWith('/radarr')
                ? [200, { appName: 'Radarr', version: '5' }]
                : [307, '', { location: `/radarr${url.pathname}` }];
        await expect(source('radarr').testConnection()).resolves.toMatchObject({ name: 'Radarr' });

        const other = http.createServer((req, res) => {
            other.asked = true;
            res.end('{"appName":"Radarr"}');
        });
        await new Promise(resolve => other.listen(0, '127.0.0.1', resolve));
        answer = () => [307, '', { location: `http://localhost:${other.address().port}/` }];
        await expect(source('radarr').testConnection()).rejects.toThrow('Sent elsewhere');
        expect(other.asked).toBeUndefined();
        await new Promise(resolve => other.close(resolve));
    });
});
