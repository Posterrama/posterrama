/**
 * "Always different": several screens, each with the real page in a simulated browser, that hear
 * from each other through the real code of the server.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const { createOtherScreens } = require('../../lib/other-screens');

const read = file => fs.readFileSync(path.join(__dirname, '../../public', file), 'utf8');
const films = (count, more = {}, name = 'Film') =>
    Array.from({ length: count }, (_, i) => ({
        key: `plex-${name}-${i}`,
        title: `${name} ${i}`,
        year: 1990 + (i % 30),
        type: 'movie',
        posterUrl: `/image?path=/${name}${i}`,
        backgroundUrl: `/image?path=/b${name}${i}`,
        ...more,
    }));
const shuffled = list =>
    list
        .map(one => [Math.random(), one])
        .sort((a, b) => a[0] - b[0])
        .map(([, one]) => one);

// Hours of four screens at once: that takes a while on a busy machine
jest.setTimeout(120000);

let server;
let screens;

beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-05-01T12:00:00Z') });
    screens = [];
    server = createOtherScreens({
        wsHub: {
            isConnected: id => screens.find(one => one.id === id)?.online,
            sendToDevice: (id, { payload }) =>
                screens
                    .find(one => one.id === id)
                    .win.PosterramaCore.apart.heard(JSON.parse(JSON.stringify(payload))),
        },
    });
});
afterEach(() => {
    screens.forEach(one => one.win.close());
    jest.useRealTimers();
});

const BODY = {
    screensaver: '<div id="layer-a"></div><div id="layer-b"></div>',
    cinema: '<div id="poster-wrapper"><div id="poster"></div></div>',
    wallart: '',
};

/** A screen that shows posters of `media`; `clock` is how far the clock of the TV is off */
async function open(mode, { media, every = 10, clock = 0, together = 'different', cinema = {} }) {
    const { window: win } = new JSDOM(`<body data-mode="${mode}">${BODY[mode]}</body>`, {
        runScripts: 'outside-only',
        url: `https://example.test/${mode}`,
    });
    const screen = { id: `screen-${screens.length}`, win, mode, online: true, changes: 0 };
    ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'].forEach(name => {
        win[name] = (...args) => global[name](...args);
    });
    win.requestAnimationFrame = fn => global.setTimeout(fn, 16);
    win.matchMedia = () => ({ matches: false, addEventListener() {} });
    win.console = { log() {}, warn() {}, error() {}, debug() {}, info() {} };
    win.HTMLCanvasElement.prototype.getContext = () => null;
    win.Date = class extends Date {
        static now() {
            return Date.now() + clock;
        }
    };
    win.Image = function () {
        const img = win.document.createElement('img');
        Object.defineProperty(img, 'src', {
            get: () => img.getAttribute('src') || '',
            set: value => {
                img.setAttribute('src', value);
                global.setTimeout(() => img.dispatchEvent(new win.Event('load')), 5);
            },
        });
        return img;
    };
    const config = {
        syncEnabled: together,
        transitionIntervalSeconds: every,
        transitionEffect: 'fade',
        cinemaMode: mode === 'cinema',
        cinema: { rotationIntervalMinutes: every / 60, ...cinema },
        wallartMode: {
            enabled: mode === 'wallart',
            layoutVariant: 'heroGrid',
            layoutSettings: { heroGrid: { heroRotationMinutes: every / 60 } },
        },
    };
    win.fetch = async url => {
        const body = String(url).includes('/get-config')
            ? config
            : String(url).includes('/get-media')
              ? shuffled(media)
              : {};
        return {
            ok: true,
            status: 200,
            headers: { get: () => null },
            blob: async () => ({}),
            json: async () => JSON.parse(JSON.stringify(body)),
        };
    };
    win.localStorage.setItem('posterrama.device.id', screen.id);
    const beat = async () => {
        if (!screen.online) return win.PosterramaCore.apart.lost();
        const answer = await server.report({ getAll: async () => [] }, screen.id, {
            apart: win.PosterramaCore.apart.status(),
            poweredOff: win.__posterramaPoweredOff,
        });
        win.PosterramaCore.apart.heard(JSON.parse(JSON.stringify(answer)));
    };
    screen.beats = global.setInterval(beat, 20000);
    win.PosterramaDevice = { beat, getState: () => ({ deviceId: screen.id }) };
    win.appConfig = config;
    screens.push(screen);
    win.eval(read('core.js'));
    if (mode === 'cinema') win.eval(read('cinema/cinema-display.js'));
    else {
        win.mediaQueue = shuffled(media);
        const module = mode === 'wallart' ? 'Wallart' : 'Screensaver';
        win.eval(read(`${mode}/${mode === 'wallart' ? 'wallart-display' : mode}.js`));
        const ready = win.PosterramaCore.apart.ready();
        await jest.advanceTimersByTimeAsync(100);
        await ready;
        win[`Posterrama${module}`].start(config.wallartMode);
    }
    return screen;
}

