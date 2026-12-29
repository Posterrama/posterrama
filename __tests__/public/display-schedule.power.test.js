/**
 * A display that goes dark and comes back by its on and off times, in a simulated browser page
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const read = file => fs.readFileSync(path.join(__dirname, '../../public', file), 'utf8');

const HOUR = 60 * 60 * 1000;
const displaySchedule = { enabled: true, on: '08:00', off: '23:00' };
const cinema = {
    orientation: 'auto',
    rotationIntervalMinutes: 1,
    background: { mode: 'solid', solidColor: '#000000' },
    poster: {},
    header: { enabled: false },
    footer: { enabled: false },
    nowPlaying: { enabled: true, updateIntervalSeconds: 15 },
    promotional: { trailer: {} },
};
const movies = Array.from({ length: 5 }, (_, i) => ({
    id: `m${i}`,
    key: `plex-m${i}`,
    title: `Movie ${i}`,
    type: 'movie',
    youtubeTrailerId: `madeUpFilm${i}`,
    posterUrl: `/image?server=Plex&path=/p${i}`,
}));

let win;
let config;
let sessions;
let serverUp;

// The clock of the display, in Amsterdam (an hour later than UTC in winter)
const setClock = time => jest.setSystemTime(new Date(`${time}+01:00`));
const pass = ms => jest.advanceTimersByTimeAsync(ms);
const calls = part => win.fetch.mock.calls.filter(([url]) => String(url).includes(part));
const beats = () => calls('/api/devices/heartbeat').map(([, o]) => JSON.parse(o.body).status);
const lastBeat = () => {
    const { poweredOff, offUntil } = beats().pop();
    return { poweredOff, offUntil };
};
const isDark = () => win.document.documentElement.classList.contains('is-dark');
const overlay = () => win.document.getElementById('posterrama-power-off-overlay');
const command = type => win.PosterramaDevice.debugHandle({ type });

// `storage` is what the browser kept from an earlier visit
function open({ storage = {}, search = '' } = {}) {
    const dom = new JSDOM(
        '<!DOCTYPE html><body data-mode="cinema"><div id="poster-wrapper"><div id="poster"></div></div></body>',
        { runScripts: 'outside-only', url: `https://example.test/cinema${search}` }
    );
    win = dom.window;
    win.Date = Date;
    win.Intl = Intl;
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
        global.setTimeout(() => img.dispatchEvent(new win.Event('load')), 5);
        return img;
    };
    win.WebSocket = class {
        send() {}
    };
    Object.entries({
        'posterrama.hardwareId': 'hw-1',
        'posterrama.device.id': 'd1',
        'posterrama.device.secret': 's1',
        ...storage,
    }).forEach(([key, value]) => win.localStorage.setItem(key, value));
    win.fetch = jest.fn(async url => {
        if (!serverUp) throw new TypeError('Failed to fetch');
        const replies = {
            '/get-config': config,
            '/get-media': movies,
            '/image': {},
            sessions: { sessions },
            '/api/devices/check': { isRegistered: true, deviceId: 'd1' },
            '/api/devices/heartbeat': { queuedCommands: [] },
        };
        const key = Object.keys(replies).find(k => String(url).includes(k));
        return {
            ok: !!key,
            status: key ? 200 : 404,
            headers: { get: () => null },
            json: async () => JSON.parse(JSON.stringify(replies[key] || {})),
            text: async () => '',
            blob: async () => ({}),
        };
    });
    win.eval(read('display-schedule.js'));
}

async function start(options) {
    open(options);
    ['device-mgmt.js', 'core.js', 'cinema/cinema-display.js'].forEach(f => win.eval(read(f)));
    win.appConfig = config;
    win.PosterramaDevice.init(config);
    win.document.dispatchEvent(new win.Event('DOMContentLoaded'));
    await pass(10000);
}

async function reload() {
    const storage = { ...win.localStorage };
    win.close();
    const now = Date.now();
    jest.clearAllTimers(); // also resets the clock
    jest.setSystemTime(now);
    await start({ storage });
}

beforeEach(() => {
    jest.useFakeTimers();
    setClock('2026-12-28T12:00:00');
    serverUp = true;
    sessions = [];
    config = { cinemaMode: true, cinema, clockTimezone: 'Europe/Amsterdam', displaySchedule };
});
afterEach(() => {
    jest.useRealTimers();
    win.close();
});

test('goes dark and comes back by itself, and tells the server at once', async () => {
    setClock('2026-12-28T22:59:00');
    await start();
    expect(isDark()).toBe(false);
    expect(lastBeat()).toEqual({ poweredOff: false, offUntil: null });

    setClock('2026-12-28T22:59:59');
    await pass(2000);
    expect(isDark()).toBe(true);
    expect(overlay()).toBeNull(); // only black
    expect(lastBeat()).toEqual({ poweredOff: true, offUntil: '2026-12-29T08:00' });

    setClock('2026-12-29T07:59:59');
    await pass(2000);
    expect(isDark()).toBe(false);
    expect(lastBeat()).toEqual({ poweredOff: false, offUntil: null });
});

test('needs no server to do so', async () => {
    await start();
    serverUp = false;
    setClock('2026-12-28T23:00:00');
    await pass(1500);
    expect(isDark()).toBe(true);
    setClock('2026-12-29T08:00:00');
    await pass(1500);
    expect(isDark()).toBe(false);
});

test('a reload in the off hours is dark before anything else happens', async () => {
    await start();
    const storage = { ...win.localStorage };
    win.close();
    setClock('2026-12-29T03:00:00');
    open({ storage });
    expect(isDark()).toBe(true);
    expect(win.fetch).not.toHaveBeenCalled();
});

test('shows and fetches nothing while dark since the page was opened', async () => {
    await start();
    setClock('2026-12-29T03:00:00');
    sessions = [{ ratingKey: '9', type: 'movie', title: 'Late film', thumb: '/t' }];
    await reload();
    await pass(HOUR);
    expect(isDark()).toBe(true);
    expect(calls('/get-media')).toHaveLength(0);
    expect(calls('sessions')).toHaveLength(0);
    expect(win.document.getElementById('poster').style.backgroundImage).toBe('');

    // A changed setting is not lost
    config = { ...config, cinema: { ...cinema, nowPlaying: { enabled: false } } };
    win.appConfig = config;
    setClock('2026-12-29T07:59:58');
    await pass(10000);
    expect(isDark()).toBe(false);
    expect(win.document.getElementById('poster').style.backgroundImage).toContain('/image');
    expect(calls('sessions')).toHaveLength(0);
});

test('a running display stops changing posters, also when something starts to play', async () => {
    config.cinema = { ...cinema, nowPlaying: { enabled: true, updateIntervalSeconds: 15 } };
    await start();
    const shown = () => win.document.getElementById('poster').style.backgroundImage;
    const first = shown();
    await pass(61000);
    expect(shown()).not.toBe(first);

    setClock('2026-12-28T23:00:00');
    await pass(2000);
    const last = shown();
    const asked = calls('sessions').length;
    sessions = [{ ratingKey: '9', type: 'movie', title: 'Late film', thumb: '/t' }];
    await pass(HOUR);
    expect(shown()).toBe(last);
    expect(calls('sessions')).toHaveLength(asked);
    expect(isDark()).toBe(true);

    setClock('2026-12-29T08:00:00');
    await pass(20000);
    expect(calls('sessions').length).toBeGreaterThan(asked);
    expect(shown()).not.toBe(last);
});

test('a video stops while dark and goes on afterwards', async () => {
    await start();
    const add = playing => {
        const video = win.document.createElement('video');
        Object.defineProperty(video, 'paused', { get: () => !playing });
        video.pause = jest.fn(() => (playing = false));
        video.play = jest.fn(async () => (playing = true));
        win.document.body.appendChild(video);
        return video;
    };
    const video = add(true);
    const paused = add(false);
    setClock('2026-12-28T23:00:00');
    await pass(1500);
    expect(video.paused).toBe(true);
    setClock('2026-12-29T08:00:00');
    await pass(1500);
    expect(video.paused).toBe(false);
    expect(paused.play).not.toHaveBeenCalled();
});

test('a trailer that was about to start waits for the screen', async () => {
    const trailer = { enabled: true, delay: 60 };
    config.cinema = { ...cinema, rotationIntervalMinutes: 0, promotional: { trailer } };
    await start();
    setClock('2026-12-28T23:00:00');
    await pass(HOUR);
    const player = () => win.document.querySelector('script[src*="youtube"]');
    expect(player()).toBeNull();
    setClock('2026-12-29T08:00:00');
    await pass(62000);
    expect(player()).not.toBeNull();
});

describe('by hand', () => {
    test('turned off during the day: off until the next morning, also after a reload', async () => {
        await start();
        await command('power.off');
        await pass(1000);
        expect(isDark()).toBe(true);
        expect(overlay().textContent).toBe('Display Off');
        expect(lastBeat()).toEqual({ poweredOff: true, offUntil: '2026-12-29T08:00' });

        await reload();
        expect(isDark()).toBe(true);
        expect(overlay()).not.toBeNull();

        setClock('2026-12-28T23:30:00');
        await pass(1500);
        expect(isDark()).toBe(true);
        expect(overlay()).toBeNull();
        setClock('2026-12-29T08:00:00');
        await pass(1500);
        expect(isDark()).toBe(false);
    });

    test('turned on at night: on until the next time to go off, also after a reload', async () => {
        setClock('2026-12-28T23:30:00');
        await start();
        expect(isDark()).toBe(true);
        await command('power.on');
        await pass(1000);
        expect(lastBeat()).toEqual({ poweredOff: false, offUntil: null });
        await reload();
        expect(isDark()).toBe(false);
        setClock('2026-12-29T08:00:00');
        await pass(1500);
        expect(isDark()).toBe(false);
        setClock('2026-12-29T23:00:00');
        await pass(1500);
        expect(isDark()).toBe(true);
    });

    test('the toggle follows what the screen does now', async () => {
        setClock('2026-12-28T23:30:00');
        await start();
        await command('power.toggle');
        expect(isDark()).toBe(false);
        await command('power.toggle');
        expect(isDark()).toBe(true);
    });

    test('without a schedule: until it is turned on or the page reloads', async () => {
        delete config.displaySchedule;
        await start();
        expect(lastBeat()).toEqual({ poweredOff: false, offUntil: null });
        await command('power.off');
        setClock('2026-12-30T12:00:00');
        await pass(1500);
        expect(isDark()).toBe(true);
        expect(overlay().textContent).toBe('Display Off');
        expect(lastBeat()).toEqual({ poweredOff: true, offUntil: null });
        await reload();
        expect(isDark()).toBe(false);
        expect(lastBeat().poweredOff).toBe(false);
    });
});

describe('changed settings', () => {
    const change = patch => {
        Object.assign(win.appConfig, patch);
        win.dispatchEvent(new win.CustomEvent('settingsUpdated', { detail: { settings: patch } }));
    };

    test('other times count at once, and switching the schedule off turns the screen on', async () => {
        setClock('2026-12-28T22:00:00');
        await start();
        change({ displaySchedule: { ...displaySchedule, off: '21:00' } });
        expect(isDark()).toBe(true);
        change({ displaySchedule: { ...displaySchedule, enabled: false } });
        expect(isDark()).toBe(false);
        expect(win.localStorage.getItem('posterrama.displaySchedule')).toBeNull();
    });

    test('a screen that was turned off by hand stays off', async () => {
        await start();
        await command('power.off');
        change({ displaySchedule: { ...displaySchedule, off: '22:00' } });
        expect(isDark()).toBe(true);
        change({ displaySchedule: { ...displaySchedule, enabled: false } });
        expect(isDark()).toBe(true);
    });

    test('the clock of the device can be put right', async () => {
        setClock('2026-12-28T03:00:00');
        await start();
        expect(isDark()).toBe(true);
        setClock('2026-12-28T12:00:00');
        await pass(1500);
        expect(isDark()).toBe(false);
        setClock('2026-12-28T04:00:00');
        await pass(1500);
        expect(isDark()).toBe(true);
    });
});

test('the preview in the admin is never dark and leaves the memory of a display alone', async () => {
    setClock('2026-12-28T23:30:00');
    open({ search: '?preview=1' });
    win.PosterramaPower.update(config);
    await win.PosterramaPower.whenOn(config);
    expect(isDark()).toBe(false);
    expect(win.localStorage.getItem('posterrama.displaySchedule')).toBeNull();
});

test.each(['cinema.html', 'wallart.html', 'screensaver.html', 'no-media.html'])(
    '%s knows the times before it draws anything',
    page => {
        const { document } = new JSDOM(read(page)).window;
        const [turn, first] = document.querySelectorAll('script[src], style, link[rel=stylesheet]');
        // Only this comes earlier: it decides in which frame the page is
        expect(turn.getAttribute('src')).toMatch(/^\/turn\.js/);
        expect(first.getAttribute('src')).toMatch(/^\/display-schedule\.js/);
        expect(first.matches('[defer], [async], [type=module]')).toBe(false);
    }
);

test('the screensaver changes no posters while dark', async () => {
    open();
    win.document.body.dataset.mode = 'screensaver';
    win.document.body.innerHTML =
        '<div id="layer-a" class="screensaver-layer"></div><div id="layer-b" class="screensaver-layer"></div>';
    win.eval(read('core.js'));
    win.appConfig = { ...config, transitionIntervalSeconds: 10, transitionEffect: 'fade' };
    win.mediaQueue = movies;
    win.eval(read('screensaver/screensaver.js'));
    await win.PosterramaPower.whenOn();
    win.PosterramaScreensaver.start();
    const shown = new Set();
    const watch = async () => {
        shown.clear();
        for (let i = 0; i < 10; i++) {
            await pass(10000);
            shown.add(win.__posterramaCurrentMediaId);
        }
        return shown.size;
    };
    expect(await watch()).toBeGreaterThan(1);
    setClock('2026-12-28T23:00:00');
    await pass(1500);
    expect(await watch()).toBe(1);
});
