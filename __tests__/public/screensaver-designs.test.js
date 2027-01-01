/**
 * Screensaver: the complete designs. What each shows of a film, what the settings do to it, and
 * that the own arrangement comes back as it was.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const look = require('../../public/admin-ui/look-settings.js');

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

const LAYERS = '<div id="layer-a"></div><div id="layer-b"></div>';
async function open(
    design,
    { media = [film(1), film(2)], gone = [], page = LAYERS, ...config } = {}
) {
    win = new JSDOM(
        `<!DOCTYPE html><body data-mode="screensaver">${page}` +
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

describe('every setting that is offered does something, and the other way round', () => {
    const BY = new Map(look.allLookFields().map(({ field }) => [field.key, field]));
    // Which films come, when, and which way up the screen hangs: the same in every design
    const ELSEWHERE =
        /^(guessTheFilm|wallartMode\.gamesOnly|transitionIntervalSeconds|displayRotation|screensaverMode\.)/;
    const FIELDS = look.TOPICS.screensaver
        .flatMap(topic => (topic.fields || []).map(field => ({ topic, field })))
        .filter(({ field }) => !ELSEWHERE.test(field.key));
    const pairOf = ({ type, options = [], min, max }) =>
        type === 'switch'
            ? [false, true]
            : options.length
              ? [options[0][0], options[1][0]]
              : [min, max];
    const PAIRS = {
        transitionEffect: ['kenburns', 'fade'],
        clockTimezone: ['UTC', 'Asia/Tokyo'],
    };
    const NEEDS = { clockFormat: { clockWidget: true }, clockTimezone: { clockWidget: true } };
    /** In a design its own layer and the picture behind it are all there is */
    const seen = () => {
        const page = win.document.documentElement.cloneNode(true);
        if (!page.querySelector('#screensaver-design')) return page.outerHTML;
        const isTime = win.appConfig.screensaverMode.design === 'time';
        if (isTime) {
            // All it has is the time and the film: designs.css hides the rest
            page.querySelector('.meta')?.remove();
            page.querySelector('#screensaver-design').classList.remove('without-clock');
        }
        const layers = ['#screensaver-design', ...(isTime ? [] : ['#layer-a', '#layer-b'])];
        return layers.map(one => page.querySelector(one)?.outerHTML).join();
    };
    const parsed = new JSDOM(read('screensaver.html')).window.document;
    for (const script of parsed.querySelectorAll('script')) script.remove();
    const PAGE = parsed.body.innerHTML;
    const nested = settings => {
        const all = {};
        for (const [key, value] of Object.entries(settings)) {
            const [first, second] = key.split('.');
            if (second) all[first] = { ...all[first], [second]: value };
            else all[key] = value;
        }
        return all;
    };

    test.each(['classic', 'title', 'wide', 'time'])('%s', async design => {
        const wrong = [];
        for (const { topic, field } of FIELDS) {
            const pages = [];
            let isOffered = false;
            for (const chosen of PAIRS[field.key] || pairOf(field)) {
                const now = {};
                for (const one of BY.values())
                    if (one.def !== undefined && !/^(cinema|wallartMode)/.test(one.key))
                        now[one.key] = one.def;
                Object.assign(now, NEEDS[field.key], look.keptFor(field, chosen));
                now['screensaverMode.design'] = design;
                const v = key => {
                    const kept = key in now ? now[key] : BY.get(key)?.def;
                    return BY.get(key)?.read ? BY.get(key).read(kept, v) : kept;
                };
                if ((!topic.when || topic.when(v)) && (!field.when || field.when(v)))
                    isOffered = true;
                jest.setSystemTime(new Date(2026, 11, 31, 20, 5));
                await open(design, {
                    page: PAGE,
                    ...nested(now),
                    transitionIntervalSeconds: 10,
                    media: [film(1, { rottenTomatoes: { score: 91, icon: 'fresh' } })],
                });
                win.document.getElementById('clearlogo').dispatchEvent(new win.Event('load'));
                await later(9000);
                pages.push(seen());
                jest.clearAllTimers();
                win.close();
            }
            if ((pages[0] !== pages[1]) !== isOffered)
                wrong.push(`${field.key} ${isOffered ? 'does nothing' : 'is not offered'}`);
        }
        expect(wrong).toEqual([]);
    });
});
