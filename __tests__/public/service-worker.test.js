/**
 * The service worker with a simulated cache and server: what a display gets while the server is down
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const read = file => fs.readFileSync(path.join(__dirname, '../../public', file), 'utf8');
const ORIGIN = 'https://example.test';

function startWorker({ redirect = null } = {}) {
    const listeners = {};
    const stores = new Map();
    const key = request => new URL(request.url || request, ORIGIN).href;
    const bare = url => url.split('?')[0];
    const openCache = name => {
        if (!stores.has(name)) stores.set(name, new Map());
        const map = stores.get(name);
        const matchAll = async (request, { ignoreSearch } = {}) =>
            [...map]
                .filter(([k]) =>
                    ignoreSearch ? bare(k) === bare(key(request)) : k === key(request)
                )
                .map(([, r]) => r.clone());
        return {
            put: async (request, response) => {
                map.delete(key(request));
                map.set(key(request), response);
            },
            delete: async request => map.delete(key(request)),
            keys: async () => [...map.keys()].map(url => ({ url })),
            matchAll,
            match: async (...args) => (await matchAll(...args))[0],
        };
    };
    const caches = {
        open: async name => openCache(name),
        keys: async () => [...stores.keys()],
        delete: async name => stores.delete(name),
        match: async request => {
            for (const name of stores.keys()) {
                const found = await openCache(name).match(request);
                if (found) return found;
            }
        },
    };
    const server = { up: true, status: 200 };
    const fetch = jest.fn(async request => {
        const url = new URL(request.url || request, ORIGIN);
        if (!server.up) throw new TypeError('Failed to fetch');
        if (server.status !== 200) return new Response('Bad gateway', { status: server.status });
        let file = url.pathname;
        if (file === '/') file = redirect || '/index.html';
        const redirected = url.pathname === '/' && !!redirect;
        if (['/cinema', '/wallart', '/screensaver'].includes(file)) file += '.html';
        const full = path.join(__dirname, '../../public', file);
        const response = fs.existsSync(full)
            ? new Response(fs.readFileSync(full))
            : new Response('', { status: 404 });
        Object.defineProperty(response, 'url', {
            value: ORIGIN + (redirected ? redirect : url.pathname),
        });
        Object.defineProperty(response, 'redirected', { value: redirected });
        return response;
    });
    const self = {
        addEventListener: (type, fn) => (listeners[type] = [...(listeners[type] || []), fn]),
        skipWaiting: async () => {},
        clients: { claim: async () => {}, matchAll: async () => [] },
        registration: {},
    };
    vm.runInNewContext(read('sw.js'), {
        self,
        caches,
        fetch,
        URL,
        // jsdom has no relative redirects, a browser does
        Response: Object.assign(class extends Response {}, {
            redirect: (to, status) => ({ status, headers: new Headers({ location: to }) }),
        }),
        location: new URL(ORIGIN),
        setTimeout,
        clearTimeout,
        console: { log() {}, warn() {}, error() {} },
    });
    const run = async (type, event) => {
        let result;
        const waits = [];
        listeners[type].forEach(fn =>
            fn({ ...event, waitUntil: p => waits.push(p), respondWith: p => (result = p) })
        );
        await Promise.all(waits);
        return result;
    };
    return {
        server,
        install: () => run('install', {}),
        get: (url, mode = 'no-cors') =>
            run('fetch', {
                request: {
                    url: ORIGIN + url,
                    method: 'GET',
                    mode,
                    headers: new Headers(mode === 'navigate' ? { accept: 'text/html' } : {}),
                },
            }),
    };
}

describe('a display that starts while the server is down', () => {
    test.each(['cinema', 'wallart', 'screensaver'])('%s has its page and scripts', async mode => {
        const worker = startWorker();
        await worker.install();
        worker.server.up = false;
        for (const url of [`/${mode}`, `/${mode}?something=1`, `/${mode}.html`]) {
            const html = await (await worker.get(url, 'navigate')).text();
            expect(html).toContain(`data-mode="${mode}"`);
        }
        const html = read(`${mode}.html`);
        const scripts = [
            ...[...html.matchAll(/<script[^>]* src="([^"]+)"/g)].map(m => m[1]),
            ...[...html.matchAll(/from '([^']+)'/g)].map(m => m[1]),
            '/ui/auto-loader.js',
        ];
        expect(scripts.length).toBeGreaterThan(5);
        for (const script of scripts) {
            const { pathname, search } = new URL(script, `${ORIGIN}/${mode}`);
            expect([script, (await worker.get(pathname + search)).status]).toEqual([script, 200]);
            // Another version number does not matter as long as the server is down
            expect((await worker.get(`${pathname}?v=other`)).status).toBe(200);
        }
    });

    test('the page without media also works', async () => {
        const worker = startWorker();
        await worker.install();
        worker.server.up = false;
        const html = await (await worker.get('/no-media.html', 'navigate')).text();
        expect(html).toContain('id="advice"');
        for (const url of ['/no-media.js', '/entry.js', '/entry.css', '/app.css'])
            expect((await worker.get(url)).status).toBe(200);
    });

    test('a bad gateway of a proxy counts as down', async () => {
        const worker = startWorker();
        await worker.install();
        worker.server.status = 502;
        const html = await (await worker.get('/cinema', 'navigate')).text();
        expect(html).toContain('data-mode="cinema"');
    });

    test('the address without a path goes to the display it always goes to', async () => {
        const worker = startWorker({ redirect: '/wallart' });
        await worker.install();
        worker.server.up = false;
        const answer = await worker.get('/', 'navigate');
        expect(answer.status).toBe(302);
        expect(answer.headers.get('location')).toBe('/wallart');
    });

    test('the address without a path stays the welcome page when it was one', async () => {
        const worker = startWorker();
        await worker.install();
        worker.server.up = false;
        expect(await (await worker.get('/', 'navigate')).text()).toBe(read('index.html'));
    });
});
