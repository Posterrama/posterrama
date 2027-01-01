/**
 * Every setting that is offered for a wall, or for the screensaver, changes something in the
 * design it is offered for, and whatever changes something is offered. Cinema is in
 * settings-that-do-something.test.js.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const look = require('../../public/admin-ui/look-settings.js');

const read = file => fs.readFileSync(path.join(__dirname, '../../public', file), 'utf8');
const BY = new Map(look.allLookFields().map(({ field }) => [field.key, field]));
const put = (target, key, value) => {
    const parts = key.split('.');
    const last = parts.pop();
    parts.reduce((node, part) => (node[part] ??= {}), target)[last] = value;
};
const choices = field =>
    (field.options || []).flatMap(one => (one.group ? one.options : [one])).map(([id]) => id);
const pairOf = field => {
    if (field.type === 'switch') return [false, true];
    if (choices(field).length) return [choices(field)[0], choices(field).pop()];
    return [field.min, field.max];
};

const MAKERS = ['Mara Lindqvist', 'Ines Carro', 'Felix Arden'];
// Large groups, and some of two films
const makerOf = i => (i % 15 > 1 ? MAKERS[i % 3] : `Maker ${Math.floor(i / 15)}`);
const MEDIA = Array.from({ length: 90 }, (_, i) => ({
    id: `f${i}`,
    key: `f${i}`,
    title: `Film ${i}`,
    year: 1990 + (i % 30),
    type: 'movie',
    directors: [makerOf(i)],
    director: makerOf(i),
    genres: [
        i % 15 > 1 ? ['Drama', 'Comedy', 'War', 'Family'][i % 4] : `Genre ${Math.floor(i / 15)}`,
    ],
    cast: [{ name: MAKERS[(i + 1) % 3] }],
    posterUrl: `/image?path=/p${i}`,
    backgroundUrl: `/image?path=/b${i}`,
}));
const ALBUMS = Array.from({ length: 90 }, (_, i) => ({
    id: `a${i}`,
    key: `a${i}`,
    title: `Album ${i}`,
    artist: `Artist ${i % 9}`,
    artistId: `${i % 9}`,
    year: 1990 + (i % 30),
    type: 'music',
    genres: ['Jazz'],
    posterUrl: `/image?path=/a${i}`,
    backgroundUrl: `/image?path=/c${i}`,
}));

/** A canvas that has the colours of the picture that was drawn on it, each another */
function penOf() {
    const pen = { createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) };
    const names = 'drawImage putImageData fillRect clearRect save restore translate scale';
    for (const name of names.split(' ')) pen[name] = () => {};
    let shade = 30;
    pen.drawImage = ({ src = '' }) =>
        (shade = (src.length * 31 + src.charCodeAt(src.length - 1)) % 200);
    pen.measureText = text => ({ width: text.length * 50 });
    pen.createLinearGradient = pen.createRadialGradient = () => ({ addColorStop() {} });
    pen.getImageData = (_x, _y, w, h) => {
        const { data } = pen.createImageData(w, h);
        for (let i = 0; i < data.length; i += 4) data.set([i % 8 ? 200 : shade, shade, 90, 255], i);
        return { data };
    };
    return pen;
}

