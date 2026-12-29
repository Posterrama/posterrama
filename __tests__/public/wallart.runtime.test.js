/**
 * Runtime behaviour of the wallart modules, in a simulated browser page
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const read = file => fs.readFileSync(path.join(__dirname, '../../public', file), 'utf8');

const film = (i, extra = {}) => ({
    id: `f${i}`,
    title: `Film ${i}`,
    year: 2000,
    type: 'movie',
    posterUrl: `/image?server=Plex&path=/p${i}`,
    ...extra,
});
const films = (count, extra) => Array.from({ length: count }, (_, i) => film(i, extra));

let dom;
let win;
let now;
let frames;
let images;

function createPage({ reducedMotion = false, media = films(60), wallartMode = {} } = {}) {
    dom = new JSDOM('<!DOCTYPE html><body data-mode="wallart"></body>', {
        runScripts: 'outside-only',
        url: 'https://example.test/wallart',
    });
    win = dom.window;
    now = 0;
    frames = [];
    images = [];
    // Share Jest's fake timers with the page
    ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'].forEach(name => {
        win[name] = (...args) => global[name](...args);
    });
    win.requestAnimationFrame = fn => frames.push(fn);
    win.cancelAnimationFrame = () => {};
    win.performance.now = () => now;
    win.matchMedia = () => ({ matches: reducedMotion, addEventListener() {} });
    win.console = { log() {}, warn() {}, error() {}, debug() {}, info() {} };
    win.Image = class {
        constructor() {
            images.push(this);
        }
    };
    win.appConfig = { wallartMode: { enabled: true, ...wallartMode } };
    win.mediaQueue = media;
    ['parallax-scrolling', 'film-cards', 'artist-cards', 'wallart-display'].forEach(name =>
        win.eval(read(`wallart/${name}.js`))
    );
    return win;
}

function frame(ms = 100) {
    now += ms;
    frames.splice(0).forEach(fn => fn(now));
}

const start = () => win.PosterramaWallart.start(win.appConfig.wallartMode);
const grid = () => win.document.getElementById('wallart-grid');
const layers = () => [...win.document.querySelectorAll('.parallax-layer')];

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
    jest.useRealTimers();
    if (dom) dom.window.close();
});

describe('wallart start', () => {
    test('keeps trying until media arrives', () => {
        createPage({ media: [] });
        win.fetchMedia = jest.fn(async () => false);
        start();
        jest.advanceTimersByTime(20 * 60 * 1000);
        expect(grid()).toBeNull();

        win.mediaQueue = films(60);
        jest.advanceTimersByTime(30000);
        expect(grid()).not.toBeNull();
    });

    test('film cards without any groups fall back to the classic grid', () => {
        createPage({ wallartMode: { layoutVariant: 'filmCards' } });
        start();
        expect(win.document.querySelectorAll('.film-card')).toHaveLength(0);
        expect(win.document.querySelectorAll('.wallart-poster-item').length).toBeGreaterThan(0);
    });

    test('film cards are shown for a library with only small groups', () => {
        createPage({
            media: films(6).map((f, i) => ({ ...f, genres: [`Genre ${i}`] })),
            wallartMode: {
                layoutVariant: 'filmCards',
                layoutSettings: { filmCards: { groupBy: 'genre', minGroupSize: 5 } },
            },
        });
        start();
        expect(win.document.querySelectorAll('.film-card')).toHaveLength(1);
    });

    test('the pause sign goes when its setting is turned off, and comes back', () => {
        createPage();
        start();
        win.__posterramaPlayback.pause();
        const seen = () => win.document.querySelector('.wallart-pause-indicator').style.visibility;
        expect(seen()).toBe('visible');
        for (const enabled of [false, true]) {
            win.appConfig.pauseIndicator = { enabled };
            win.dispatchEvent(
                new win.CustomEvent('settingsUpdated', { detail: { settings: win.appConfig } })
            );
            expect(seen()).toBe(enabled ? 'visible' : 'hidden');
        }
    });

    test('a media refresh keeps the posters on screen', () => {
        createPage();
        start();
        const before = grid();
        const html = before.innerHTML;
        win.PosterramaWallart.updateMediaQueue(films(80));
        expect(grid()).toBe(before);
        expect(before.innerHTML).toBe(html);
        expect(win.mediaQueue).toHaveLength(80);
    });

    test.each([
        ['the grid', {}],
        ['a large poster', { layoutVariant: 'heroGrid' }],
        ['scrolling rows', { animationType: 'parallaxDepth' }],
    ])('reports the key of the current title: %s', (name, wallartMode) => {
        // Titles of the server have a key and no id
        const media = films(60).map(({ id, ...f }) => ({ ...f, key: `plex-${id}` }));
        createPage({ media, wallartMode });
        start();
        jest.advanceTimersByTime(5000);
        expect(win.__posterramaCurrentMediaId).toMatch(/^plex-f\d+$/);
        // The large poster changes after a while
        const first = win.__posterramaCurrentMediaId;
        jest.advanceTimersByTime(3 * 60 * 60 * 1000);
        expect(win.__posterramaCurrentMediaId).toMatch(/^plex-f\d+$/);
        if (wallartMode.layoutVariant) expect(win.__posterramaCurrentMediaId).not.toBe(first);
    });

    test('resizing rebuilds the grid once, a small height change does not', () => {
        createPage();
        start();
        const before = grid();
        win.innerHeight -= 60;
        win.dispatchEvent(new win.Event('resize'));
        jest.advanceTimersByTime(500);
        expect(grid()).toBe(before);

        win.innerWidth = 400;
        win.dispatchEvent(new win.Event('resize'));
        jest.advanceTimersByTime(500);
        expect(grid()).not.toBe(before);
        expect(win.document.querySelectorAll('#wallart-grid')).toHaveLength(1);
    });
});

const withCore = options => {
    createPage(options);
    win.fetch = jest.fn(async () => ({ ok: false, json: async () => ({}) }));
    win.eval(read('core.js'));
};

describe('image sizes', () => {
    test('a tile gets a poster of its own size, a larger tile a larger one', () => {
        withCore();
        let width = 194;
        Object.defineProperty(win.HTMLElement.prototype, 'offsetWidth', { get: () => width });
        start();
        jest.advanceTimersByTime(5000);
        const asked = () => images.splice(0).map(img => img.src);
        const first = asked();
        expect(first.length).toBeGreaterThan(20);
        first.forEach(src => expect(src).toMatch(/&width=240$/));

        width = 700;
        const tile = win.document.querySelector('.wallart-poster-item');
        win.animatePosterChange(tile, film(77), 'fade');
        const [preload] = images;
        expect(preload.src).toMatch(/&width=720$/);
        preload.onload();
        jest.advanceTimersByTime(3000);
        expect(tile.querySelector('img').getAttribute('src')).toBe(preload.src);
        expect(tile.dataset.posterId).toBe('f77');
    });

    test('film cards ask for small posters and still show every film once', () => {
        const media = films(9, { genres: ['Drama'], backgroundUrl: '/image?server=Plex&path=/b' });
        withCore({
            media,
            wallartMode: {
                layoutVariant: 'filmCards',
                layoutSettings: { filmCards: { groupBy: 'genre', posterRotationSeconds: 5 } },
            },
        });
        win.innerWidth = 1920;
        win.innerHeight = 1080;
        start();
        const shown = () =>
            [...win.document.querySelectorAll('.film-poster-grid img')].map(img =>
                img.getAttribute('src')
            );
        expect(shown()).toHaveLength(8);
        shown().forEach(src => expect(src).toMatch(/&width=240$/));
        const missing = media.find(f => !shown().includes(`${f.posterUrl}&width=240`));

        images.length = 0;
        jest.advanceTimersByTime(20000);
        // Only the film that is not on screen yet can come next
        expect(images[0].src).toBe(`${missing.posterUrl}&width=240`);
    });
});

describe('wallart grid', () => {
    const tiles = () => [...win.document.querySelectorAll('.wallart-poster-item')];
    const size = (width, height) => {
        win.innerWidth = width;
        win.innerHeight = height;
    };

    test.each([
        [1920, 1080],
        [3840, 2160],
        [1366, 768],
        [1080, 1920],
        [390, 844],
    ])('fills %ix%i exactly with cells close to a poster shape', (width, height) => {
        createPage();
        size(width, height);
        ['low', 'medium', 'high'].forEach(density => {
            const l = win.PosterramaWallart.calculateLayout(density);
            expect(l.columns * l.actualPosterWidth).toBeCloseTo(width, 5);
            expect(l.rows * l.actualPosterHeight).toBeCloseTo(height, 5);
            const shape = l.actualPosterWidth / l.actualPosterHeight;
            expect(shape).toBeGreaterThan(0.5);
            expect(shape).toBeLessThan(0.85);
        });
    });

    test('repeats a small library without equal neighbours, also after refreshes', () => {
        createPage({ media: films(16), wallartMode: { layoutVariant: 'classic' } });
        size(1920, 1080);
        win.animatePosterChange = jest.fn();
        start();
        const { columns, rows } = win.PosterramaWallart.calculateLayout('medium');
        const check = () => {
            const ids = tiles().map(t => t.dataset.posterId);
            expect(ids).toHaveLength(columns * rows);
            ids.forEach((id, i) => {
                if ((i + 1) % columns) expect(id).not.toBe(ids[i + 1]);
                expect(id).not.toBe(ids[i + columns]);
            });
        };
        check();
        for (let i = 0; i < 20; i++) {
            jest.advanceTimersByTime(30000);
            check();
        }
        expect(win.animatePosterChange.mock.calls.length).toBeGreaterThan(20);
    });

    test('a single poster still fills the grid', () => {
        createPage({ media: films(1), wallartMode: { layoutVariant: 'classic' } });
        size(1920, 1080);
        start();
        expect(tiles().length).toBeGreaterThan(10);
    });
});

describe('poster replacement', () => {
    function tile() {
        const el = win.document.createElement('div');
        el.innerHTML = '<img src="/old">';
        win.document.body.appendChild(el);
        return el;
    }

    test('the old poster stays until the new one has loaded', () => {
        createPage();
        const el = tile();
        images.length = 0;
        win.animatePosterChange(el, film(1), 'fade');
        jest.advanceTimersByTime(5000);
        expect(el.querySelector('img').getAttribute('src')).toBe('/old');

        images[0].onload();
        jest.advanceTimersByTime(5000);
        expect(el.querySelector('img').getAttribute('src')).toBe(film(1).posterUrl);
    });

    test('a late image does not overwrite a newer one', () => {
        createPage();
        const el = tile();
        images.length = 0;
        win.animatePosterChange(el, film(1), 'fade');
        win.animatePosterChange(el, film(2), 'fade');
        images[1].onload();
        images[0].onload();
        jest.advanceTimersByTime(5000);
        expect(el.querySelector('img').getAttribute('src')).toBe(film(2).posterUrl);
    });
});

describe('wallart options', () => {
    test.each([
        [1920, 1080],
        [1080, 1920],
        [390, 844],
    ])('every density has its own number of columns at %ix%i', (width, height) => {
        createPage();
        Object.defineProperty(win, 'innerWidth', { value: width, configurable: true });
        Object.defineProperty(win, 'innerHeight', { value: height, configurable: true });
        const columns = ['low', 'medium', 'high', 'ludicrous'].map(
            density => win.PosterramaWallart.calculateLayout(density).columns
        );
        expect(columns).toEqual([...new Set(columns)].sort((a, b) => a - b));
    });

    test('film cards use the largest groups when none has the minimum size', () => {
        const genres = ['A', 'B', 'B', 'B', 'C'];
        createPage({
            media: films(5).map((f, i) => ({ ...f, genres: [genres[i]] })),
            wallartMode: {
                layoutVariant: 'filmCards',
                layoutSettings: { filmCards: { groupBy: 'genre', minGroupSize: 20 } },
            },
        });
        start();
        for (let i = 0; i < 4; i++) {
            expect(win.document.querySelector('.film-card').textContent).toContain('3 Films');
            win.__posterramaPlayback.next();
        }
    });

    test('an artist without a photo gets an album cover as background', () => {
        createPage({
            media: films(3).map(f => ({ ...f, type: 'music', artist: 'Artist' })),
            wallartMode: { musicMode: { enabled: true, displayStyle: 'artist-cards' } },
        });
        start();
        const background = win.document.querySelector('.artist-card > img');
        expect(background.getAttribute('src')).toContain('/image?server=Plex');
    });
});

describe('parallax depth', () => {
    const wallartMode = { animationType: 'parallaxDepth', parallaxDepth: { layerCount: 1 } };
    const offset = () => Number(/translateY\(-?([\d.]+)px\)/.exec(layers()[0].style.transform)[1]);

    test('works with a single layer and requests thumbnails', () => {
        withCore({ wallartMode });
        start();
        expect(layers()).toHaveLength(1);
        expect(layers()[0].style.transform).not.toContain('NaN');
        expect(layers()[0].querySelector('img').getAttribute('src')).toMatch(/&width=\d+$/);
    });

    test('the density sets the size of the posters', () => {
        const widths = ['low', 'medium', 'high', 'ludicrous'].map(density => {
            createPage({ wallartMode: { ...wallartMode, density } });
            start();
            return Number(/, (\d+)px\)/.exec(layers()[0].style.cssText)[1]);
        });
        expect(widths).toEqual([...new Set(widths)].sort((a, b) => b - a));
    });

    test('scrolls, reuses the first row and stays within one row', () => {
        createPage({ wallartMode });
        start();
        const first = layers()[0].firstElementChild;
        const count = layers()[0].children.length;
        frame();
        expect(offset()).toBeGreaterThan(0);

        for (let i = 0; i < 1000 && layers()[0].firstElementChild === first; i++) frame();
        expect(layers()[0].firstElementChild).not.toBe(first);
        expect(layers()[0].children).toHaveLength(count);
        expect(offset()).toBeLessThan(10);
    });

    test('does not jump after the page was hidden, and stops while paused', () => {
        createPage({ wallartMode });
        start();
        frame(3600 * 1000);
        expect(offset()).toBeLessThan(5);

        win.__posterramaPlayback.pause();
        const before = offset();
        frame();
        expect(offset()).toBe(before);
    });

    test('shows the regular grid with reduced motion', () => {
        createPage({ wallartMode, reducedMotion: true });
        start();
        expect(layers()).toHaveLength(0);
        expect(grid()).not.toBeNull();
    });
});

describe('film and artist cards', () => {
    const cases = {
        FilmCards: {
            media: films(30).map((f, i) => ({ ...f, genres: [`Genre ${i % 5}`] })),
            wallartMode: {
                layoutVariant: 'filmCards',
                layoutSettings: { filmCards: { groupBy: 'genre', cardRotationSeconds: 60 } },
            },
            selector: '.film-card',
        },
        ArtistCards: {
            media: films(30).map((f, i) => ({ ...f, type: 'music', artist: `Artist ${i % 5}` })),
            wallartMode: { musicMode: { enabled: true, displayStyle: 'artist-cards' } },
            selector: '.artist-card',
        },
    };

    test.each(Object.keys(cases))('%s rotate, pause, skip ahead and stop', name => {
        const { media, wallartMode, selector } = cases[name];
        createPage({ media, wallartMode });
        start();
        const card = () => win.document.querySelector(selector);
        const first = card();
        expect(first).not.toBeNull();

        win.__posterramaPlayback.pause();
        jest.advanceTimersByTime(10 * 60 * 1000);
        expect(card()).toBe(first);

        win.__posterramaPlayback.resume();
        win.__posterramaPlayback.next();
        const second = card();
        expect(second).not.toBe(first);

        jest.advanceTimersByTime(10 * 60 * 1000);
        expect(card()).not.toBe(second);

        win.PosterramaWallart.stop();
        expect(jest.getTimerCount()).toBe(0);
    });
});

describe('a screen that is turned off', () => {
    const cards = { groupBy: 'genre', cardRotationSeconds: 60 };
    const music = films(30).map((f, i) => ({ ...f, type: 'music', artist: `Artist ${i % 5}` }));
    const genres = films(30).map((f, i) => ({ ...f, genres: [`Genre ${i % 5}`] }));

    test.each([
        ['classic', films(60), { layoutVariant: 'classic' }],
        ['heroGrid', films(60), { layoutVariant: 'heroGrid' }],
        ['filmCards', genres, { layoutVariant: 'filmCards', layoutSettings: { filmCards: cards } }],
        ['artist cards', music, { musicMode: { enabled: true, displayStyle: 'artist-cards' } }],
        ['parallax', films(60), { animationType: 'parallaxDepth' }],
    ])('%s: no new posters until it is on again', (_name, media, wallartMode) => {
        createPage({ media, wallartMode });
        start();
        // Everything that was on screen: by chance the last picture can be the first one again
        const run = () => {
            const seen = new Set();
            for (let i = 0; i < 60; i++) {
                jest.advanceTimersByTime(20000);
                for (let j = 0; j < 20; j++) frame();
                seen.add(win.document.body.innerHTML);
            }
            return seen;
        };
        run();
        win.__posterramaPoweredOff = true;
        const html = win.document.body.innerHTML;
        const loaded = images.length;
        expect([...run()]).toEqual([html]);
        expect(images).toHaveLength(loaded);

        win.__posterramaPoweredOff = false;
        expect(run().size).toBeGreaterThan(1);
    });
});
