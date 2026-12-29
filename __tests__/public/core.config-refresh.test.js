/**
 * Config polling and media refresh helpers of public/core.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const coreSource = fs.readFileSync(path.join(__dirname, '../../public/core.js'), 'utf8');

function loadCore({ device, storage = {}, stored = {}, appConfig } = {}) {
    const events = [];
    const timers = [];
    const win = {
        location: new URL('https://example.test/cinema'),
        appConfig,
        PosterramaDevice: device && { getState: () => device },
        dispatchEvent: event => events.push(event),
        addEventListener: () => {},
    };
    win.window = win;
    const clock = { now: 1000000 };
    const context = {
        window: win,
        URL,
        URLSearchParams,
        console,
        document: { hidden: false, visibilityState: 'visible', querySelector: () => null },
        sessionStorage: {
            getItem: key => stored[key] ?? null,
            setItem: (key, value) => (stored[key] = value),
        },
        localStorage: { getItem: key => (key in storage ? storage[key] : null) },
        Date: { now: () => clock.now },
        CustomEvent: class {
            constructor(type, init) {
                this.type = type;
                this.detail = init.detail;
            }
        },
        setTimeout: (fn, ms) => timers.push({ fn, ms }),
        clearTimeout: () => {},
        setInterval: () => 1,
        clearInterval: () => {},
    };
    vm.createContext(context);
    vm.runInContext(coreSource, context);
    return { Core: win.PosterramaCore, win, events, timers, clock, context };
}

test.each([
    ['', ['/no-media.html']],
    ['?preview=1', []],
])('without media a display leaves, but not the preview: %s', (query, expected) => {
    const { Core, win } = loadCore();
    const left = [];
    win.location = new URL(`https://example.test/wallart${query}`);
    win.location.replace = url => left.push(url);
    Core.leaveWithoutMedia();
    expect(left).toEqual(expected);
});

describe('a newer version of the server', () => {
    /** A screen that asks for its settings; `reloads` counts how often it starts again */
    function screen({ path = '/cinema', stored = {} } = {}) {
        const env = loadCore({ stored });
        const { win, clock, context } = env;
        const state = { reloads: 0, version: '1.0.0', more: {}, stored, win, clock };
        win.location = new URL(`https://example.test${path}`);
        win.location.reload = () => state.reloads++;
        context.fetch = async () => ({
            ok: true,
            json: async () => ({ version: state.version, ...state.more }),
        });
        // Every 15 seconds. The answer in which the page starts again never comes.
        state.run = async minutes => {
            for (let i = 0; i < minutes * 4 && !state.reloads; i++) {
                env.Core.fetchConfig();
                await new Promise(resolve => setImmediate(resolve));
                clock.now += 15000;
            }
        };
        return state;
    }

    test('starts the page again, at another moment on every screen', async () => {
        const moments = [];
        for (let i = 0; i < 12; i++) {
            const one = screen();
            await one.run(60);
            expect(one.reloads).toBe(0);
            one.version = '1.1.0';
            const since = one.clock.now;
            await one.run(6);
            expect(one.reloads).toBe(1);
            moments.push(one.clock.now - since);
        }
        expect(new Set(moments).size).toBeGreaterThan(2);
    });

    test.each([
        ['is paused', s => (s.win.__posterramaPaused = true), s => (s.win.__posterramaPaused = 0)],
        ['is pinned', s => (s.win.__posterramaPinned = true), s => (s.win.__posterramaPinned = 0)],
        [
            'is off',
            s => (s.win.__posterramaPoweredOff = true),
            s => (s.win.__posterramaPoweredOff = 0),
        ],
        [
            'plays a film',
            s => (s.win.cinemaDisplay = { isOccupied: () => true }),
            s => (s.win.cinemaDisplay = { isOccupied: () => false }),
        ],
        [
            'shows an own poster',
            s => (s.win.PosterramaCore.isOwnPosterShown = () => true),
            s => (s.win.PosterramaCore.isOwnPosterShown = () => false),
        ],
        [
            'has film night',
            s => (s.more = { filmNight: { evening: 'e1' } }),
            // That starts the page again by itself
            null,
        ],
    ])('waits while the screen %s', async (_name, begin, end) => {
        const one = screen();
        begin(one);
        await one.run(1);
        one.version = '1.1.0';
        await one.run(120);
        expect(one.reloads).toBe(0);
        if (!end) return;
        end(one);
        await one.run(1);
        expect(one.reloads).toBe(1);
    });

    test('happens once for each version, whatever the cache gives', async () => {
        const stored = {};
        for (const [version, expected] of [
            ['1.1.0', 1],
            ['1.1.0', 0], // The old page came back out of a cache
            ['1.2.0', 1],
        ]) {
            const one = screen({ stored });
            await one.run(1);
            one.version = version;
            await one.run(10);
            expect(one.reloads).toBe(expected);
        }
    });

    test('says nothing to the preview and to other pages', async () => {
        for (const path of ['/cinema?preview=1', '/admin']) {
            const one = screen({ path });
            await one.run(1);
            one.version = '1.1.0';
            await one.run(10);
            expect(one.reloads).toBe(0);
        }
    });
});

