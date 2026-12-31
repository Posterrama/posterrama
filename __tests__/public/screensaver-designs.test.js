/**
 * Screensaver: the complete designs. What each shows of a film, what the settings do to it, and
 * that the own arrangement comes back as it was.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const read = file => fs.readFileSync(path.join(__dirname, '../../public', file), 'utf8');
const film = (i, more) => ({
    key: `plex-${i}`,
    title: `Orbit ${i}`,
    type: 'movie',
    year: 2016,
    genres: ['Drama', 'Mystery', 'War'],
    rating: 7.94,
    runtimeMs: 118 * 60000,
    posterUrl: `/image?server=Plex&path=/p${i}`,
    backgroundUrl: `/image?server=Plex&path=/b${i}`,
    clearLogoUrl: `/image?server=Plex&path=/l${i}`,
    ...more,
});

let win;
const later = ms => jest.advanceTimersByTimeAsync(ms);
const $ = one => win.document.querySelector(`#screensaver-design ${one}`);
const body = () => win.document.body.classList;
const update = patch => {
    win.appConfig = { ...win.appConfig, ...patch };
    win.dispatchEvent(
        new win.CustomEvent('settingsUpdated', { detail: { settings: win.appConfig } })
    );
};

async function open(design, { media = [film(1), film(2)], gone = [], ...config } = {}) {
    win = new JSDOM(
        '<!DOCTYPE html><body data-mode="screensaver"><div id="layer-a"></div><div id="layer-b"></div>' +
            '<script src="/screensaver/screensaver.js?v=7"></script></body>',
        { runScripts: 'outside-only', url: 'https://example.test/screensaver' }
    ).window;
    ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'].forEach(name => {
        win[name] = (...args) => global[name](...args);
    });
    win.Date = Date;
    win.requestAnimationFrame = fn => global.setTimeout(fn, 16);
    win.matchMedia = () => ({ matches: false, addEventListener() {} });
    win.console = { log() {}, warn() {}, error() {}, debug() {}, info() {} };
    win.HTMLCanvasElement.prototype.getContext = () => null;
    const isGone = url => gone.some(one => decodeURIComponent(url).includes(one));
    win.Image = function () {
        const img = win.document.createElement('img');
        Object.defineProperty(img, 'src', {
            get: () => img.getAttribute('src') || '',
            set: value => {
                img.setAttribute('src', value);
                const event = isGone(value) ? 'error' : 'load';
                global.setTimeout(() => img.dispatchEvent(new win.Event(event)), 5);
            },
        });
        for (const side of ['naturalWidth', 'naturalHeight'])
            Object.defineProperty(img, side, { get: () => 1000 });
        img.decode = async () => {};
        return img;
    };
    win.fetch = jest.fn(async url => ({
        ok: !isGone(String(url)),
        status: 200,
        url: String(url),
        headers: { get: () => null },
        json: async () => ({}),
        blob: async () => ({}),
    }));
    const append = win.document.head.appendChild.bind(win.document.head);
    win.document.head.appendChild = node => {
        append(node);
        const file = /(screensaver\/designs|pictures)\.js/.exec(node.src || '')?.[0];
        if (file) win.eval(read(file));
        if (node.onload) global.setTimeout(node.onload, 1);
        return node;
    };
    win.eval(read('core.js'));
    win.appConfig = {
        transitionIntervalSeconds: 60,
        syncEnabled: false,
        screensaverMode: { design },
        ...config,
    };
    win.mediaQueue = media;
    win.eval(read('screensaver/screensaver.js'));
    win.PosterramaScreensaver.start();
    win.PosterramaScreensaver.startCycler();
    await later(3000);
}

beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(2026, 11, 31, 20, 5));
});
afterEach(() => {
    jest.useRealTimers();
    win?.close();
});

test('title: the logo of the film, its details and the time', async () => {
    await open('title', { media: [film(1)] });
    expect(body().contains('ss-designed')).toBe(true);
    expect(decodeURIComponent($('.logo').src)).toContain('/l1');
    expect($('.meta').textContent).toBe('2016  ·  Drama  ·  Mystery  ·  1h 58  ·  ★ 7.9');
    expect($('.clock').textContent).toBe('20:05');
    await later(60000);
    expect($('.clock').textContent).toBe('20:06');
});

test('wide: the name in letters, below the picture', async () => {
    await open('wide', { media: [film(1)] });
    expect(body().contains('ss-design-is-wide')).toBe(true);
    expect($('.name').textContent).toBe('Orbit 1');
    expect($('.logo')).toBeNull();
});

test('time: the film inside the figures, and the date', async () => {
    await open('time', { media: [film(1)] });
    expect($('.digits').textContent).toBe('20:05');
    expect(decodeURIComponent($('.digits').style.backgroundImage)).toContain('/b1');
    expect($('.date').textContent).not.toBe('');
});

test('without its logo a film has its name', async () => {
    await open('title', { media: [film(1)], gone: ['/l1'] });
    expect($('.logo')).toBeNull();
    expect($('.name').textContent).toBe('Orbit 1');
});

test('the clock in the notation of the settings, and without clock and details', async () => {
    await open('title', { media: [film(1)], clockFormat: '12h' });
    expect($('.clock').textContent).toBe('8:05PM');
    update({ clockWidget: false, showMetadata: false });
    await later(500);
    expect(win.document.getElementById('screensaver-design').className).toContain('without-clock');
    expect($('.meta')).toBeNull();
    expect($('.logo')).not.toBeNull();
});

test('the next film brings its own words, never those of the one before', async () => {
    await open('title');
    const before = $('.logo').src;
    const seen = new Set();
    win.PosterramaScreensaver.showNextBackground({ forceNext: true });
    for (let i = 0; i < 40; i++) {
        await later(50);
        const isShown =
            win.document.body.style.getPropertyValue('--ss-scene-opacity') === '1' &&
            win.__posterramaCurrentMedia;
        if (isShown && $('.film').children.length) seen.add($('.logo').src);
    }
    seen.delete(before);
    expect([...seen]).toHaveLength(1);
    expect($('.logo').src).toBe([...seen][0]);
});

test('from one design to another, and back to the own arrangement', async () => {
    await open('title', { media: [film(1)] });
    update({ screensaverMode: { design: 'time' } });
    await later(500);
    expect($('.digits')).not.toBeNull();
    expect(win.document.querySelectorAll('#screensaver-design')).toHaveLength(1);
    update({ screensaverMode: { design: 'classic' } });
    await later(500);
    expect(win.document.getElementById('screensaver-design')).toBeNull();
    expect(win.document.body.className).not.toContain('ss-design');
});

test('nothing of a design is loaded with the own arrangement', async () => {
    await open('classic');
    expect(win.PosterramaScreensaverDesigns).toBeUndefined();
    expect(win.document.querySelector('link[href*="designs"]')).toBeNull();
});
