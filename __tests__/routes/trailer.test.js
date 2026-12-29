/** The trailer of a title in Plex: which file it is, and where the token may go */
const express = require('express');
const http = require('http');
const request = require('supertest');
const createTrailerRouter = require('../../routes/trailer');

const logger = { debug: jest.fn() };
const TOKEN = 'made-up-token';
let server;
let asked;
let answer;
let extra;
let queries;

beforeEach(async () => {
    asked = [];
    queries = [];
    answer = () => [200, { 'content-type': 'video/mp4' }, 'a video'];
    server = http.createServer((req, res) => {
        asked.push([req.headers.host.split(':')[0], req.url, req.headers['x-plex-token']]);
        const [status, headers, body] = answer(req);
        res.writeHead(status, headers).end(body);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    process.env.TRAILER_TEST_TOKEN = TOKEN;
});
afterEach(async () => {
    delete process.env.TRAILER_TEST_TOKEN;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
});

const media = (height, key) => ({ height, Part: [{ key }] });
const app = () =>
    express().use(
        createTrailerRouter({
            config: {
                mediaServers: [
                    {
                        type: 'plex',
                        name: 'My-Den',
                        enabled: true,
                        hostname: '127.0.0.1',
                        port: server.address().port,
                        tokenEnvVar: 'TRAILER_TEST_TOKEN',
                    },
                ],
            },
            logger,
            getPlexClient: async () => ({
                query: async key => {
                    queries.push(key);
                    const isFilm = key.endsWith('/7');
                    const found = isFilm ? { primaryExtraKey: '/library/metadata/70' } : extra;
                    return { MediaContainer: { Metadata: [found] } };
                },
            }),
        })
    );
const ask = (on = app()) => request(on).get('/trailer').query({ key: 'plex-My-Den-7' });

test('takes the best file up to 1080p, and looks it up once', async () => {
    extra = {
        subtype: 'trailer',
        Media: [
            media(2160, '/library/parts/1/a.mp4'),
            media(720, '/library/parts/2/a.mp4'),
            media(1080, '/services/iva/assets/3/video.mp4?fmt=4'),
        ],
    };
    const on = app();
    const { status, headers } = await ask(on);
    expect([status, headers['content-type']]).toEqual([200, 'video/mp4']);
    await ask(on);
    expect(asked.map(([, url]) => url)).toEqual(
        Array(2).fill('/services/iva/assets/3/video.mp4?fmt=4')
    );
    expect(asked[0][2]).toBe(TOKEN);
    expect(queries).toHaveLength(2);
});

test('the token stays with Plex when that sends us on', async () => {
    extra = { subtype: 'trailer', Media: [media(1080, '/services/a.mp4')] };
    answer = () => [302, { location: `http://localhost:${server.address().port}/other` }, ''];
    expect((await ask()).status).toBe(404);
    // Without a secure connection it does not go there at all
    expect(asked).toHaveLength(1);
});

test.each([
    ['another extra than a trailer', { subtype: 'interview', Media: [media(720, '/services/a')] }],
    ['a file somewhere else', { subtype: 'trailer', Media: [media(720, '/library/sections/1')] }],
    ['no file', { subtype: 'trailer' }],
])('%s is no trailer', async (_name, found) => {
    extra = found;
    expect((await ask()).status).toBe(404);
    expect(asked).toEqual([]);
});

test.each([
    ['a page', 200, 'text/html'],
    ['an error', 500, 'video/mp4'],
])('%s instead of a video is not passed on', async (_name, status, type) => {
    extra = { Media: [media(720, '/library/parts/2/a.mp4')] };
    answer = () => [status, { 'content-type': type }, '<html>'];
    const sent = await ask();
    expect([sent.status, sent.text || '']).toEqual([404, '']);
});