describe('config polling', () => {
    const config = { cinemaMode: true, cinema: { a: 1, b: 2 } };

    async function poll(env, next) {
        env.Core.fetchConfig = async () => next;
        env.Core.navigateToMode = () => {};
        env.timers.length = 0;
        env.Core.startAutoExitPoll({ currentMode: 'cinema' });
        await env.timers[0].fn();
    }

    test('an unchanged config is not announced, whatever the key order', async () => {
        const env = loadCore({ device: { deviceId: 'd1' }, appConfig: config });
        await poll(env, { cinema: { b: 2, a: 1 }, cinemaMode: true });
        expect(env.events).toHaveLength(0);
    });

    test('a changed config is announced once', async () => {
        const env = loadCore({
            device: { deviceId: 'd1' },
            appConfig: JSON.parse(JSON.stringify(config)),
        });
        const next = { cinemaMode: true, cinema: { a: 1, b: 3 } };
        await poll(env, next);
        await poll(env, next);
        expect(env.events.map(e => e.type)).toEqual(['settingsUpdated']);
        expect(env.win.appConfig.cinema.b).toBe(3);
    });

    test('a display without an identity polls after the grace period', async () => {
        const env = loadCore({ device: { deviceId: null }, appConfig: {} });
        await poll(env, config);
        expect(env.events).toHaveLength(0);

        env.clock.now += 31000;
        await env.timers[0].fn();
        expect(env.events).toHaveLength(1);
    });

    test('a display that skipped setup polls right away', async () => {
        const env = loadCore({
            device: { deviceId: null },
            storage: { 'posterrama-skip-device-setup': 'true' },
            appConfig: {},
        });
        await poll(env, config);
        expect(env.events).toHaveLength(1);
    });

    test('a registered display waits until its identity is loaded', async () => {
        const env = loadCore({
            device: { deviceId: null },
            storage: { 'posterrama.device.id': 'd1' },
            appConfig: {},
        });
        await poll(env, config);
        env.clock.now += 60000;
        await env.timers[0].fn();
        expect(env.events).toHaveLength(0);
    });
});

describe('media refresh', () => {
    const { Core } = loadCore();
    const item = id => ({ id, title: id });
    const ids = list => list.map(i => i.id);

    test('delay has a default, a minimum, a spread and can be disabled', () => {
        const minutes = (value, random = 0) =>
            Core.getMediaRefreshDelay({ backgroundRefreshMinutes: value }, () => random) / 60000;
        expect(minutes(undefined)).toBe(60);
        expect(minutes('abc')).toBe(60);
        expect(minutes(1)).toBe(5);
        expect(minutes(30)).toBe(30);
        expect(minutes(30, 0.5)).toBe(33);
        expect(minutes(0)).toBe(0);
    });

    test('merging keeps the order and puts new items after the current one', () => {
        const current = ['a', 'b', 'c', 'd'].map(item);
        const result = Core.mergeMediaQueue(current, 1, ['new', 'd', 'c', 'b', 'a'].map(item));
        expect(ids(result.items).filter(id => id !== 'new')).toEqual(['a', 'b', 'c', 'd']);
        expect(result.index).toBe(1);
        expect(ids(result.items).indexOf('new')).toBeGreaterThan(1);
    });

    test('merging drops removed items and continues after the last surviving one', () => {
        const current = ['a', 'b', 'c', 'd'].map(item);
        const result = Core.mergeMediaQueue(current, 1, ['a', 'c', 'd'].map(item));
        expect(ids(result.items)).toEqual(['a', 'c', 'd']);
        expect(result.index).toBe(0);
    });

    test('an announcement brings the next refresh forward and keeps one schedule', async () => {
        const { Core, timers } = loadCore({ appConfig: { backgroundRefreshMinutes: 60 } });
        let finish;
        const refresh = jest.fn(() => new Promise(resolve => (finish = resolve)));
        Core.refreshMediaSoon();
        expect(timers).toHaveLength(0);

        Core.startMediaRefresh(refresh);
        Core.refreshMediaSoon();
        expect(timers[0].ms).toBeGreaterThanOrEqual(60 * 60000);
        expect(timers[1].ms).toBeLessThanOrEqual(5000);
        const running = timers[1].fn();
        expect(refresh).toHaveBeenCalledTimes(1);

        // Announced again while the titles are being fetched: that one stays planned
        Core.refreshMediaSoon();
        finish(true);
        await running;
        expect(timers).toHaveLength(3);
        const last = timers[2].fn();
        finish(true);
        await last;
        expect(refresh).toHaveBeenCalledTimes(2);
        expect(timers).toHaveLength(4);
        expect(timers[3].ms).toBeGreaterThanOrEqual(60 * 60000);
    });
});
