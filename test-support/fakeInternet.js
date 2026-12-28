/**
 * TMDB and GitHub for a started server, with made-up answers. Every other address outside this
 * computer refuses the connection, so a test never leaves it.
 *
 * Give env to startServer(): Node.js then loads this same file first in the server.
 */
const http = require('http');
const https = require('https');

const TMDB_KEY = 'made-up-tmdb-key';
const RELEASE = {
    tag_name: 'v99.0.0',
    name: 'Made-up release',
    body: 'Nothing real',
    published_at: '2026-01-02T03:04:05Z',
    html_url: 'https://github.test/made-up/releases/v99.0.0',
    tarball_url: 'https://github.test/made-up.tar.gz',
    prerelease: false,
    draft: false,
    assets: [],
};
const FILM = { id: 11, title: 'The Paper Moon Hotel', poster_path: '/a.jpg', genre_ids: [1] };

function answer(host, url) {
    const { pathname, searchParams } = new URL(url, 'http://internet');
    if (host === 'api.github.com') {
        if (pathname.endsWith('/releases/latest')) return [200, RELEASE];
        if (pathname.endsWith('/releases')) {
            return [
                200,
                Array(100)
                    .fill(RELEASE)
                    .slice(0, Number(searchParams.get('per_page')) || 1),
            ];
        }
        return [200, { full_name: 'made-up/posterrama', stargazers_count: 7, description: 'x' }];
    }
    if (searchParams.get('api_key') !== TMDB_KEY) return [401, { status_message: 'Invalid key' }];
    if (pathname.includes('/genre/')) return [200, { genres: [{ id: 1, name: 'Drama' }] }];
    const isTv = pathname.includes('tv');
    return [200, { total_results: isTv ? 40 : 60, total_pages: 1, results: isTv ? [] : [FILM] }];
}

/** Returns { env, asked, stop } */
async function startFakeInternet() {
    const asked = [];
    const server = http.createServer((req, res) => {
        const host = String(req.headers['x-made-up-host']);
        asked.push(`${host}${req.url}`);
        const [status, body] = answer(host, req.url);
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
    const { port } = /** @type {import('net').AddressInfo} */ (server.address());
    return {
        asked,
        env: {
            FAKE_INTERNET: String(port),
            NODE_OPTIONS: `--require ${JSON.stringify(__filename)}`,
        },
        stop: () => {
            server.closeAllConnections();
            return new Promise(resolve => server.close(resolve));
        },
    };
}

/** In the server: send what is meant for TMDB and GitHub to the fake one */
function redirect(port) {
    const known = ['api.github.com', 'api.themoviedb.org'];
    const target = host => ({
        host: '127.0.0.1',
        // Nothing listens on port 1
        port: known.includes(host) ? port : 1,
        headers: { 'x-made-up-host': host },
    });
    // @ts-ignore - One of the forms of https.request() is enough
    https.request = (options, callback) => {
        const { hostname, host, path, method = 'GET', headers } = options;
        const to = target(hostname || host);
        return http.request(
            { ...to, path, method, headers: { ...headers, ...to.headers } },
            callback
        );
    };
    const realFetch = globalThis.fetch;
    globalThis.fetch = (address, options) => {
        const url = new URL(String(address));
        if (url.protocol !== 'https:') return realFetch(address, options);
        const to = target(url.hostname);
        return realFetch(`http://${to.host}:${to.port}${url.pathname}${url.search}`, {
            ...options,
            headers: { ...options?.headers, ...to.headers },
        });
    };
}

if (process.env.FAKE_INTERNET) redirect(Number(process.env.FAKE_INTERNET));

module.exports = { RELEASE, TMDB_KEY, startFakeInternet };
