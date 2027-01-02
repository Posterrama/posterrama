/**
 * Every setting that is offered for a design of Cinema changes something in that design, and
 * whatever changes something is offered. A setting that is added, or a design that is changed,
 * cannot silently break that: this tries all of them in all designs.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const look = require('../../public/admin-ui/look-settings.js');

const read = file => fs.readFileSync(path.join(__dirname, '../../public', file), 'utf8');
const later = ms => jest.advanceTimersByTimeAsync(ms);
const FILM = {
    key: 'plex-1',
    title: 'Orbit Nine',
    type: 'movie',
    year: 2016,
    releaseDate: '2016-12-31',
    tagline: 'Eight came back',
    overview: 'A crew counts its days.',
    contentRating: 'PG-13',
    rating: 8.1,
    genres: ['Science fiction'],
    runtimeMs: 118 * 60000,
    qualityLabel: '4K',
    hasHDR: true,
    audioCodec: 'truehd',
    audioChannels: 8,
    aspectRatio: '2.39',
    posterUrl: '/image?server=Plex&path=/p1',
    backgroundUrl: '/image?server=Plex&path=/b1',
    clearLogoUrl: '/image?server=Plex&path=/l1',
    studios: ['Paper Moon'],
    directors: ['Mara Lindqvist'],
    awards: 'Won 3 Oscars',
    trailerUrl: '/trailer?key=plex-1',
    imdbUrl: 'https://www.imdb.com/title/tt0000001',
    addedAt: Date.UTC(2026, 11, 30),
    cast: [1, 2, 3, 4, 5].map(i => ({ name: `Actor ${i}`, role: `Role ${i}`, thumbUrl: `/f${i}` })),
};
const FIELDS = look.TOPICS.cinema.flatMap(topic =>
    (topic.fields || []).map(field => ({ topic, field }))
);
const BY = new Map(look.allLookFields().map(({ field }) => [field.key, field]));
const put = (target, key, value) => {
    const parts = key.split('.');
    const last = parts.pop();
    parts.reduce((node, part) => (node[part] ??= {}), target)[last] = value;
};
const choices = field =>
    (field.options || []).flatMap(one => (one.group ? one.options : [one])).map(([id]) => id);
/** Two values of which the difference is sure to show */
const ROLL = 'cinema.poster.cinematicTransitions.';
const ORDER = look.MOMENTS.map(one => one.id);
const PAIRS = {
    'cinema.header.contextHeaders.priorityOrder': [ORDER, [...ORDER].reverse()],
    'cinema.promotional.qrCode.urlType': ['imdb', 'custom'],
    'cinema.promotional.qrCode.url': ['https://one.example.test', 'https://two.example.test'],
    [`${ROLL}selectionMode`]: ['single', 'sequential'],
    [`${ROLL}singleTransition`]: ['roll', 'flap'],
    [`${ROLL}enabledTransitions`]: [['roll'], ['flap']],
};
/** The first and the last that can be chosen */
function pairOf(field) {
    if (field.type === 'switch') return [false, true];
    if (choices(field).length) return [choices(field)[0], choices(field).pop()];
    if (field.type === 'range') return [field.min, field.max];
    if (field.type === 'color') return ['#ff0000', '#00ff00'];
    return ['One text', 'Another text'];
}
/** What a choice is kept as, with what follows it */
function keptAs(field, chosen) {
    const kept = look.keptFor(field, chosen);
    for (const to of field.copies || [])
        kept[to] = field.copyAs ? field.copyAs(kept[field.key], to) : kept[field.key];
    return kept;
}

const PLAYING = {
    ratingKey: '4',
    title: 'Salt',
    type: 'movie',
    thumb: '/film4',
    duration: 6000000,
    viewOffset: 3000000,
    username: 'viewer',
    state: 'paused',
};

/** A canvas on which nothing appears */
function penOf() {
    const pen = { createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) };
    const names =
        'drawImage putImageData fillRect clearRect scale save restore translate fillText setTransform beginPath arc fill stroke moveTo lineTo closePath clip rotate strokeText rect';
    for (const name of names.split(' ')) pen[name] = () => {};
    pen.measureText = () => ({ width: 10 });
    pen.getImageData = (_x, _y, w, h) => pen.createImageData(w, h);
    pen.createLinearGradient = pen.createRadialGradient = () => ({ addColorStop() {} });
    return pen;
}

