/**
 * Own posters on the screens: when they come by, and that only the picture is shown.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const read = file => fs.readFileSync(path.join(__dirname, '../../public', file), 'utf8');
const movies = count =>
    Array.from({ length: count }, (_, i) => ({
        id: `m${i}`,
        key: `plex-m${i}`,
        title: `Movie ${i}`,
        type: 'movie',
        posterUrl: `/image?server=Plex&path=/p${i}`,
        backgroundUrl: `/image?server=Plex&path=/b${i}`,
    }));
const pictures = names => names.map(title => ({ title, url: `/own-posters/${title}.jpg?v=1` }));
const own = (every, names = ['A', 'B'], order = 'in-turn') => ({
    enabled: true,
    every,
    order,
    pictures: pictures(names),
});

let win;
let missing;

function createPage(mode, html, config) {
    win = new JSDOM(`<!DOCTYPE html><body data-mode="${mode}">${html}</body>`, {
        runScripts: 'outside-only',
        url: `https://example.test/${mode}`,
    }).window;
    ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'].forEach(name => {
        win[name] = (...args) => global[name](...args);
    });
    win.requestAnimationFrame = fn => global.setTimeout(fn, 16);
    win.cancelAnimationFrame = id => global.clearTimeout(id);
    win.matchMedia = () => ({ matches: false, addEventListener() {} });
    win.console = { log() {}, warn() {}, error() {}, debug() {}, info() {} };
    win.HTMLCanvasElement.prototype.getContext = () => null;
    win.Image = function () {
        const img = win.document.createElement('img');
        Object.defineProperty(img, 'src', {
            get: () => img.getAttribute('src') || '',
            set: value => {
                img.setAttribute('src', value);
                const event = missing.some(name => value.includes(name)) ? 'error' : 'load';
                global.setTimeout(() => img.dispatchEvent(new win.Event(event)), 5);
            },
        });
        img.decode = async () => {};
        return img;
    };
    win.fetch = jest.fn(async url => ({
        ok: !/sessions|qr/.test(url),
        status: 200,
        headers: { get: () => null },
        json: async () => (/get-media/.test(url) ? movies(8) : config),
        text: async () => '',
        blob: async () => ({}),
    }));
    win.appConfig = config;
    win.mediaQueue = movies(8);
    win.eval(read('core.js'));
}

beforeEach(() => {
    missing = [];
    jest.useFakeTimers();
});
afterEach(() => {
    jest.useRealTimers();
    win.close();
});

/** What is on screen at each change: T for a title, or the name of the own poster */
async function follow(changes, ms) {
    const seen = [];
    for (let i = 0; i < changes; i++) {
        await jest.advanceTimersByTimeAsync(ms);
        const layers = [...win.document.querySelectorAll('.own-poster')];
        const shown = win.PosterramaCore.isOwnPosterShown();
        // What was there fades out, and is removed
        expect(layers).toHaveLength(shown ? 1 : 0);
        expect(!!win.__posterramaCurrentMedia.ownPoster).toBe(shown);
        seen.push(shown ? layers[0].lastChild.alt : 'T');
        if (shown) expect(win.__posterramaCurrentMedia.title).toBe(layers[0].lastChild.alt);
    }
    return seen.join(' ');
}

