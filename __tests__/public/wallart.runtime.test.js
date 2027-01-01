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
    win.eval(read('pictures.js'));
    win.eval(read('changes.js'));
    [
        'parallax-scrolling',
        'wall-shows',
        'colour-shows',
        'poster-change',
        'cards',
        'film-cards',
        'artist-cards',
        'wallart-display',
    ].forEach(name => win.eval(read(`wallart/${name}.js`)));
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
        const reported = new Set();
        for (let hour = 0; hour < 4; hour++) {
            expect(win.__posterramaCurrentMediaId).toMatch(/^plex-f\d+$/);
            reported.add(win.__posterramaCurrentMediaId);
            jest.advanceTimersByTime(60 * 60 * 1000);
        }
        if (wallartMode.layoutVariant) expect(reported.size).toBeGreaterThan(1);
    });

    test('films with the same title are two films, one film in two libraries is not', () => {
        // Two libraries with eight titles, each of them made twice
        const media = ['a', 'b'].flatMap(library =>
            films(16).map(({ id, ...film }, i) => ({
                ...film,
                key: `${library}-${id}`,
                title: `Title ${i % 8}`,
                year: i < 8 ? 1974 : 2024,
            }))
        );
        createPage({ media, wallartMode: { layoutVariant: 'classic', density: 'low' } });
        win.innerWidth = 1200;
        win.innerHeight = 600;
        start();
        const shown = [...grid().children].map(tile => tile.dataset.posterId);
        // More tiles than titles, and room for every film once
        expect(shown.length).toBeGreaterThan(8);
        expect(shown.length).toBeLessThanOrEqual(16);
        expect(new Set(shown).size).toBe(shown.length);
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

// Images come from the server as long as it is there, and a replacement when it has none
let serverHasImages = true;
const withCore = options => {
    createPage(options);
    serverHasImages = true;
    win.fetch = jest.fn(async url =>
        String(url).startsWith('/image?')
            ? {
                  ok: true,
                  url: serverHasImages ? url : 'https://example.test/fallback-poster.png',
                  blob: async () => ({}),
              }
            : { ok: false, json: async () => ({}) }
    );
    win.eval(read('core.js'));
};
// Load every image the page asks for, for so many milliseconds
const loadFor = async ms => {
    for (let t = 0; t < ms; t += 100) {
        images.splice(0).forEach(img => img.onload && img.onload());
        await jest.advanceTimersByTimeAsync(100);
    }
};

describe('image sizes', () => {
    test('a tile gets a poster of its own size, a larger tile a larger one', async () => {
        withCore();
        let width = 194;
        Object.defineProperty(win.HTMLElement.prototype, 'offsetWidth', { get: () => width });
        start();
        jest.advanceTimersByTime(1100);
        images.splice(0);
        // One picture for a small tile, not a thumbnail before it
        const first = [...win.document.querySelectorAll('.wallart-poster-item img')];
        expect(first.length).toBeGreaterThan(20);
        first.forEach(img => expect(img.src).toMatch(/&width=\d+$/));

        // The wall itself must not change the same tile
        win.__posterramaPlayback.pause();
        width = 700;
        const tile = win.document.querySelector('.wallart-poster-item');
        win.animatePosterChange(tile, film(77), 'fade');
        await loadFor(2000);
        expect(tile.querySelector('img').getAttribute('src')).toBe(
            `${film(77).posterUrl}&width=720`
        );
        expect(tile.dataset.posterId).toBe('f77');
    });

    test('another poster on a card comes over the one before, which stays until then', async () => {
        withCore({
            media: films(40, { genres: ['Drama'] }),
            wallartMode: {
                layoutVariant: 'filmCards',
                layoutSettings: {
                    filmCards: { groupBy: 'genre', look: 'portrait', posterRotationSeconds: 5 },
                },
            },
        });
        start();
        const frame = win.document.querySelector('.tile .frame');
        const [before] = frame.children;
        while (frame.children.length < 2) {
            expect(now++).toBeLessThan(300);
            await loadFor(100);
        }
        const [below, above] = frame.children;
        expect(below).toBe(before);
        expect(above.classList.contains('on')).toBe(true);
        await loadFor(1500);
        expect([...frame.children]).toEqual([above]);
    });

    test('film cards never show the same film twice', async () => {
        withCore({
            media: films(10, { genres: ['Drama'] }),
            wallartMode: {
                layoutVariant: 'filmCards',
                layoutSettings: {
                    filmCards: { groupBy: 'genre', look: 'portrait', posterRotationSeconds: 5 },
                },
            },
        });
        win.innerWidth = 1920;
        win.innerHeight = 1080;
        start();
        const shown = () => [...win.document.querySelectorAll('.tile img.on')].map(img => img.alt);
        const first = shown();
        for (let i = 0; i < 6; i++) {
            await loadFor(5000);
            expect(new Set(shown()).size).toBe(6);
        }
        expect(shown()).not.toEqual(first);
    });

    test('film cards never show the same film twice when images load slowly', async () => {
        withCore({
            media: films(10, { genres: ['Drama'] }),
            wallartMode: {
                layoutVariant: 'filmCards',
                layoutSettings: {
                    filmCards: { groupBy: 'genre', look: 'portrait', posterRotationSeconds: 5 },
                },
            },
        });
        const { loadImage } = win.PosterramaCore;
        win.PosterramaCore.loadImage = async url => {
            await new Promise(resolve => win.setTimeout(resolve, 7000));
            return loadImage(url);
        };
        win.innerWidth = 1920;
        win.innerHeight = 1080;
        start();
        for (let i = 0; i < 60; i++) {
            await loadFor(1000);
            const shown = [...win.document.querySelectorAll('.tile img.on')];
            expect(new Set(shown.map(img => img.alt)).size).toBe(6);
        }
    });

    test('film cards ask for small posters and still show every film once', async () => {
        const media = films(7, { genres: ['Drama'], backgroundUrl: '/image?server=Plex&path=/b' });
        withCore({
            media,
            wallartMode: {
                layoutVariant: 'filmCards',
                layoutSettings: {
                    filmCards: { groupBy: 'genre', look: 'portrait', posterRotationSeconds: 5 },
                },
            },
        });
        win.innerWidth = 1920;
        win.innerHeight = 1080;
        start();
        const shown = () =>
            [...win.document.querySelectorAll('.tile img.on')].map(img => img.getAttribute('src'));
        expect(shown()).toHaveLength(6);
        shown().forEach(src => expect(src).toMatch(/&width=240$/));
        const missing = media.find(f => !shown().includes(`${f.posterUrl}&width=240`));

        await jest.advanceTimersByTimeAsync(1000);
        win.fetch.mockClear();
        await jest.advanceTimersByTimeAsync(6000);
        // Only the film that is not on screen yet can come next
        expect(win.fetch.mock.calls[0][0]).toBe(`${missing.posterUrl}&width=240`);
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

    const heroWall = (density, width, height) => {
        createPage({
            media: films(150),
            wallartMode: { layoutVariant: 'heroGrid', density },
        });
        size(width, height);
        start();
        return tiles();
    };

    test.each([
        [1920, 1080],
        [1440, 900],
        [1024, 768],
        [3440, 1440],
        [1080, 1920],
        [390, 844],
    ])('one large: every density has more posters than the one before at %ix%i', (w, h) => {
        const counts = ['low', 'medium', 'high', 'ludicrous'].map(
            density => heroWall(density, w, h).length
        );
        expect(counts).toEqual([...new Set(counts)].sort((a, b) => a - b));
    });

    test.each(['low', 'medium', 'high'])(
        'one large: the large poster has the shape of a poster on an upright screen, %s',
        density => {
            [
                [1080, 1920],
                [390, 844],
            ].forEach(([width, height]) => {
                const [large] = heroWall(density, width, height);
                const [from, to] = large.style.gridRow.split('/').map(Number);
                expect(to - from).toBe(Number(large.style.gridColumn.split('span')[1]));
            });
        }
    );

    test('few posters: hardly anything is cut off at the bottom of a wide screen', () => {
        createPage();
        size(1920, 1080);
        const { actualPosterWidth: w, actualPosterHeight: h } =
            win.PosterramaWallart.calculateLayout('low');
        expect(1 - h / (w * 1.5)).toBeLessThan(0.05);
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

    test.each(['scanline', 'ripple', 'staggered'])(
        '%s goes over the wall and leaves the large poster alone',
        animationType => {
            createPage({
                media: films(200),
                wallartMode: {
                    layoutVariant: 'heroGrid',
                    animationType,
                    layoutSettings: { heroGrid: { heroRotationMinutes: 600 } },
                },
            });
            size(1920, 1080);
            const bursts = [[]];
            win.animatePosterChange = el => bursts.at(-1).push(el);
            start();
            jest.advanceTimersByTime(1100);
            const place = el => [parseInt(el.style.gridRow) - 1, parseInt(el.style.gridColumn) - 1];
            const seen = new Set();
            for (let i = 0; i < 40; i++) {
                jest.advanceTimersByTime(8000);
                const burst = bursts.at(-1);
                if (!burst.length) continue;
                bursts.push([]);
                const places = burst.map(place);
                places.forEach(([row, column]) => seen.add(`${row}/${column}`));
                burst.forEach(el => expect(el.dataset.hero).toBeUndefined());
                if (animationType === 'scanline') {
                    // One row, from one side to the other
                    expect(new Set(places.map(([row]) => row)).size).toBe(1);
                    const columns = places.map(([, column]) => column);
                    const sorted = [...columns].sort((a, b) => a - b);
                    expect([sorted, [...sorted].reverse()]).toContainEqual(columns);
                }
                if (animationType === 'staggered') {
                    // Along the diagonals. The random part of the delay is less than two of them.
                    const diagonals = places.map(([row, column]) => row + column);
                    diagonals.forEach((d, k) =>
                        expect(d).toBeGreaterThan(Math.max(0, ...diagonals.slice(0, k)) - 2)
                    );
                }
            }
            if (animationType === 'scanline') expect(seen.size).toBe(tiles().length - 1);
        }
    );

    test('a single poster still fills the grid', () => {
        createPage({ media: films(1), wallartMode: { layoutVariant: 'classic' } });
        size(1920, 1080);
        start();
        expect(tiles().length).toBeGreaterThan(10);
    });
});

describe('order of the music wall', () => {
    const albums = count => films(count, { type: 'music', artist: 'Artist' });
    const wall = (media, layoutVariant = 'classic') => {
        createPage({ media, wallartMode: { layoutVariant, musicMode: { enabled: true } } });
        win.innerWidth = 1920;
        win.innerHeight = 1080;
        start();
        return [...win.document.querySelectorAll('.wallart-poster-item')].map(
            tile => tile.dataset.posterId
        );
    };

    test('the covers follow the order of the server, then the rest of it, and start again', () => {
        const media = albums(60);
        const order = media.map(album => album.id);
        const shown = wall(media);
        expect(shown.length).toBeLessThan(50);
        expect(shown).toEqual(order.slice(0, shown.length));

        const next = [];
        win.animatePosterChange = (_el, album) => next.push(album.id);
        for (let i = 0; next.length < 200 && i < 2000; i++) jest.advanceTimersByTime(5000);
        expect(next.slice(0, 60 - shown.length)).toEqual(order.slice(shown.length));
        // They come round again, and not only the first few. An album that is still on the wall
        // is passed over.
        expect(new Set(next.slice(60)).size).toBeGreaterThan(50);
    });

    test('the newest album gets the large cover', () => {
        const [large] = wall(albums(60), 'heroGrid');
        expect(large).toBe('f0');
        expect(win.document.querySelector('[data-hero]').dataset.posterId).toBe('f0');
    });

    test('a refresh does not go back to the beginning, unless there is something new', () => {
        const media = albums(200);
        const shown = wall([...media]);
        const next = [];
        win.animatePosterChange = (_el, album) => next.push(album.id);
        const more = count => {
            next.length = 0;
            while (next.length < count) jest.advanceTimersByTime(5000);
        };
        win.PosterramaWallart.updateMediaQueue([...media]);
        more(1);
        expect(next[0]).toBe(media[shown.length].id);

        win.PosterramaWallart.updateMediaQueue([{ ...media[0], id: 'new' }, ...media]);
        more(1);
        expect(next[0]).toBe('new');
    });

    test('a small library is repeated without equal covers next to each other', () => {
        const ids = wall(albums(16));
        const { columns } = win.PosterramaWallart.calculateLayout('medium');
        expect(ids.length).toBeGreaterThan(30);
        ids.forEach((id, i) => {
            if ((i + 1) % columns) expect(id).not.toBe(ids[i + 1]);
            expect(id).not.toBe(ids[i + columns]);
        });
    });
});

describe('poster replacement', () => {
    function tile() {
        const el = win.document.createElement('div');
        el.innerHTML = '<img src="/old">';
        win.document.body.appendChild(el);
        return el;
    }

    test('the old poster stays until the new one has loaded', async () => {
        createPage();
        const el = tile();
        images.length = 0;
        win.animatePosterChange(el, film(1), 'fade');
        jest.advanceTimersByTime(5000);
        expect(el.querySelector('img').getAttribute('src')).toBe('/old');

        images[0].onload();
        await jest.advanceTimersByTimeAsync(5000);
        expect(el.querySelector('img').getAttribute('src')).toBe(film(1).posterUrl);
    });

    test('a late image does not overwrite a newer one', async () => {
        createPage();
        const el = tile();
        images.length = 0;
        win.animatePosterChange(el, film(1), 'fade');
        win.animatePosterChange(el, film(2), 'fade');
        images[1].onload();
        images[0].onload();
        await jest.advanceTimersByTimeAsync(5000);
        expect(el.querySelector('img').getAttribute('src')).toBe(film(2).posterUrl);
    });

    const effects = [
        'fade',
        'crossfade',
        'slideleft',
        'slideup',
        'slide-fade',
        'zoom',
        'flip',
        'parallax',
        'neonpulse',
        'chromaticshift',
        'mosaicshatter',
        'staggered',
        'ripple',
        'scanline',
        'lamp',
        'sweep',
        'slats',
        'flap',
        'depth',
        'vinyl-spin',
        'something unknown',
    ];

    test.each(effects)('%s: never empty, and nothing stays behind', async effect => {
        createPage();
        const el = tile();
        const img = el.querySelector('img');
        images.length = 0;
        win.animatePosterChange(el, film(5), effect);
        images[0].onload();
        await jest.advanceTimersByTimeAsync(10);
        const layer = el.querySelector('.poster-change');
        // The lamp only hangs the new one when it is dark
        const one = /neon|mosaic|lamp|slats/.test(effect) ? /\/old/ : /path=\/p5/;
        expect(layer.innerHTML).toMatch(one);
        expect(img.getAttribute('src')).toBe('/old');

        await jest.advanceTimersByTimeAsync(5000);
        expect(img.getAttribute('src')).toBe(film(5).posterUrl);
        expect(el.children).toHaveLength(1);
        expect(el.style.zIndex).toBe('');
    });

    test('a next change ends the one that is still going on', async () => {
        createPage();
        const el = tile();
        for (const id of [5, 6]) {
            images.length = 0;
            win.animatePosterChange(el, film(id), 'flip');
            images[0].onload();
            await jest.advanceTimersByTimeAsync(300);
            expect(el.querySelectorAll('.poster-change')).toHaveLength(1);
        }
        await jest.advanceTimersByTimeAsync(5000);
        expect(el.querySelector('img').getAttribute('src')).toBe(film(6).posterUrl);
        expect(el.children).toHaveLength(1);
    });

    describe('while the server has no images', () => {
        const pictures = selector =>
            [...win.document.querySelectorAll(selector)].map(img => img.getAttribute('src'));

        test.each(['classic', 'heroGrid'])(
            'the %s wall keeps its posters, and changes them again later',
            async layoutVariant => {
                withCore({
                    media: films(90),
                    wallartMode: {
                        layoutVariant,
                        refreshRate: 10,
                        layoutSettings: { heroGrid: { heroRotationMinutes: 1 } },
                    },
                });
                start();
                await loadFor(1000);
                const shown = () => pictures('.wallart-poster-item img');
                const ids = () =>
                    [...win.document.querySelectorAll('.wallart-poster-item')].map(
                        tile => tile.dataset.posterId
                    );
                const before = [shown(), ids()];
                serverHasImages = false;
                await loadFor(150 * 1000);
                expect([shown(), ids()]).toEqual(before);
                // What the administration is told is what is on the wall
                expect(win.__wallartCurrentPosters.map(poster => poster.id)).toEqual(before[1]);
                if (layoutVariant === 'heroGrid')
                    expect(win.__posterramaCurrentMediaId).toBe(before[1][0]);

                serverHasImages = true;
                await loadFor(70 * 1000);
                expect(shown()).not.toEqual(before[0]);
                if (layoutVariant === 'heroGrid')
                    expect(win.__posterramaCurrentMediaId).not.toBe(before[1][0]);
            }
        );

        test.each([
            ['film', '.film-card img', { layoutVariant: 'filmCards' }],
            [
                'artist',
                '.artist-card img',
                { musicMode: { enabled: true, displayStyle: 'artist-cards' } },
            ],
        ])('%s cards keep their posters and background', async (_name, selector, wallartMode) => {
            withCore({
                media: films(40, {
                    type: wallartMode.musicMode ? 'music' : 'movie',
                    genres: ['Drama'],
                    artist: 'Artist',
                    backgroundUrl: '/image?server=Plex&path=/b',
                }),
                wallartMode: {
                    ...wallartMode,
                    layoutSettings: {
                        filmCards: { groupBy: 'genre', look: 'cover', cardRotationSeconds: 3600 },
                    },
                },
            });
            win.appConfig.wallartMode.musicMode &&= {
                ...win.appConfig.wallartMode.musicMode,
                artistRotationSeconds: 3600,
            };
            start();
            await loadFor(1000);
            const before = pictures(selector);
            serverHasImages = false;
            await loadFor(40 * 1000);
            expect(pictures(selector)).toEqual(before);
            serverHasImages = true;
            await loadFor(20 * 1000);
            expect(pictures(selector)).not.toEqual(before);
        });

        test.each([
            ['film', '.film-card', { layoutVariant: 'filmCards' }],
            [
                'artist',
                '.artist-card',
                { musicMode: { enabled: true, displayStyle: 'artist-cards' } },
            ],
        ])('no new %s card comes without pictures', async (_name, selector, mode) => {
            withCore({
                media: films(40).map((f, i) => ({
                    ...f,
                    type: mode.musicMode ? 'music' : 'movie',
                    genres: [`Genre ${i % 5}`],
                    artist: `Artist ${i % 5}`,
                })),
                wallartMode: { ...mode, layoutSettings: { filmCards: { groupBy: 'genre' } } },
            });
            start();
            await loadFor(1000);
            const card = win.document.querySelector(selector);
            serverHasImages = false;
            await loadFor(150 * 1000);
            expect(win.document.querySelector(selector)).toBe(card);
            serverHasImages = true;
            await loadFor(61 * 1000);
            expect(win.document.querySelectorAll(selector)).toHaveLength(1);
            expect(win.document.querySelector(selector)).not.toBe(card);
        });

        test('scrolling with depth goes on with the posters it has', async () => {
            withCore({
                media: films(150),
                wallartMode: { animationType: 'parallaxDepth', parallaxDepth: { layerCount: 1 } },
            });
            start();
            const shown = () => pictures('.parallax-poster img').sort();
            const scroll = async () => {
                // A row that goes on from below the screen
                layers()[0].firstElementChild.dispatchEvent(new win.Event('animationiteration'));
                await loadFor(500);
            };
            const before = shown();
            serverHasImages = false;
            await scroll();
            await scroll();
            expect(shown()).toEqual(before);
            serverHasImages = true;
            await scroll();
            expect(shown()).not.toEqual(before);
        });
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
            expect(win.document.querySelector('.film-card').textContent).toContain('3 films');
            win.__posterramaPlayback.next();
        }
    });

    test('an artist without a photo gets an album cover as background', async () => {
        withCore({
            media: films(3).map(f => ({ ...f, type: 'music', artist: 'Artist' })),
            wallartMode: {
                musicMode: {
                    enabled: true,
                    displayStyle: 'artist-cards',
                    artistCards: { look: 'showcase' },
                },
            },
        });
        start();
        await loadFor(1000);
        const background = win.document.querySelector('.artist-card .scene img');
        expect(background.getAttribute('src')).toContain('/image?server=Plex');
    });
});

describe('parallax depth', () => {
    const wallartMode = { animationType: 'parallaxDepth', parallaxDepth: { layerCount: 1 } };
    const rows = (layer = layers()[0]) => [...layer.querySelectorAll('.parallax-row')];
    const posters = layer => [...layer.querySelectorAll('img')].map(img => img.dataset.poster);

    test('works with a single layer and requests thumbnails', () => {
        withCore({ wallartMode });
        start();
        expect(layers()).toHaveLength(1);
        expect(layers()[0].innerHTML).not.toContain('NaN');
        expect(layers()[0].querySelector('img').getAttribute('src')).toMatch(/&width=\d+$/);
    });

    test('the density sets the size of the posters', () => {
        const widths = ['low', 'medium', 'high', 'ludicrous'].map(density => {
            createPage({ wallartMode: { ...wallartMode, density } });
            start();
            return parseInt(layers()[0].querySelector('.parallax-poster').style.width, 10);
        });
        expect(widths).toEqual([...new Set(widths)].sort((a, b) => b - a));
    });

    test('nearer layers have larger posters, with room in between', () => {
        createPage({ media: films(400), wallartMode: { ...wallartMode, parallaxDepth: {} } });
        start();
        expect(layers()).toHaveLength(3);
        const width = layer => parseInt(layer.querySelector('.parallax-poster').style.width, 10);
        const [back, middle, front] = layers().map(width);
        expect(back).toBeLessThan(middle);
        expect(middle).toBeLessThan(front);
        expect(posters(layers()[2]).length).toBeLessThan(posters(layers()[0]).length / 2);
        // The pattern goes on from the last row to the first one
        expect(rows(layers()[2]).length % 2).toBe(0);
        const all = layers().flatMap(posters);
        expect(new Set(all).size).toBe(all.length);
    });

    test('the rows follow each other without holes, and one that comes back has other posters', async () => {
        withCore({ media: films(400), wallartMode });
        start();
        const travel = -parseFloat(layers()[0].style.getPropertyValue('--travel'));
        const starts = rows().map(({ style }) => {
            const done = -parseFloat(style.animationDelay) / parseFloat(style.animationDuration);
            return parseFloat(style.top) - done * travel;
        });
        const height = parseFloat(rows()[0].style.height);
        starts.slice(1).forEach((y, i) => expect(y - starts[i]).toBeCloseTo(height, 0));
        // Together they cover the screen, with one spare row below it
        expect(rows().length * height).toBeGreaterThanOrEqual(win.innerHeight + 2 * height);

        const [first, second] = rows();
        const before = [posters(first), posters(second)];
        first.dispatchEvent(new win.Event('animationiteration'));
        await loadFor(1000);
        expect(posters(first)).not.toEqual(before[0]);
        expect(posters(second)).toEqual(before[1]);
    });

    test('stands still while paused', () => {
        createPage({ wallartMode });
        start();
        const isPaused = () => layers()[0].parentElement.classList.contains('is-paused');
        expect(isPaused()).toBe(false);
        win.__posterramaPlayback.pause();
        jest.advanceTimersByTime(300);
        expect(isPaused()).toBe(true);
        win.__posterramaPlayback.resume();
        jest.advanceTimersByTime(300);
        expect(isPaused()).toBe(false);
    });

    test('leaves the music wall and the film cards alone', () => {
        const music = films(60, { type: 'music', artist: 'Artist' });
        createPage({ media: music, wallartMode: { ...wallartMode, musicMode: { enabled: true } } });
        start();
        expect(layers()).toHaveLength(0);
        expect(win.document.querySelectorAll('.wallart-poster-item').length).toBeGreaterThan(20);

        createPage({
            media: films(20, { genres: ['Drama'] }),
            wallartMode: {
                ...wallartMode,
                layoutVariant: 'filmCards',
                layoutSettings: { filmCards: { groupBy: 'genre' } },
            },
        });
        start();
        expect(layers()).toHaveLength(0);
        expect(win.document.querySelectorAll('.film-card')).toHaveLength(1);
    });

    test('shows the regular grid with reduced motion', () => {
        createPage({ wallartMode, reducedMotion: true });
        start();
        expect(layers()).toHaveLength(0);
        expect(grid()).not.toBeNull();
    });
});

describe('what the whole wall does together', () => {
    const wall = (
        show,
        more = {},
        media = films(120, { backgroundUrl: '/wide', cast: ['Ann'] })
    ) => {
        withCore({
            media,
            wallartMode: {
                layoutVariant: 'classic',
                show,
                showMinutes: 1,
                refreshRate: 1,
                ...more,
            },
        });
        win.HTMLElement.prototype.animate = jest.fn();
        win.HTMLElement.prototype.getBoundingClientRect = () => ({
            left: 0,
            top: 0,
            width: 100,
            height: 150,
        });
        win.requestAnimationFrame = fn => win.setTimeout(fn, 16);
        start();
    };
    const show = () => win.document.querySelector('.wall-show');
    const shown = () =>
        [...win.document.querySelectorAll('.wallart-poster-item')].map(el => el.dataset.posterId);

    // Without a graphics chip, as here, the last two are a wave
    test.each(['wave', 'bigPicture', 'together', 'random', 'mosaic', 'rainbow'])(
        '%s comes by itself, gives the wall other posters, and leaves',
        async name => {
            wall(name);
            await loadFor(50 * 1000);
            expect(show()).toBeNull();
            let before = shown();
            for (let i = 0; i < 30 && !show(); i++) {
                before = shown();
                await loadFor(1000);
            }
            expect(show()).not.toBeNull();
            await loadFor(25 * 1000);
            expect(show()).toBeNull();
            const after = shown();
            expect(after.filter((id, i) => id !== before[i]).length).toBeGreaterThan(
                after.length / 2
            );
            expect(new Set(after).size).toBe(after.length);
            // What the administration is told is what is on the wall
            expect(win.__wallartCurrentPosters.map(poster => poster.id)).toEqual(after);
        }
    );

    test('the film that comes forward says why the others are around it', async () => {
        wall('together');
        for (let i = 0; i < 80 && !show(); i++) await loadFor(1000);
        await loadFor(500);
        expect(show().querySelector('.wall-why').textContent).toBe('With Ann');
        expect(show().querySelectorAll('.is-hero')).toHaveLength(1);
    });

    test('not by default, nor while the wall is paused or for music', async () => {
        wall('none');
        await loadFor(130 * 1000);
        expect(show()).toBeNull();

        wall('wave');
        win.__posterramaPlayback.pause();
        await loadFor(130 * 1000);
        expect(show()).toBeNull();

        wall('wave', { musicMode: { enabled: true } }, films(120, { type: 'music' }));
        await loadFor(130 * 1000);
        expect(show()).toBeNull();
    });

    test('a show ends when the wall stops', async () => {
        wall('wave');
        for (let i = 0; i < 80 && !show(); i++) await loadFor(1000);
        win.PosterramaWallart.stop();
        expect(show()).toBeNull();
        await loadFor(10 * 1000);
        expect(show()).toBeNull();
    });
});

describe('the shows that are about colour', () => {
    const FLOATS = 26; // Of one corner: see ATTRIBUTES in colour-shows.js
    let drawn, lost, asked, gl;

    /** A graphics chip that remembers what it has to draw, and posters that each have one colour */
    const wall = (show, count = 120) => {
        withCore({
            media: films(count),
            wallartMode: { layoutVariant: 'classic', show, showMinutes: 1, refreshRate: 1 },
        });
        drawn = [];
        lost = jest.fn();
        asked = [];
        gl = new Proxy(
            {
                bufferData: (_kind, data) =>
                    data instanceof win.Float32Array && drawn.push([...data]),
                getExtension: () => ({ loseContext: lost }),
                getParameter: () => 4096,
                getProgramParameter: () => true,
                isContextLost: () => false,
            },
            { get: (own, name) => own[name] ?? (/^[A-Z]/.test(String(name)) ? 1 : () => ({})) }
        );
        // Every film its own colour, from the number in its address; each fifth is grey
        const colorOf = image => {
            const n = Number(/f?(\d+)/.exec(decodeURIComponent(image?.src || '0'))?.[1]) || 0;
            if (n % 5 === 0) return [90, 90, 90];
            const part = k =>
                Math.max(0, Math.min(1, Math.abs(((((n * 37) % 360) / 60 + k) % 6) - 3) - 1));
            return [part(0), part(4), part(2)].map(v => Math.round(v * 255));
        };
        win.HTMLCanvasElement.prototype.getContext = function (kind) {
            asked.push(kind);
            if (kind === 'webgl') return gl;
            let color = [0, 0, 0];
            return {
                drawImage: image => (color = colorOf(image)),
                fillRect() {},
                getImageData: (_x, _y, w, h) => ({
                    width: w,
                    height: h,
                    data: Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) =>
                        i % 4 === 3 ? 255 : color[i % 4]
                    ),
                }),
            };
        };
        [win.Image.prototype, win.HTMLImageElement.prototype].forEach(proto => {
            Object.defineProperty(proto, 'naturalWidth', { configurable: true, get: () => 240 });
            Object.defineProperty(proto, 'naturalHeight', { configurable: true, get: () => 360 });
        });
        win.HTMLElement.prototype.animate = jest.fn();
        win.HTMLElement.prototype.getBoundingClientRect = function () {
            const at = [...win.document.querySelectorAll('.wallart-poster-item')].indexOf(this);
            return { left: (at % 8) * 100, top: Math.floor(at / 8) * 150, width: 100, height: 150 };
        };
        win.requestAnimationFrame = fn => win.setTimeout(() => fn(Date.now()), 16);
        [win.innerWidth, win.innerHeight] = [960, 540];
        start();
    };
    const show = () => win.document.querySelector('.wall-show');
    const untilShow = async () => {
        for (let i = 0; i < 90 && show()?.style.opacity !== '1'; i++) await loadFor(1000);
        expect(show().querySelector('canvas')).not.toBeNull();
    };
    const shown = () =>
        [...win.document.querySelectorAll('.wallart-poster-item')].map(el => el.dataset.posterId);
    /** Where the posters go: middle and size, and their colour */
    const goals = values =>
        Array.from({ length: values.length / FLOATS / 4 }, (_, i) => {
            const one = values.slice(i * 4 * FLOATS, (i * 4 + 1) * FLOATS);
            const [x, y, width, height] = one.slice(6, 10);
            return { x, y, width, height, leaves: one[21] === 2, tone: one.slice(22) };
        }).filter(one => !one.leaves);
    /** The part of the screen that they cover together */
    const covered = list => {
        const inside = (at, size, most) =>
            Math.min(most, at + size / 2) - Math.max(0, at - size / 2);
        return (
            list.reduce(
                (sum, { x, y, width, height }) =>
                    sum + inside(x, width, 960) * inside(y, height, 540),
                0
            ) /
            (960 * 540)
        );
    };

    test.each(['mosaic', 'rainbow'])(
        '%s fills the screen, gives the wall other posters and cleans up',
        async name => {
            wall(name);
            await untilShow();
            const before = shown();
            expect(covered(goals(drawn[0]))).toBeCloseTo(1, 2);
            await loadFor(30 * 1000);
            expect(show()).toBeNull();
            expect(lost).toHaveBeenCalledTimes(1);
            const after = shown();
            expect(after.filter((id, i) => id !== before[i]).length).toBeGreaterThan(
                after.length / 2
            );
            expect(new Set(after).size).toBe(after.length);
            expect(win.__wallartCurrentPosters.map(poster => poster.id)).toEqual(after);
        }
    );

    test('the mosaic is one sharp poster in the end, of a film from the library', async () => {
        wall('mosaic');
        await untilShow();
        const many = goals(drawn[0]);
        expect(many.length).toBeGreaterThan(1000);
        await loadFor(9000);
        const sharp = show().querySelector('.wall-sharp');
        expect(sharp.style.height).toBe('540px');
        expect(sharp.style.width).toBe('360px');
        expect(sharp.src).toMatch(/&width=360$/);
    });

    test('in the rainbow the colours follow each other, also with a small library', async () => {
        for (const count of [120, 45]) {
            wall('rainbow', count);
            await untilShow();
            const list = goals(drawn[0]);
            expect(new Set(list.map(({ x, y }) => `${x},${y}`)).size).toBe(list.length);
            const along = ({ x, y }) =>
                (x / 960) * 0.74 +
                (y / 540) * 0.26 +
                0.035 * Math.sin((x / 960) * 5 - (y / 540) * 3);
            list.sort((a, b) => along(a) - along(b));
            // From one to the next is never a leap in colour
            const leaps = list
                .slice(1)
                .map(({ tone }, i) => Math.hypot(...[0, 1, 2].map(n => tone[n] - list[i].tone[n])));
            expect(Math.max(...leaps)).toBeLessThan(0.7);
            const [first, last] = [list[0].tone, list.at(-1).tone];
            expect(first[0]).toBeGreaterThan(first[2]);
            expect(last[0]).toBeGreaterThan(last[1]);
            // Those without a colour of their own get more of it
            expect(new Set(list.map(({ tone }) => tone[3].toFixed(1)))).toEqual(
                new Set(['0.3', '0.8'])
            );
        }
    });

    test.each([
        ['is paused', () => win.__posterramaPlayback.pause()],
        ['stops', () => win.PosterramaWallart.stop()],
        ['gets another size', () => win.dispatchEvent(new win.Event('resize'))],
    ])('a show is gone at once when the wall %s', async (_name, act) => {
        wall('rainbow');
        await untilShow();
        act();
        await loadFor(1100);
        expect(show()).toBeNull();
        expect(lost).toHaveBeenCalledTimes(1);
    });

    test('a page without a graphics chip shows a wave', async () => {
        wall('mosaic');
        gl = null;
        for (let i = 0; i < 90 && !show()?.querySelector('.wall-card'); i++) await loadFor(1000);
        expect(asked).toContain('webgl');
        expect(show().querySelector('canvas')).toBeNull();
        expect(show().querySelector('.wall-card')).not.toBeNull();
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

    test.each(Object.keys(cases))('%s rotate, pause, skip ahead and stop', async name => {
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

        await loadFor(90 * 1000);
        expect(card()).not.toBe(second);

        win.PosterramaWallart.stop();
        expect(jest.getTimerCount()).toBe(0);
    });
});

test.each([
    ['cards by genre when no film is in a collection', {}, 'Genre 1'],
    ['cards by collection when there are', { collections: [{ name: 'Set 1' }] }, 'Set 1'],
])('film cards by collection: %s', (_name, more, name) => {
    const media = films(12).map(film => ({ ...film, genres: ['Genre 1'], ...more }));
    const layoutSettings = { filmCards: { groupBy: 'collection' } };
    createPage({ media, wallartMode: { layoutVariant: 'filmCards', layoutSettings } });
    start();
    expect(win.document.querySelector('.film-card').textContent).toContain(name);
});

describe('the looks of a card', () => {
    const wall = (media, look = 'showcase', more = {}) => {
        createPage({
            media,
            wallartMode: {
                layoutVariant: 'filmCards',
                layoutSettings: { filmCards: { groupBy: 'genre', look, ...more } },
            },
        });
        win.innerWidth = 1920;
        win.innerHeight = 1080;
        start();
        return win.document.querySelector('.film-card');
    };
    const drama = (count, more) =>
        films(count, { genres: ['Drama'], backgroundUrl: '/wide', ...more });
    const posters = card => [...card.querySelectorAll('.tile')].map(tile => tile.dataset.poster);

    test('games are called games', () => {
        const text = list => wall(list, 'portrait', { minGroupSize: 1 }).textContent;
        expect(text(drama(3, { type: 'game' }))).toContain('3 games');
        expect(text(drama(1, { type: 'game' }))).toContain('1 game');
        expect(text(drama(3))).toContain('3 films');
        expect(text([...drama(3, { type: 'game' }), ...drama(1)])).toContain('4 films');
    });

    test.each(['showcase', 'portrait', 'gallery', 'cover'])('%s', async look => {
        const card = wall(drama(9), look);
        expect(card.classList.contains(`look-${look}`)).toBe(true);
        expect(card.querySelector('.kind').textContent).toContain('Genre');
        expect(card.querySelector('.name').textContent.toLowerCase()).toBe('drama');
        await loadFor(8000);
        expect(card.classList.contains('in')).toBe(true);
        win.PosterramaWallart.stop();
        expect(jest.getTimerCount()).toBe(0);
    });

    test.each([
        ['classic', 'portrait'],
        ['cinema', 'showcase'],
        ['something', 'showcase'],
    ])('who had chosen %s sees %s', (stored, look) => {
        expect(wall(drama(3), stored).classList.contains(`look-${look}`)).toBe(true);
    });

    test('a film that is in two libraries is there once', () => {
        const card = wall([...drama(3), ...drama(3)]);
        expect(posters(card)).toHaveLength(3);
        expect(card.textContent).toContain('3 films');
    });

    test('every film gets its turn in the light, also those that wait outside the row', async () => {
        const settings = { cardRotationSeconds: 300, posterRotationSeconds: 5 };
        const card = wall(drama(10), 'showcase', settings);
        win.PosterramaCore = { ...win.PosterramaCore, loadImage: async () => ({}) };
        const seen = new Set();
        const rows = new Set();
        for (let i = 0; i < 10; i++) {
            await loadFor(5000);
            seen.add(card.querySelector('.tile.on img.on').alt);
            rows.add(posters(card).join());
        }
        expect(seen.size).toBe(10);
        expect(rows.size).toBeGreaterThan(1);
        expect(card.querySelectorAll('.tile')).toHaveLength(8);
    });

    test('a gallery with few films stands still, one with many passes', () => {
        const strip = count => wall(drama(count), 'gallery').querySelector('.strip');
        expect(strip(3).classList.contains('is-still')).toBe(true);
        expect(strip(3).children).toHaveLength(3);
        expect(strip(8).classList.contains('is-still')).toBe(false);
        expect(strip(8).children.length).toBeGreaterThan(8);
    });

    test('a long name gets smaller letters', () => {
        const size = name => {
            const el = wall(films(3, { genres: [name] })).querySelector('.name');
            return Number(el.style.getPropertyValue('--fit'));
        };
        expect(size('Bo Lindqvist')).toBe(9);
        expect(size('The Collected Films Of Marta Oyelaran-Featherstonehaugh')).toBeLessThan(4);
    });

    test('the next card comes in over the one before, which then leaves', async () => {
        const media = films(30).map((f, i) => ({ ...f, genres: [`Genre ${i % 5}`] }));
        wall(media, 'showcase', { cardRotationSeconds: 300, posterRotationSeconds: 120 });
        win.__posterramaPlayback.next();
        expect(win.document.querySelectorAll('.poster-card')).toHaveLength(2);
        expect(win.document.querySelectorAll('.film-card')).toHaveLength(1);
        await loadFor(9000);
        expect(win.document.querySelectorAll('.poster-card')).toHaveLength(1);
        win.PosterramaWallart.stop();
        expect(jest.getTimerCount()).toBe(0);
    });

    test.each([
        [
            '.film-card',
            { genres: ['Drama'] },
            look => ({
                layoutVariant: 'filmCards',
                layoutSettings: { filmCards: { groupBy: 'genre', look } },
            }),
        ],
        [
            '.artist-card',
            { type: 'music', artist: 'Artist' },
            look => ({
                musicMode: { enabled: true, displayStyle: 'artist-cards', artistCards: { look } },
            }),
        ],
    ])('%s takes over another look while it runs', (selector, more, settings) => {
        createPage({ media: films(6, more), wallartMode: settings('gallery') });
        start();
        const has = look =>
            win.document
                .querySelector(`#wallart-grid ${selector}`)
                .classList.contains(`look-${look}`);
        expect(has('gallery')).toBe(true);
        win.appConfig = { wallartMode: { ...win.appConfig.wallartMode, ...settings('cover') } };
        win.dispatchEvent(
            new win.CustomEvent('settingsUpdated', { detail: { settings: win.appConfig } })
        );
        jest.advanceTimersByTime(3000);
        expect(has('cover')).toBe(true);
    });
});

describe('settings that change while the wall is running', () => {
    const music = films(40).map((f, i) => ({ ...f, type: 'music', artist: `Artist ${i % 2}` }));
    const change = musicMode => {
        win.appConfig = {
            wallartMode: {
                ...win.appConfig.wallartMode,
                musicMode: { ...win.appConfig.wallartMode.musicMode, ...musicMode },
            },
        };
        const detail = { settings: win.appConfig };
        win.dispatchEvent(new win.CustomEvent('settingsUpdated', { detail }));
        jest.advanceTimersByTime(200);
    };
    const run = musicMode => {
        createPage({
            media: [...music],
            wallartMode: {
                layoutVariant: 'classic',
                musicMode: { enabled: true, minRating: 0, sortMode: 'random', ...musicMode },
            },
        });
        win.fetchMedia = jest.fn(async () => {
            win.mediaQueue = music.slice(0, 5);
            return true;
        });
        start();
    };

    test('cards of another kind ask for another list, another look does not', async () => {
        createPage({
            media: films(6, { genres: ['Drama'] }),
            wallartMode: {
                layoutVariant: 'filmCards',
                layoutSettings: { filmCards: { groupBy: 'genre', look: 'portrait' } },
            },
        });
        win.fetchMedia = jest.fn(async () => {
            win.mediaQueue = films(6, { cast: [{ name: 'Actor 1' }] });
            return true;
        });
        start();
        const filmCards = more => {
            const own = { groupBy: 'genre', look: 'portrait', ...more };
            const wallartMode = {
                ...win.appConfig.wallartMode,
                layoutSettings: { filmCards: own },
            };
            win.appConfig = { wallartMode };
            win.dispatchEvent(
                new win.CustomEvent('settingsUpdated', { detail: { settings: win.appConfig } })
            );
        };
        filmCards({ look: 'cover' });
        await jest.advanceTimersByTimeAsync(1000);
        expect(win.fetchMedia).not.toHaveBeenCalled();
        expect(win.document.querySelector('#wallart-grid .look-cover')).not.toBeNull();
        filmCards({ look: 'cover', groupBy: 'actor' });
        await jest.advanceTimersByTimeAsync(1000);
        expect(win.fetchMedia).toHaveBeenCalledTimes(1);
    });

    test('a server without titles is asked now and then, not over and over', async () => {
        createPage({ media: [], wallartMode: { layoutVariant: 'classic' } });
        win.fetchMedia = jest.fn(async () => true);
        start();
        await jest.advanceTimersByTimeAsync(5000);
        expect(win.fetchMedia.mock.calls.length).toBeGreaterThan(1);
        expect(win.fetchMedia.mock.calls.length).toBeLessThan(10);
    });

    test('artist cards get other times', async () => {
        run({
            displayStyle: 'artist-cards',
            artistRotationSeconds: 600,
            albumRotationSeconds: 600,
        });
        const card = () => win.document.querySelector('#wallart-grid .artist-card');
        change({ artistRotationSeconds: 10 });
        const first = card();
        await loadFor(11000);
        expect(card()).not.toBe(first);

        change({ artistRotationSeconds: 600, albumRotationSeconds: 5 });
        win.PosterramaCore = { ...win.PosterramaCore, loadImage: async () => ({}) };
        await loadFor(100);
        const shown = () => card().querySelector('.big .on > img').getAttribute('src');
        const cover = shown();
        await loadFor(12000);
        expect(shown()).not.toBe(cover);
        expect(win.fetchMedia).not.toHaveBeenCalled();
    });

    test.each([
        [true, 'There is nothing to show with these settings'],
        [false, undefined],
    ])('albums that all fall away, in the preview: %s', async (preview, text) => {
        run({ displayStyle: 'covers-only' });
        const leaveWithoutMedia = jest.fn(); // Which does nothing in the preview
        win.PosterramaCore = {
            ...win.PosterramaCore,
            isPreviewMode: () => preview,
            leaveWithoutMedia,
        };
        const some = win.fetchMedia;
        win.fetchMedia = jest.fn(async () => false);
        change({ minRating: 9 });
        await jest.advanceTimersByTimeAsync(2000);
        const line = () => win.document.getElementById('wallart-empty')?.textContent;
        expect(line()).toBe(text);
        expect(leaveWithoutMedia).toHaveBeenCalled();

        win.fetchMedia = some;
        change({ minRating: 0 });
        await jest.advanceTimersByTimeAsync(2000);
        expect(line()).toBeUndefined();
        expect(win.document.querySelectorAll('.wallart-poster-item').length).toBeGreaterThan(20);
    });

    test('a wall that started without albums has them right after a change', async () => {
        const musicMode = { enabled: true, minRating: 9 };
        createPage({ media: [], wallartMode: { layoutVariant: 'classic', musicMode } });
        win.fetchMedia = jest.fn(async () => false);
        win.wallartConfig = win.appConfig.wallartMode;
        start();
        await jest.advanceTimersByTimeAsync(20 * 60 * 1000);
        win.fetchMedia = jest.fn(async () => {
            win.mediaQueue = music.slice(0, 5);
            return true;
        });
        change({ minRating: 0 });
        await jest.advanceTimersByTimeAsync(1500);
        expect(win.document.querySelectorAll('.wallart-poster-item').length).toBeGreaterThan(20);
    });

    test.each([
        { minRating: 9 },
        { sortMode: 'recent' },
        { sortWeights: { recent: 100, popular: 0, random: 0 } },
    ])('the wall asks for other albums after %j', async setting => {
        run({ displayStyle: 'covers-only' });
        change({ density: 'medium' });
        expect(win.fetchMedia).not.toHaveBeenCalled();
        change(setting);
        await jest.advanceTimersByTimeAsync(2000);
        expect(win.fetchMedia).toHaveBeenCalled();
        const shown = [...win.document.querySelectorAll('#wallart-grid .wallart-poster-item')];
        expect(shown.length).toBeGreaterThan(20);
        expect(new Set(shown.map(tile => tile.dataset.posterId)).size).toBe(5);

        // The same settings again
        win.fetchMedia.mockClear();
        change({});
        await jest.advanceTimersByTimeAsync(2000);
        expect(win.fetchMedia).not.toHaveBeenCalled();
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
    ])('%s: no new posters until it is on again', async (_name, media, wallartMode) => {
        createPage({ media, wallartMode });
        start();
        // Everything that was on screen: by chance the last picture can be the first one again
        const run = async () => {
            const seen = new Set();
            for (let i = 0; i < 30; i++) {
                jest.advanceTimersByTime(18000);
                await loadFor(2000);
                for (let j = 0; j < 20; j++) frame();
                // As the browser does when a row has left the screen; not while it stands still
                win.document
                    .querySelector(':not(.is-paused) > .parallax-layer > .parallax-row')
                    ?.dispatchEvent(new win.Event('animationiteration'));
                await loadFor(100);
                seen.add(win.document.body.innerHTML);
            }
            return seen;
        };
        await run();
        win.__posterramaPoweredOff = true;
        await loadFor(3000); // Whatever was still changing
        const html = win.document.body.innerHTML;
        const load = jest.fn();
        const { Image } = win;
        win.Image = class extends Image {
            constructor() {
                super();
                load();
            }
        };
        expect([...(await run())]).toEqual([html]);
        expect(load).not.toHaveBeenCalled();

        win.__posterramaPoweredOff = false;
        expect((await run()).size).toBeGreaterThan(1);
    });
});

describe('a wall that goes on past the edges', () => {
    const equal = { layoutVariant: 'classic', runOff: true };
    const tiles = () => [...win.document.querySelectorAll('.wallart-poster-item')];
    const size = (width, height) => {
        Object.defineProperty(win, 'innerWidth', { value: width, configurable: true });
        Object.defineProperty(win, 'innerHeight', { value: height, configurable: true });
    };
    const sizes = [
        [1920, 1080],
        [3440, 1440],
        [1080, 1920],
        [390, 844],
    ];
    const all = sizes.flatMap(size =>
        ['low', 'medium', 'high', 'ludicrous'].map(density => [...size, density])
    );

    test.each(all)('%sx%s with %s: whole posters, cut off at every side', (w, h, density) => {
        createPage({ wallartMode: { ...equal, density } });
        size(w, h);
        const l = win.PosterramaWallart.calculateLayout(density, { ...equal, density });
        expect(l.actualPosterHeight / l.actualPosterWidth).toBeCloseTo(1.5, 5);
        expect(-l.gridLeft / l.actualPosterWidth).toBeCloseTo(0.5, 5);
        expect(l.gridLeft + l.columns * l.actualPosterWidth - w).toBeCloseTo(-l.gridLeft, 5);
        const above = -l.gridTop / l.actualPosterHeight;
        expect(above).toBeGreaterThan(0.19);
        expect(above).toBeLessThan(0.71);
        expect(l.gridTop + l.rows * l.actualPosterHeight - h).toBeCloseTo(-l.gridTop, 5);
        expect(l.posterCount).toBe(l.columns * l.rows);
    });

    test('only a wall of equal posters does it', () => {
        createPage();
        size(1920, 1080);
        const left = more =>
            win.PosterramaWallart.calculateLayout('high', { ...equal, ...more }).gridLeft;
        expect(left({})).toBeLessThan(0);
        expect(left({ runOff: false })).toBe(0);
        for (const layoutVariant of ['heroGrid', 'filmCards', 'reveal', 'rainbow', 'round'])
            expect(left({ layoutVariant })).toBe(0);
        expect(left({ musicMode: { enabled: true, displayStyle: 'artist-cards' } })).toBe(0);
    });

    test('the setting builds the wall again', () => {
        createPage({ media: films(200), wallartMode: { ...equal, runOff: false } });
        size(1920, 1080);
        start();
        const before = tiles().length;
        win.appConfig = { wallartMode: { ...win.appConfig.wallartMode, runOff: true } };
        win.dispatchEvent(
            new win.CustomEvent('settingsUpdated', { detail: { settings: win.appConfig } })
        );
        jest.advanceTimersByTime(3000);
        expect(tiles().length).toBeGreaterThan(before);
    });
});