const poster = ({ win }) => win.__posterramaCurrentMedia?.title;
const isOn = one => !one.closed && !one.win.__posterramaPoweredOff;

/**
 * Let the time go by. Resolves to how many times the same poster was on two screens, longer than
 * the moment in which two screens can choose the same one.
 */
async function watch(seconds, { step = 500 } = {}) {
    const doubles = new Map();
    let count = 0;
    for (const one of screens) one.seen = new Set();
    for (let ms = 0; ms < seconds * 1000; ms += step) {
        await jest.advanceTimersByTimeAsync(step);
        const now = screens.filter(isOn).map(one => {
            const title = poster(one);
            if (title !== one.last) one.changes++;
            one.last = title;
            one.seen.add(title);
            return title;
        });
        const same = new Set(now.filter((title, i) => title && now.indexOf(title) !== i));
        for (const title of [...doubles.keys()]) if (!same.has(title)) doubles.delete(title);
        for (const title of same) {
            doubles.set(title, (doubles.get(title) || 0) + 1);
            if (doubles.get(title) === 2) count++;
        }
    }
    return count;
}

test('screens with any mode and any pace never show the same poster', async () => {
    const media = films(60);
    await open('screensaver', { media });
    await open('screensaver', { media, every: 10, clock: -3 * 3600 * 1000 });
    await open('screensaver', { media, every: 17, clock: 4000 });
    await open('cinema', { media, every: 30 });
    await open('cinema', { media, every: 90 });
    expect(await watch(1800)).toBe(0);
    // They go on at their own pace, and each shows a part of the library
    expect(screens.map(one => one.changes > 1800 / 100)).toEqual(Array(5).fill(true));
    expect(screens[0].seen.size).toBeGreaterThan(5);
});

test('albums that are on their way are not left to walls, which do not show them', async () => {
    const albums = films(40, { type: 'music', comingSoon: true }, 'Album');
    for (let i = 0; i < 3; i++) await open('wallart', { media: films(60) });
    await open('screensaver', { media: albums });
    await watch(600);
    expect(screens[3].seen.size).toBeGreaterThan(25);
});

test('without this setting they do', async () => {
    // Four screens and three films: two of them always show the same one, whatever they choose
    for (let i = 0; i < 4; i++) await open('screensaver', { media: films(3), together: false });
    expect(await watch(120)).toBeGreaterThan(0);
});

test('chosen while the screens are on, it works at once', async () => {
    const media = films(6);
    for (let i = 0; i < 3; i++)
        await open('screensaver', { media, every: 600, together: i ? false : true });
    await watch(2);
    const choose = syncEnabled => {
        for (const { win } of screens) {
            win.appConfig = { ...win.appConfig, syncEnabled };
            win.dispatchEvent(new win.Event('settingsUpdated'));
        }
    };
    // Also the second time
    for (const press of ['next', 'prev']) {
        choose(false);
        await watch(1);
        for (const one of screens) {
            for (let i = 0; i < 9 && poster(one) !== 'Film 1'; i++) {
                one.win.__posterramaPlayback[press]();
                await watch(1);
            }
        }
        expect(screens.map(poster)).toEqual(Array(3).fill('Film 1'));
        choose('different');
        await watch(3);
        expect(new Set(screens.map(poster)).size).toBe(3);
    }
});

test('with one title more than there are screens they still change, and never the same', async () => {
    const media = films(5);
    for (let i = 0; i < 4; i++) await open('screensaver', { media });
    expect(await watch(1800)).toBe(0);
    // Of 180: there is one to spare, so a screen waits a turn now and then, each as often
    for (const one of screens) expect(one.changes).toBeGreaterThan(80);
});