let win;
/** All that can be seen: the grid itself has nothing of its own once cards or a design hang in it */
function seen() {
    const page = win.document.documentElement.cloneNode(true);
    const grid = page.querySelector('#wallart-grid');
    const isGrid = !!grid?.querySelector('.wallart-poster-item, .parallax-layer');
    if (grid && !isGrid) grid.replaceWith(...grid.childNodes);
    else if (grid?.dataset.layoutVariant !== 'classic') delete grid?.dataset.classicSoftTiles;
    return page.outerHTML;
}
/** A wall with these settings: how it looks, and what it does in the first minutes */
async function wallOf(settings, minutes) {
    const config = { wallartMode: { enabled: true } };
    for (const { field } of FIELDS) if (field.def !== undefined) put(config, field.key, field.def);
    for (const [key, value] of Object.entries(settings)) put(config, key, value);
    win = new JSDOM('<!DOCTYPE html><body data-mode="wallart"></body>', {
        runScripts: 'outside-only',
        url: 'https://example.test/wallart',
    }).window;
    for (const name of ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'])
        win[name] = (...args) => global[name](...args);
    win.Date = Date;
    win.requestAnimationFrame = fn => global.setTimeout(() => fn(Date.now()), 250);
    win.cancelAnimationFrame = id => global.clearTimeout(id);
    win.performance.now = () => Date.now();
    win.matchMedia = () => ({ matches: false, addEventListener() {} });
    win.console = { log() {}, warn() {}, error() {}, debug() {}, info() {} };
    let seed = 7;
    win.Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    win.HTMLCanvasElement.prototype.getContext = penOf;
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
    const did = [];
    for (const [name, value] of [
        ['complete', true],
        ['naturalWidth', 1000],
        ['naturalHeight', 1500],
    ])
        Object.defineProperty(win.HTMLImageElement.prototype, name, { get: () => value });
    win.Element.prototype.animate = () => ({ finished: Promise.resolve(), cancel() {} });
    win.Element.prototype.getAnimations = () => [
        {
            finished: Promise.resolve(),
            cancel() {},
            play() {},
            pause() {},
            finish() {},
            updatePlaybackRate: rate => did.push(`rate ${rate}`),
        },
    ];
    win.appConfig = config;
    win.mediaQueue = config.wallartMode.musicMode?.enabled ? ALBUMS : MEDIA;
    win.eval(read('pictures.js'));
    win.eval(read('changes.js'));
    const parts =
        'parallax-scrolling wall-shows colour-shows poster-change cards film-cards artist-cards designs wallart-display';
    for (const name of parts.split(' ')) win.eval(read(`wallart/${name}.js`));
    const run = win.PosterChange?.run;
    if (run)
        win.PosterChange.run = (element, item, name) => {
            did.push(`${Date.now()} ${name}`);
            return run(element, item, name);
        };
    win.PosterramaWallart.start(config.wallartMode);
    const page = [];
    for (let i = 0; i < 4; i++) {
        await jest.advanceTimersByTimeAsync((minutes * 60000) / 4);
        page.push(seen());
    }
    win.PosterramaWallart.stop?.();
    jest.clearAllTimers();
    await jest.advanceTimersByTimeAsync(0);
    win.close();
    return [...did, ...page].join('\n');
}

const wall = (layoutVariant, more) => ({ 'wallartMode.layoutVariant': layoutVariant, ...more });
const WALLS = {
    'one large poster': wall('heroGrid'),
    'all equal': wall('classic'),
    'film cards': wall('filmCards'),
    'one picture': wall('reveal'),
    // The two others that move as one whole need a graphics card, and have the same settings
    'scrolling with depth': wall('classic', { 'wallartMode.animationType': 'parallaxDepth' }),
    'album covers': wall('classic', { 'wallartMode.musicMode.enabled': true }),
    'artist cards': wall('heroGrid', {
        'wallartMode.musicMode.enabled': true,
        'wallartMode.musicMode.displayStyle': 'artist-cards',
    }),
};
/** These choose what the server sends, or turn the screen: tried where that is done */
const ELSEWHERE =
    /musicMode\.(enabled|displayStyle|minRating|sort)|gamesOnly|layoutVariant|rientation|displayRotation/;
const FIELDS = look.TOPICS.wallart
    .flatMap(topic => (topic.fields || []).map(field => ({ topic, field })))
    .filter(({ field }) => !ELSEWHERE.test(field.key));
const NEEDS = {
    'wallartMode.showMinutes': { 'wallartMode.show': 'wave' },
    'wallartMode.show': { 'wallartMode.showMinutes': 1 },
    'wallartMode.layoutSettings.heroGrid.biasAmbientToHero': {
        'wallartMode.ambientGradient': true,
    },
};
const PAIRS = {
    'wallartMode.animationType': ['fade', 'flip'],
    'wallartMode.show': ['none', 'wave'],
    'wallartMode.layoutSettings.heroGrid.heroRotationMinutes': [1, 60],
};

describe.each(Object.entries(WALLS))('on the wall: %s', (_name, state) => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    test('what is offered does something, and what does something is offered', async () => {
        const wrong = [];
        for (const { topic, field } of FIELDS) {
            // This is the one that makes it scroll
            if (field.key in state) continue;
            const pages = [];
            let isOffered = false;
            for (const chosen of PAIRS[field.key] || pairOf(field)) {
                const now = { ...state, ...NEEDS[field.key], ...look.keptFor(field, chosen) };
                const v = key => {
                    const kept = key in now ? now[key] : BY.get(key)?.def;
                    return BY.get(key)?.read ? BY.get(key).read(kept, v) : kept;
                };
                if ((!topic.when || topic.when(v)) && (!field.when || field.when(v)))
                    isOffered = true;
                jest.setSystemTime(new Date(2026, 11, 31, 12));
                pages.push(await wallOf(now, 2));
            }
            if ((pages[0] !== pages[1]) !== isOffered)
                wrong.push(`${field.key} ${isOffered ? 'does nothing' : 'is not offered'}`);
        }
        expect(wrong).toEqual([]);
    }, 60000);
});
