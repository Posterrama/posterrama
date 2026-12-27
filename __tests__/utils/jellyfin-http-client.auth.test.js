/**
 * Jellyfin 12 accepts an API key only as `Authorization: MediaBrowser Token="…"` or `?ApiKey=`.
 */
const http = require('http');
const { JellyfinHttpClient } = require('../../utils/jellyfin-http-client');

describe('Jellyfin authentication', () => {
    let server;
    let seen;
    let accept;

    beforeEach(async () => {
        seen = [];
        server = http.createServer((req, res) => {
            const query = new URL(req.url, 'http://x').searchParams;
            seen.push({ headers: req.headers, query });
            const ok = req.url.startsWith('/System/Info/Public') || accept(req.headers, query);
            res.writeHead(ok ? 200 : 401, { 'Content-Type': 'application/json' });
            res.end('{}');
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    });

    afterEach(() => new Promise(resolve => server.close(resolve)));

    const createClient = () =>
        new JellyfinHttpClient({
            hostname: '127.0.0.1',
            port: server.address().port,
            apiKey: 'key1',
            retryMaxRetries: 0,
        });

    test.each([
        ['the Authorization header', headers => /Token="key1"/.test(headers.authorization)],
        ['the ApiKey parameter', (headers, query) => query.get('ApiKey') === 'key1'],
        ['the older header', headers => headers['x-emby-token'] === 'key1'],
        ['the older parameter', (headers, query) => query.get('api_key') === 'key1'],
    ])('works with a server that only accepts %s', async (_name, acceptFn) => {
        accept = acceptFn;
        await expect(createClient().testConnection()).resolves.toBeDefined();
    });
});
