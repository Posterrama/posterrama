/**
 * Starting a display while the server is down, still reading the library, or without media.
 * The real pages and scripts run in a simulated browser; only the server is made up.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const pageWithout = require('../../test-support/pageWithout');
const read = file => fs.readFileSync(path.join(__dirname, '../../public', file), 'utf8');
const inline = file => {
    const { document } = new JSDOM(read(file)).window;
    return [...document.querySelectorAll('script:not([src]):not([type])')].map(s => s.textContent);
};
const movies = Array.from({ length: 5 }, (_, i) => ({
    key: `k${i}`,
    title: `Film ${i}`,
    type: 'movie',
    posterUrl: `/image?server=s&path=${i}`,
}));

// jsdom cannot leave a page; the only way it tells is an error that says so
function watchLeaving() {
    left = [];
    const virtualConsole = new VirtualConsole();
    virtualConsole.on('jsdomError', e => left.push(e.message));
    return virtualConsole;
}

let win;
let server;
let left;
let started;
let wallartMode;

// The start code of each page; what it starts is only counted
const START = {
    cinema: () => win.eval(read('cinema/cinema-bootstrap.js')),
    wallart: () => {
        win.PosterramaWallart = { start: () => (started = win.mediaQueue?.length ?? 0) };
        win.eval(inline('wallart.html').find(s => s.includes('startWallartOnceReady')));
    },
    screensaver: () => {
        win.PosterramaScreensaver = {
            applyOrientation() {},
            start: () => (started = win.mediaQueue.length),
        };
        win.eval(
            read('screensaver-bootstrap.js')
                .replace(/^export /gm, '')
                .replace(/import\(/g, 'Promise.reject(')
        );
        win.eval('startScreensaver()');
    },
};

function open(mode, query = '') {
    const url = `https://example.test/${mode}${query}`;
    win = new JSDOM(`<!DOCTYPE html><body data-mode="${mode}">`, {
        runScripts: 'outside-only',
        url,
        virtualConsole: watchLeaving(),
    }).window;
    win.console = { log() {}, debug() {}, warn() {}, error() {}, info() {} };
    ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'].forEach(name => {
        win[name] = (...args) => global[name](...args);
    });
    win.fetch = jest.fn(async address => {
        if (server === 'down') throw new TypeError('Failed to fetch');
        const { pathname, searchParams } = new URL(address, url);
        const answer = (body, status = 200) => new Response(JSON.stringify(body), { status });
        if (pathname === '/get-config') return answer({ type: 'movies', wallartMode });
        if (pathname === '/api/admin/media/preview') return answer([]);
        if (pathname !== '/get-media') return answer({});
        if (server === 'building') return answer({ status: 'building' }, 202);
        if (server === 'failed') return answer({ status: 'failed' }, 503);
        // The server gives moving posters only to Cinema
        if (server === 'moving') return answer(searchParams.get('mode') === 'cinema' ? movies : []);
        return answer(server === 'empty' ? [] : movies);
    });
    started = null;
    win.addEventListener('mediaUpdated', () => (started = win.mediaQueue.length));
    win.eval(read('core.js'));
    START[mode]();
}
const wait = ms => jest.advanceTimersByTimeAsync(ms);
const notice = () => win.document.getElementById('posterrama-waiting')?.textContent;

beforeEach(() => jest.useFakeTimers({ doNotFake: ['performance'] }));
afterEach(() => {
    jest.useRealTimers();
    win.close();
});

describe.each(['cinema', 'wallart', 'screensaver'])('%s', mode => {
    test('waits for the server and then starts by itself', async () => {
        server = 'down';
        open(mode);
        await wait(5000);
        expect(notice()).toBeUndefined();
        await wait(3600000);
        expect(notice()).toBe('Waiting for Posterrama');
        expect(left).toEqual([]);
        expect(started).toBeNull();
        server = 'up';
        await wait(20000);
        expect(started).toBeGreaterThan(0);
        expect(notice()).toBeUndefined();
        expect(left).toEqual([]);
    });

    test('waits while the library is being read', async () => {
        server = 'building';
        open(mode);
        await wait(30000);
        expect(left).toEqual([]);
        expect(notice()).toBe('Your library is being read. This takes a moment.');
        server = 'up';
        await wait(20000);
        expect(started).toBeGreaterThan(0);
    });

    test.each(['empty', 'failed'])('goes to the page without media: %s', async answer => {
        server = answer;
        open(mode);
        await wait(2000);
        expect(left).toEqual([expect.stringContaining('navigation')]);
        expect(started).toBeNull();
    });

    test('shows posters behind the card that connects a screen', async () => {
        server = 'up';
        open(mode);
        win.PosterramaDevice = { init: () => new Promise(() => {}), getState: () => ({}) };
        await wait(2000);
        expect(started).toBeGreaterThan(0);
    });
});

test('cinema starts with only moving posters in the library', async () => {
    server = 'moving';
    open('cinema');
    await wait(2000);
    expect(left).toEqual([]);
    expect(started).toBeGreaterThan(0);
});

test.each([
    ['a preview of music that is not there stays', { musicMode: { enabled: true } }, 0],
    ['a preview without any library', {}, 1],
])('wallart: %s', async (_name, settings, leaves) => {
    server = 'empty';
    wallartMode = settings;
    try {
        open('wallart', '?preview=1');
        await wait(2000);
        expect(left).toHaveLength(leaves);
        expect(started).toBe(leaves ? null : 0);
    } finally {
        wallartMode = undefined;
    }
});

describe('the screensaver when games are turned on while it runs', () => {
    const turnOnGames = async () => {
        server = 'up';
        open('screensaver');
        const update = (win.PosterramaScreensaver.updateMediaQueue = jest.fn());
        win.PosterramaScreensaver.showNextBackground = jest.fn();
        await wait(2000);
        const change = () =>
            win.dispatchEvent(new win.CustomEvent('settingsUpdated', { detail: { settings: {} } }));
        change();
        await wait(1000);
        expect(update).not.toHaveBeenCalled();
        return () => {
            win.appConfig.wallartMode = { gamesOnly: true };
            change();
            return wait(1000).then(() => update);
        };
    };

    test('asks for them at once', async () => {
        const go = await turnOnGames();
        const update = await go();
        expect(update).toHaveBeenCalledTimes(1);
        expect(win.PosterramaScreensaver.showNextBackground).toHaveBeenCalled();
        expect(String(win.fetch.mock.calls.at(-1)[0])).toContain('gamesOnly=true');
        expect(left).toEqual([]);
    });

    test('goes to the page without media when there are none', async () => {
        const go = await turnOnGames();
        server = 'empty';
        const update = await go();
        expect(update).not.toHaveBeenCalled();
        expect(left).toEqual([expect.stringContaining('navigation')]);
    });
});

test('the screensaver waits for its own scripts when the server is quicker', async () => {
    server = 'up';
    const start = START.screensaver;
    // The document says "interactive" and the deferred scripts have yet to run
    START.screensaver = () => {
        const core = win.PosterramaCore;
        delete win.PosterramaCore;
        Object.defineProperty(win.document, 'readyState', { value: 'interactive' });
        win.eval(
            read('screensaver-bootstrap.js')
                .replace(/^export /gm, '')
                .replace(/import\(/g, 'Promise.reject(')
        );
        win.eval('initScreensaver()');
        win.PosterramaCore = core;
        win.PosterramaScreensaver = {
            applyOrientation() {},
            start: () => (started = win.mediaQueue.length),
        };
    };
    try {
        open('screensaver');
    } finally {
        START.screensaver = start;
    }
    await wait(50);
    win.document.dispatchEvent(new win.Event('DOMContentLoaded'));
    await wait(2000);
    expect(started).toBeGreaterThan(0);
});

describe('the page without media', () => {
    const show = async (config, media) => {
        const html = pageWithout(read('no-media.html'), 'script[src], link');
        win = new JSDOM(html, {
            runScripts: 'outside-only',
            url: 'https://example.test/',
            virtualConsole: watchLeaving(),
        }).window;
        win.setTimeout = (...args) => global.setTimeout(...args);
        win.fetch = async url => {
            if (server === 'down') throw new TypeError('Failed to fetch');
            const [body, status] = url.startsWith('/get-config') ? [config, 200] : media(url);
            return new Response(JSON.stringify(body), { status });
        };
        win.eval(read('no-media.js'));
        await wait(0);
    };
    const text = () => win.document.querySelector('main').textContent;
    const plex = { mediaServers: [{ type: 'plex', enabled: true }] };

    test('asks for a library only when there is none', async () => {
        server = 'up';
        await show({ mediaServers: [{ type: 'plex', enabled: false }] }, () => [[], 200]);
        expect(text()).toContain('connect Plex');
        await show(plex, () => [[], 200]);
        expect(text()).not.toContain('connect Plex');
        await show(plex, () => [{ status: 'failed' }, 503]);
        expect(text()).not.toContain('connect Plex');
        expect(text()).toContain('Your library is connected');
    });

    test('goes on by itself, also when it was opened while the server was down', async () => {
        server = 'down';
        await show({ ...plex, cinemaMode: true }, () => [movies, 200]);
        expect(text()).toContain('Waiting for Posterrama');
        await wait(60000);
        expect(left).toEqual([]);
        server = 'up';
        await wait(16000);
        expect(left).toHaveLength(1);
    });

    test('sees moving posters, but only for cinema', async () => {
        server = 'up';
        const onlyMoving = url => [url.includes('mode=cinema') ? movies : [], 200];
        const wallartMode = { musicMode: { enabled: true } };
        for (const cinemaMode of [false, true]) {
            await show({ ...plex, cinemaMode, wallartMode }, onlyMoving);
            await wait(1000);
            expect(left).toHaveLength(cinemaMode ? 1 : 0);
        }
    });

    test('music only counts for a wall, or the screensaver and this page take turns', async () => {
        server = 'up';
        const onlyMusic = url => [/music/.test(url) ? movies : [], 200];
        for (const displayStyle of ['artist-cards', 'covers-only']) {
            for (const enabled of [false, true]) {
                const wallartMode = { enabled, musicMode: { enabled: true, displayStyle } };
                await show({ ...plex, wallartMode }, onlyMusic);
                await wait(1000);
                expect(left).toHaveLength(enabled ? 1 : 0);
            }
        }
    });
});