describe('screensaver', () => {
    async function start(ownPosters) {
        createPage('screensaver', '<div id="layer-a"></div><div id="layer-b"></div>', {
            transitionIntervalSeconds: 10,
            transitionEffect: 'fade',
            ownPosters,
        });
        win.eval(read('screensaver/screensaver.js'));
        win.PosterramaScreensaver.start();
        await jest.advanceTimersByTimeAsync(5000);
    }

    test('one in turn after every so many titles', async () => {
        await start(own(3));
        expect(await follow(9, 10000)).toBe('T T A T T T B T T');
        // The whole picture, whatever its shape
        const style = read('core.js').match(/picture\.style\.cssText = `([^`]*)`/)[1];
        expect(style).toMatch(/object-fit: contain/);
    });

    test.each([
        ['off', { ...own(3), enabled: false }],
        ['an empty folder', own(3, [])],
        ['an older server', undefined],
    ])('%s changes nothing', async (_, ownPosters) => {
        await start(ownPosters);
        expect(await follow(8, 10000)).toBe('T T T T T T T T');
    });

    test('a picture that is gone is left out', async () => {
        missing = ['/A.jpg'];
        await start(own(2));
        expect(await follow(7, 10000)).toBe('T T T B T T T');
    });

    test('back goes to the title that was before it', async () => {
        await start(own(2));
        expect(await follow(1, 10000)).toBe('T');
        const { title } = win.__posterramaCurrentMedia;
        expect(await follow(1, 10000)).toBe('A');
        win.__posterramaPlayback.prev();
        expect(await follow(1, 2000)).toBe('T');
        expect(win.__posterramaCurrentMedia.title).toBe(title);
    });

    test('synced screens show it at the same moment', async () => {
        await start(own(3));
        // From another start: the time slot decides, not how long this screen is on
        const tick = slot => {
            win.PosterramaScreensaver.onSyncTick({
                periodMs: 10000,
                nextAt: slot * 10000,
                serverTime: slot * 10000 - 100,
            });
            return follow(1, 3000);
        };
        const seen = [];
        for (let slot = 400; slot < 408; slot++) seen.push(await tick(slot));
        expect(seen.join(' ')).toBe('T T T A T T T B');
    });
});

test('cinema: once every so many posters, over everything, with the texts left as they were', async () => {
    createPage('cinema', '<div id="poster-wrapper"><div id="poster"></div></div>', {
        cinemaMode: true,
        cinema: { rotationIntervalMinutes: 1, header: { enabled: true, text: 'Now showing' } },
        ownPosters: own(2),
    });
    win.eval(read('cinema/cinema-display.js'));
    win.document.dispatchEvent(new win.Event('DOMContentLoaded'));
    await jest.advanceTimersByTimeAsync(5000);
    const seen = await follow(7, 60000);
    expect(seen).toMatch(/^(T )?T A T T B T/);
    const tracked = win.fetch.mock.calls.filter(([url]) => /track-display/.test(url));
    expect(tracked.every(([, { body }]) => /plex-m/.test(body))).toBe(true);
});

describe('wall', () => {
    const wall = (ownPosters, tiles, changes, start = 0) => {
        createPage('wallart', '', { ownPosters });
        win.Math.random = () => start;
        win.eval(read('wallart/wallart-display.js'));
        const { getUniqueRandomPoster } = win.PosterramaWallart.runtime;
        const queue = movies(200);
        const used = new Set();
        const shown = [];
        const steps = [];
        for (let i = 0; i < tiles; i++) shown.push(getUniqueRandomPoster(shown, used, queue));
        for (let i = 0; i < changes; i++) {
            const at = (i * 7) % tiles;
            shown[at] = getUniqueRandomPoster(shown, used, queue, shown[at].id);
            steps.push(shown.filter(one => one.ownPoster).map(one => one.title));
        }
        return steps;
    };

    test('at most one for every so many tiles, and never the same one twice', () => {
        const steps = wall(own(10, ['A', 'B', 'C', 'D', 'E']), 30, 300);
        expect(Math.max(...steps.map(one => one.length))).toBe(3);
        expect(new Set(steps.flat()).size).toBe(5);
        for (const one of steps) expect(new Set(one).size).toBe(one.length);
    });

    test('a small wall has one at a time, and one picture is there once', () => {
        expect(Math.max(...wall(own(10), 6, 200, 0.5).map(one => one.length))).toBe(1);
        expect(Math.max(...wall(own(2, ['A']), 30, 200).map(one => one.length))).toBe(1);
    });

    test('off: only titles', () => {
        expect(wall({ ...own(2), enabled: false }, 20, 100).flat()).toEqual([]);
    });

    test('a scrolling wall gets them too', async () => {
        createPage('wallart', '', { ownPosters: own(10, ['A', 'B']) });
        win.requestAnimationFrame = () => 1;
        win.eval(read('wallart/parallax-scrolling.js'));
        win.ParallaxScrolling.init({ parallaxDepth: {} }, movies(100));
        const shown = [...win.document.querySelectorAll('.parallax-poster img')]
            .map(img => img.dataset.poster)
            .filter(url => url.startsWith('/own-posters/'));
        expect(shown.length).toBeGreaterThan(0);
        expect(new Set(shown).size).toBe(shown.length);
        win.ParallaxScrolling.cleanup();
    });
});