test('with too few titles the same one is allowed, and nothing stands still', async () => {
    for (const [count, least] of [
        [1, 1],
        [2, 50],
        [3, 50],
    ]) {
        const from = screens.length;
        for (let i = 0; i < 4; i++)
            await open('screensaver', { media: films(count, {}, `Of${count}`) });
        await watch(600);
        for (const one of screens.slice(from)) {
            expect(poster(one)).toBeTruthy();
            expect(one.changes).toBeGreaterThanOrEqual(least);
            expect(one.changes).toBeLessThan(130);
        }
        for (const one of screens) {
            one.win.PosterramaScreensaver.stop();
            one.closed = true;
            one.online = false;
        }
    }
});

test('it goes on without the server', async () => {
    const media = films(80);
    for (let i = 0; i < 4; i++) await open('screensaver', { media });
    await watch(60);
    screens[1].online = false;
    expect(await watch(900)).toBe(0);
    for (const one of screens) one.online = false;
    expect(await watch(4 * 3600, { step: 2000 })).toBe(0);
    expect(screens[1].changes).toBeGreaterThan(1000);
    // In that time titles go to other screens, so nobody sees the same few all day
    expect(screens[1].seen.size).toBeGreaterThan(30);
});

test('nor in the first minute without the server, with a small library', async () => {
    const media = films(26);
    for (let i = 0; i < 4; i++) await open('screensaver', { media });
    await watch(60);
    for (const one of screens) {
        one.online = false;
        one.win.PosterramaCore.apart.lost(); // Its connection closes
    }
    // The posters of the moment can be of any screen; from the next one on each has its own
    await watch(11);
    expect(await watch(120)).toBe(0);
});

test('a screen that comes keeps away from what is shown, also from what stays', async () => {
    const media = films(4);
    await open('screensaver', { media, every: 1000 });
    await open('screensaver', { media, every: 1000 });
    await watch(5);
    const third = await open('screensaver', { media });
    screens[0].win.__posterramaPlayback.pause();
    screens[1].win.__posterramaPlayback.pin();
    const held = screens.slice(0, 2).map(poster);
    expect(await watch(300)).toBe(0);
    expect(screens.slice(0, 2).map(poster)).toEqual(held);
    expect(third.seen.size).toBe(2);
    expect(third.changes).toBeGreaterThan(20);
});

test('next and previous go to a poster that no other screen shows', async () => {
    const media = films(12);
    for (const mode of ['screensaver', 'cinema', 'cinema']) await open(mode, { media, every: 600 });
    await watch(3);
    for (const press of ['next', 'next', 'prev', 'next', 'prev', 'prev', 'next']) {
        for (const one of screens) {
            const before = poster(one);
            one.win.__posterramaPlayback[press]();
            expect(await watch(2)).toBe(0);
            expect(poster(one)).not.toBe(before);
        }
    }
});

test('screens with other titles are not in each other’s way', async () => {
    const library = films(30);
    const coming = films(3, { comingSoon: { date: '2026-08-01' } }, 'Later');
    const only = await open('cinema', { media: coming, cinema: { titles: 'coming' } });
    await open('screensaver', { media: [...library, ...coming] });
    await open('cinema', { media: library, cinema: { titles: 'library' } });
    expect(await watch(1200)).toBe(0);
    expect(only.seen.size).toBe(3);
});

test('two copies of a film are one poster', async () => {
    const media = films(3);
    const again = media.map(one => ({ ...one, key: `jellyfin-${one.key}` }));
    await open('screensaver', { media });
    await open('screensaver', { media: again });
    expect(await watch(300)).toBe(0);
});

test('a film that is pinned or playing goes before what another screen happens to show', async () => {
    const media = films(8);
    const [one, two] = [
        await open('cinema', { media, every: 600 }),
        await open('screensaver', { media, every: 600 }),
    ];
    await watch(3);
    const wanted = media.find(film => film.title === poster(two));
    one.win.__posterramaPinned = true;
    one.win.cinemaDisplay.update(wanted);
    await watch(3);
    expect(poster(one)).toBe(wanted.title);
    expect(poster(two)).not.toBe(wanted.title);
});

test.each([200, 9])('the large poster of a wall is not elsewhere, with %i titles', async count => {
    const media = films(count);
    for (let i = 0; i < 2; i++) await open('wallart', { media, every: 60 });
    for (let i = 0; i < 2; i++) await open('cinema', { media, every: 20 });
    expect(await watch(1200)).toBe(0);
    expect(screens[0].changes).toBeGreaterThan(15);
});
