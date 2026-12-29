/**
 * GitHub for a started server, with made-up answers. Every other address outside this
 * computer refuses the connection, so a test never leaves it.
 *
 * Give env to startServer(): Node.js then loads this same file first in the server.
 */
const http = require('http');
const https = require('https');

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

function answer(host, url) {
    const { pathname, searchParams } = new URL(url, 'http://internet');
    if (host !== 'api.github.com') return [404, {}];
    if (pathname.endsWith('/releases/latest')) return [200, RELEASE];
    if (pathname.endsWith('/releases')) {
        const count = Number(searchParams.get('per_page')) || 1;
        return [200, Array(100).fill(RELEASE).slice(0, count)];
    }
    return [200, { full_name: 'made-up/posterrama', stargazers_count: 7, description: 'x' }];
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

/** In the server: send what is meant for GitHub to the fake one, which writes down who asked */
function redirect(port) {
    // The second one may not be asked anything: the tests look for it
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

module.exports = { RELEASE, startFakeInternet };