let win;
let played;
let starts = 0;
let sessions = [];

async function open(settings) {
    const config = { cinemaMode: true, cinema: settings.cinema };
    win = new JSDOM(
        '<!DOCTYPE html><body data-mode="cinema"><div id="poster-wrapper"><div id="poster"></div></div><script src="/cinema/cinema-display.js?v=1"></script></body>',
        { runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://example.test/cinema' }
    ).window;
    for (const name of ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'])
        win[name] = (...args) => global[name](...args);
    win.Date = Date;
    win.requestAnimationFrame = fn => global.setTimeout(fn, 16);
    win.cancelAnimationFrame = id => global.clearTimeout(id);
    win.matchMedia = () => ({ matches: false, addEventListener() {} });
    win.console = { log() {}, warn() {}, error() {}, debug() {}, info() {} };
    win.HTMLCanvasElement.prototype.getContext = penOf;
    win.HTMLCanvasElement.prototype.toBlob = done => done({});
    win.URL.createObjectURL = () => 'blob:https://example.test/1';
    win.URL.revokeObjectURL = () => {};
    for (const name of ['pause', 'load']) win.HTMLMediaElement.prototype[name] = () => {};
    win.HTMLMediaElement.prototype.play = async () => void starts++;
    win.Image = function () {
        const img = win.document.createElement('img');
        Object.defineProperty(img, 'src', {
            get: () => img.getAttribute('src') || '',
            set: value => {
                img.setAttribute('src', value);
                global.setTimeout(() => img.dispatchEvent(new win.Event('load')), 5);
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
        json: async () =>
            JSON.parse(
                JSON.stringify(
                    String(url).includes('/get-media')
                        ? [FILM]
                        : String(url).includes('plex/sessions')
                          ? { sessions }
                          : config
                )
            ),
        text: async () => `<svg xmlns="http://www.w3.org/2000/svg"><!-- ${url} --></svg>`,
        blob: async () => ({}),
    });
    const append = win.document.head.appendChild.bind(win.document.head);
    win.document.head.appendChild = node => {
        append(node);
        const file = /\/((?:cinema\/)?[a-z-]+\.js)/.exec(node.src || '')?.[1];
        if (file) win.eval(read(file));
        if (node.onload) global.setTimeout(node.onload, 1);
        return node;
    };
    win.appConfig = config;
    for (const file of ['core.js', 'changes.js', 'cinema/cinema-display.js']) win.eval(read(file));
    win.PosterramaChanges.play = async (_place, _from, _to, { name, ms, started }) => {
        played = `${name} ${ms}`;
        started?.();
    };
    win.document.dispatchEvent(new win.Event('DOMContentLoaded'));
    await later(4000);
}
// What designs.css takes away. A poster and its frame lie behind the design
const HIDDEN = [
    ...read('cinema/designs.css')
        .match(/body\.cinema-designed #info-container[^{]+/)[0]
        .split(',')
        .map(one => one.replace('body.cinema-designed', '').trim())
        .filter(one => !one.startsWith('body')),
    '#poster-wrapper',
].join(', ');
/** All that can be seen of a page. In a design that is less: the rest does not count */
function seen() {
    const page = win.document.documentElement.cloneNode(true);
    const trailers = [...win.document.querySelectorAll('video')];
    page.dataset.trailers = trailers.map(({ muted, loop }) => [muted, loop]).join();
    const root = page.getAttribute('style') || '';
    if (page.querySelector('#cinema-design')) {
        page.querySelectorAll(HIDDEN).forEach(one => one.remove());
        const filter = /--cinema-(global-filter|tint-color|qr-size): [^;]+/g;
        page.setAttribute('style', (root.match(filter) || []).join());
        const body = page.querySelector('body');
        body.removeAttribute('style');
        body.className = body.className.match(/cinema-(portrait|landscape)\S*/g)?.join() || '';
    }
    return page.outerHTML;
}

const MATCHES = {
    'cinema.header.contextHeaders.ultra4k': 'Sharp',
    'cinema.header.contextHeaders.newArrival': 'New',
};
/** A film night, from the moment that it is asked for */
const startsIn = minutes => ({
    get 'cinema.door.evening'() {
        return { startsAt: Date.now() + minutes * 60000, isBlind: false };
    },
});
/** Under what a setting can do something at all: the switch above it, or the choice it belongs to */
const NEEDS = [
    [
        'cinema.poster.frame',
        { 'cinema.poster.style': 'framed', 'cinema.poster.frameColorMode': 'custom' },
    ],
    ['cinema.background.solidColor', { 'cinema.background.mode': 'solid' }],
    ['cinema.background.blurAmount', { 'cinema.background.mode': 'blurred' }],
    ['cinema.ambilight.strength', { 'cinema.ambilight.enabled': true }],
    ['cinema.globalEffects.tintColor', { 'cinema.globalEffects.colorFilter': 'tint' }],
    ['cinema.globalEffects.textColor', { 'cinema.globalEffects.textColorMode': 'custom' }],
    [
        'cinema.globalEffects.tonSurTonIntensity',
        { 'cinema.globalEffects.textColorMode': 'tonSurTon' },
    ],
    ['cinema.header.', { 'cinema.header.enabled': true }],
    ['cinema.header.contextHeaders.', { 'cinema.header.contextHeaders.enabled': true }],
    ['cinema.header.contextHeaders.priorityOrder', MATCHES],
    ['cinema.header.typography.tonSurTonIntensity', { 'cinema.header.typography.tonSurTon': true }],
    ['cinema.footer.typography.tonSurTonIntensity', { 'cinema.footer.typography.tonSurTon': true }],
    ['cinema.footer.marqueeText', { 'cinema.footer.type': 'marquee' }],
    ['cinema.footer.taglineMarquee', { 'cinema.footer.type': 'tagline' }],
    ['cinema.metadata.', { 'cinema.footer.type': 'metadata' }],
    [
        'cinema.promotional.trailer.',
        { 'cinema.promotional.trailer.enabled': true, 'cinema.promotional.trailer.delay': 0 },
    ],
    [
        'cinema.promotional.qrCode.',
        {
            'cinema.promotional.qrCode.enabled': true,
            'cinema.promotional.qrCode.urlType': 'imdb',
            'cinema.promotional.qrCode.url': 'https://one.example.test',
        },
    ],
    ['cinema.promotional.qrCode.url', { 'cinema.promotional.qrCode.urlType': 'custom' }],
    [
        // A change of its own, not one by chance: dissolving is done by the design itself
        'cinema.poster.transitionDuration',
        {
            'cinema.poster.cinematicTransitions.selectionMode': 'single',
            'cinema.poster.cinematicTransitions.singleTransition': 'roll',
        },
    ],
    [
        'cinema.poster.cinematicTransitions.singleTransition',
        { 'cinema.poster.cinematicTransitions.selectionMode': 'single' },
    ],
    [
        'cinema.poster.cinematicTransitions.selectionMode',
        {
            'cinema.poster.cinematicTransitions.singleTransition': 'flap',
            'cinema.poster.cinematicTransitions.enabledTransitions': ['roll'],
        },
    ],
    ['cinema.nowPlaying.', { 'cinema.nowPlaying.enabled': true }],
    ...['open', 'openMinutes'].map(one => [`cinema.door.${one}`, startsIn(10)]),
    ['cinema.door.seats', startsIn(2)],
    ...['quiet', 'dim'].map(one => [`cinema.door.${one}`, { 'cinema.nowPlaying.enabled': true }]),
    ['cinema.nowPlaying.intermissionText', { 'cinema.nowPlaying.intermission': true }],
    ['cinema.nowPlaying.timelineBorder.', { 'cinema.nowPlaying.timelineBorder.enabled': true }],
];
const needsOf = key =>
    Object.assign({}, ...NEEDS.filter(([start]) => key.startsWith(start)).map(one => one[1]));

const settingsWith = values => {
    const settings = {};
    for (const { field } of FIELDS)
        if (field.def !== undefined) put(settings, field.key, field.def);
    for (const [key, value] of Object.entries(values)) put(settings, key, value);
    return settings;
};
async function shows(values) {
    win.cinemaDisplay.updateConfig({ cinema: settingsWith(values).cinema });
    await later(3000);
    return seen();
}

/** What a trailer does at its end */
async function trailerEnds() {
    starts = 0;
    win.document.querySelector('video')?.onended?.();
    await later(3000);
    return starts;
}
let films = 1;
/** With what the next film comes in */
async function nextFilm() {
    played = '';
    films++;
    win.cinemaDisplay.update({
        ...FILM,
        key: `plex-${films}`,
        posterUrl: `/image?path=/p${films}`,
    });
    await later(8000);
    return played;
}

const DESIGNS = choices(BY.get('cinema.design'));
/** These choose which film comes, and when, or which way up the screen hangs: the same in every design */
const ELSEWHERE = {
    'wallartMode.gamesOnly': 'cache.integration.test.js and admin-ui-look.test.js',
    'cinema.rotationIntervalMinutes': 'cinema-display.test.js',
    displayRotation: 'turn.test.js',
    'cinema.nowPlaying.players': 'cinema-display.test.js',
    'cinema.nowPlaying.libraries': 'cinema-display.test.js',
    'cinema.nowPlaying.priority': 'cinema-display.test.js',
    'cinema.nowPlaying.filterUser': 'cinema-display.test.js',
    'cinema.nowPlaying.takeTurns': 'cinema-display.test.js',
    'cinema.nowPlaying.turnSeconds': 'cinema-display.test.js',
    'cinema.nowPlaying.updateIntervalSeconds': 'cinema-display.test.js',
};
/** Only with Front Row, and tested there */
const isFrontRow = key => key.startsWith('cinema.living.');
const isChange = key => /cinematicTransitions|transitionDuration/.test(key);

describe.each(DESIGNS)('in the design %s', design => {
    beforeEach(() => jest.useFakeTimers({ now: new Date(2026, 11, 31, 12) }));
    afterEach(() => {
        jest.useRealTimers();
        win.close();
    });

    test('what is offered does something, and what does something is offered', async () => {
        const base = {
            'cinema.design': design,
            'cinema.header.text': 'Mine',
            'cinema.door.evening': null,
        };
        await open(settingsWith(base));
        const wrong = [];
        for (const { topic, field } of FIELDS) {
            if (ELSEWHERE[field.key] || isFrontRow(field.key)) continue;
            if (field.key === 'cinema.design') continue;
            const needs = {};
            for (const [key, value] of Object.entries(needsOf(field.key)))
                Object.assign(needs, BY.has(key) && keptAs(BY.get(key), value), { [key]: value });
            const shown = [];
            let isOffered = false;
            for (const chosen of PAIRS[field.key] || pairOf(field)) {
                const now = { ...base, ...needs, ...keptAs(field, chosen) };
                const v = key => {
                    const kept = key in now ? now[key] : BY.get(key)?.def;
                    return BY.get(key)?.read ? BY.get(key).read(kept, v) : kept;
                };
                if ((!topic.when || topic.when(v)) && (!field.when || field.when(v)))
                    isOffered = true;
                sessions = /^cinema\.nowPlaying\./.test(field.key) ? [PLAYING] : [];
                if (/^cinema\.door\.(quiet|dim)$/.test(field.key))
                    sessions = [{ ...PLAYING, state: 'playing' }];
                const page = await shows(now);
                if (isChange(field.key)) shown.push(await nextFilm());
                else if (field.key.endsWith('trailer.loop')) shown.push(await trailerEnds());
                else shown.push(page);
            }
            if ((shown[0] !== shown[1]) !== isOffered)
                wrong.push(`${field.key} ${isOffered ? 'does nothing' : 'is not offered'}`);
        }
        expect(wrong).toEqual([]);
    }, 120000);
});
