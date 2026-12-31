/**
 * The walls that move as one whole. When they are ready, that they start with little, and that
 * nothing of them stays behind.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const read = file => fs.readFileSync(path.join(__dirname, '../../public', file), 'utf8');
const film = i => ({
    key: `plex-${i}`,
    title: `Orbit ${i}`,
    type: 'movie',
    year: 2016,
    genres: ['Drama', 'War'],
    posterUrl: `/image?server=Plex&path=/p${i}`,
    backgroundUrl: `/image?server=Plex&path=/b${i}`,
    clearLogoUrl: `/image?server=Plex&path=/l${i}`,
});
const films = count => Array.from({ length: count }, (_, i) => film(i));
const later = ms => jest.advanceTimersByTimeAsync(ms);

let win, surface, asked, now;
const wishes = more => ({
    container: win.document.getElementById('wallart-grid'),
    mediaQueue: films(400),
    rate: () => 4,
    onReady: jest.fn(),
    onFilm: jest.fn(),
    ...more,
});
const stage = () => win.document.querySelector('.wall-design');

function open({ width = 1920, height = 1080, isAble = true } = {}) {
    win = new JSDOM('<!DOCTYPE html><body><div id="wallart-grid"></div></body>', {
        runScripts: 'outside-only',
        url: 'https://example.test/wallart',
    }).window;
    ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'].forEach(name => {
        win[name] = (...args) => global[name](...args);
    });
    now = 1000;
    win.performance.now = () => now;
    win.requestAnimationFrame = fn => global.setTimeout(() => fn((now += 100)), 100);
    win.cancelAnimationFrame = id => global.clearTimeout(id);
    win.innerWidth = width;
    win.innerHeight = height;
    win.console = { log() {}, warn: jest.fn(), error() {}, debug() {}, info() {} };
    win.HTMLCanvasElement.prototype.getContext = () => null;
    win.Element.prototype.animate = () => ({ finished: Promise.resolve(), cancel() {} });
    win.Image = function () {
        const img = win.document.createElement('img');
        Object.defineProperty(img, 'src', {
            get: () => img.getAttribute('src') || '',
            set: value => {
                img.setAttribute('src', value);
                global.setTimeout(() => img.dispatchEvent(new win.Event('load')), 20);
            },
        });
        for (const side of ['naturalWidth', 'naturalHeight'])
            Object.defineProperty(img, side, { get: () => 1000 });
        img.decode = async () => {};
        return img;
    };
    win.fetch = async url => ({
        ok: true,
        status: 200,
        url: String(url),
        headers: { get: () => null },
        blob: async () => ({}),
    });
    win.eval(read('core.js'));
    win.eval(read('pictures.js'));
    asked = [];
    win.WallSurface = {
        isAble: () => isAble,
        create: options =>
            (surface = {
                options,
                canvas: win.document.createElement('canvas'),
                isLost: false,
                layers: new Set(),
                drawn: [],
                load: jest.fn(async layer => surface.layers.add(layer)),
                take() {},
                keepUp() {},
                draw: posters => (surface.drawn = posters),
                free: jest.fn(),
            }),
        read: async url => {
            asked.push(url);
            await new Promise(resolve => global.setTimeout(resolve, 20));
            return { width: 240, height: 360, close: jest.fn() };
        },
    };
    win.eval(read('wallart/designs.js'));
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
    win?.WallDesigns.stop();
    jest.useRealTimers();
    win?.close();
});

test('without a graphics chip, films or a known name there is no design', () => {
    open({ isAble: false });
    const start = more => win.WallDesigns.initialize(wishes(more));
    expect(start({ name: 'rainbow' })).toBe(false);
    expect(start({ name: 'round' })).toBe(false);
    expect(start({ name: 'reveal' })).toBe(true); // Needs none
    expect(start({ name: 'reveal', mediaQueue: [] })).toBe(false);
    expect(start({ name: 'classic' })).toBe(false);
});

test('one big picture: the wall is there soon, and then shows a film', async () => {
    open();
    const wish = wishes({ name: 'reveal' });
    win.WallDesigns.initialize(wish);
    expect(stage().classList.contains('is-in')).toBe(false);
    await later(400);
    expect(stage().classList.contains('is-in')).toBe(true);
    expect(wish.onReady).toHaveBeenCalledTimes(1);
    expect(stage().querySelectorAll('.tile .front img').length).toBeGreaterThan(10);
    await later(60000);
    expect(wish.onFilm).toHaveBeenCalled();
    const { title } = wish.onFilm.mock.calls[0][0];
    expect(stage().querySelector('.words .logo').alt).toBe(title);
    expect(stage().querySelector('.words .meta').textContent).toContain('2016');
});

test('the rainbow starts with a few posters, and knows their colours the next time', async () => {
    open();
    win.WallDesigns.initialize(wishes({ name: 'rainbow' }));
    await later(800);
    expect(stage().classList.contains('is-in')).toBe(true);
    const total = surface.options.layers / 2;
    expect(surface.drawn).toHaveLength(total);
    expect(asked.length).toBeLessThanOrEqual(Math.round(total * 1.25));
    await later(2000);
    const remembered = win.localStorage.getItem('posterrama-poster-colours');
    expect(Object.keys(JSON.parse(remembered)).length).toBeGreaterThanOrEqual(total);
    expect(remembered).not.toContain('Plex');

    // The same screen once more: only what hangs
    asked.length = 0;
    win.WallDesigns.initialize(wishes({ name: 'rainbow' }));
    await later(1200);
    expect(surface.drawn).toHaveLength(total);
    expect(asked.length).toBeLessThanOrEqual(total);
});

test('the round room begins in the middle, and turns', async () => {
    open();
    win.WallDesigns.initialize(wishes({ name: 'round' }));
    await later(150);
    // Three columns of three rows, on places 17, 0 and 1 of the 18
    const first = surface.load.mock.calls.slice(0, 9).map(([layer]) => Math.floor(layer / 3));
    expect([...new Set(first)].sort((a, b) => a - b)).toEqual([0, 1, 17]);
    await later(4000);
    const at = () => surface.drawn[0].angle;
    const before = at();
    await later(1000);
    expect(at()).not.toBe(before);
    // Below every column its reflection
    expect(surface.drawn.filter(one => one.mirror).length).toBeGreaterThan(5);
});

test('a paused wall stands still, and nothing is left after a stop', async () => {
    open();
    win.WallDesigns.initialize(wishes({ name: 'round' }));
    await later(4000);
    win.__posterramaPaused = true;
    await later(300);
    const { angle } = surface.drawn[0];
    await later(2000);
    expect(surface.drawn[0].angle).toBe(angle);
    win.WallDesigns.stop();
    expect(surface.free).toHaveBeenCalled();
    surface.drawn = null;
    await later(5000);
    expect(surface.drawn).toBeNull();
});
