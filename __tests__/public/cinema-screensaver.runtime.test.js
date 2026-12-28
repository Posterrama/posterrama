/**
 * Runtime behaviour of cinema and screensaver mode, in a simulated browser page
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const read = file => fs.readFileSync(path.join(__dirname, '../../public', file), 'utf8');
const movies = count =>
    Array.from({ length: count }, (_, i) => ({
        id: `m${i}`,
        key: `plex-m${i}`,
        title: `Movie ${i}`,
        type: 'movie',
        posterUrl: `/image?server=Plex&path=/p${i}`,
        backgroundUrl: `/image?server=Plex&path=/b${i}`,
    }));

let dom;
let win;

function createPage(mode, html, responses) {
    dom = new JSDOM(`<!DOCTYPE html><body data-mode="${mode}">${html}</body>`, {
        runScripts: 'outside-only',
        url: `https://example.test/${mode}`,
    });
    win = dom.window;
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
        Object.defineProperty(img, 'src', {
            get: () => img.getAttribute('src') || '',
            set: value => {
                img.setAttribute('src', value);
                global.setTimeout(() => img.dispatchEvent(new win.Event('load')), 5);
            },
        });
        return img;
    };
    win.fetch = jest.fn(async url => {
        const key = Object.keys(responses).find(k => String(url).includes(k));
        const { status = 200, body = {} } = key ? responses[key]() : { status: 404 };
        return {
            ok: status >= 200 && status < 300,
            status,
            headers: { get: () => null },
            json: async () => JSON.parse(JSON.stringify(body)),
            text: async () => String(body),
        };
    });
    win.eval(read('core.js'));
    return win;
}

const update = patch =>
    win.dispatchEvent(new win.CustomEvent('settingsUpdated', { detail: { settings: patch } }));

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
    jest.useRealTimers();
    if (dom) dom.window.close();
});

describe('cinema', () => {
    const cinema = {
        orientation: 'auto',
        rotationIntervalMinutes: 5,
        header: { enabled: true, text: 'Now <b>Playing</b>' },
        footer: { enabled: true, type: 'metadata' },
    };
    let media;
    let sessions;
    let qr;

    async function startCinema(overrides = {}) {
        const config = { cinemaMode: true, cinema: { ...cinema, ...overrides } };
        createPage('cinema', '<div id="poster-wrapper"><div id="poster"></div></div>', {
            '/get-config': () => ({ body: config }),
            '/get-media': () => media,
            sessions: () => sessions,
            '/api/qr': () => qr,
        });
        win.appConfig = config;
        win.eval(read('cinema/cinema-display.js'));
        win.document.dispatchEvent(new win.Event('DOMContentLoaded'));
        await jest.advanceTimersByTimeAsync(1000);
        return config;
    }
    const poster = () => win.document.getElementById('poster').style.backgroundImage;
    const header = () => win.document.querySelector('.cinema-header');

    beforeEach(() => {
        media = { body: movies(5) };
        sessions = { body: { sessions: [] } };
        qr = { status: 404 };
    });

    test('shows a poster and escapes configured text', async () => {
        await startCinema();
        expect(poster()).toContain('/image?server=Plex');
        expect(header().textContent).toContain('<b>');
        expect(header().querySelector('b')).toBeNull();
    });

    test('waits while the server is still building its playlist', async () => {
        media = { status: 202, body: { status: 'building' } };
        await startCinema();
        expect(poster()).toBe('');
        media = { body: movies(5) };
        await jest.advanceTimersByTimeAsync(10000);
        expect(poster()).toContain('/image?server=Plex');
    });

    test('an unchanged config leaves the page alone, a change rebuilds only its part', async () => {
        const config = await startCinema();
        const currentPoster = poster();
        const observe = element => {
            const observer = new win.MutationObserver(() => {});
            observer.observe(element, {
                subtree: true,
                childList: true,
                attributes: true,
                characterData: true,
            });
            return observer;
        };

        const page = observe(win.document.documentElement);
        update(config);
        await jest.advanceTimersByTimeAsync(1000);
        expect(page.takeRecords()).toHaveLength(0);
        page.disconnect();

        const headerOnly = observe(header());
        update({ cinema: { footer: { enabled: false } } });
        await jest.advanceTimersByTimeAsync(1000);
        expect(win.document.querySelector('.cinema-footer')).toBeNull();
        expect(headerOnly.takeRecords()).toHaveLength(0);

        update({ cinema: { header: { text: 'Tonight' } } });
        await jest.advanceTimersByTimeAsync(1000);
        expect(header().textContent).toContain('Tonight');
        expect(poster()).toBe(currentPoster);
    });

    test('Now Playing copes with sessions without a user', async () => {
        sessions = {
            body: {
                sessions: [
                    {
                        ratingKey: '1',
                        title: 'Playing Movie',
                        type: 'movie',
                        thumb: '/library/metadata/1/thumb/1',
                        username: null,
                        serverName: 'Living Room',
                        duration: 1000,
                        viewOffset: 100,
                    },
                ],
            },
        };
        await startCinema({ nowPlaying: { enabled: true, updateIntervalSeconds: 15 } });
        await jest.advanceTimersByTimeAsync(5000);
        expect(poster()).toContain('server=Living%20Room');
    });

    test('the timeline border shows the first session once its script has loaded', async () => {
        sessions = {
            body: {
                sessions: [
                    { ratingKey: '1', title: 'A', type: 'movie', duration: 1000, viewOffset: 460 },
                ],
            },
        };
        await startCinema({
            header: { ...cinema.header, contextHeaders: { enabled: true, nowPlaying: 'On now' } },
            nowPlaying: { enabled: true, timelineBorder: { enabled: true, thickness: 6 } },
        });
        await jest.advanceTimersByTimeAsync(5000);
        const script = win.document.querySelector('script[src*="timeline-border"]');
        win.eval(read('cinema/timeline-border.js'));
        script.onload();
        await jest.advanceTimersByTimeAsync(5000);
        const heights = [...win.document.querySelectorAll('div')].map(el => el.style.height);
        expect(heights).toContain('84%');
        expect(header().textContent).toContain('On now');

        sessions = { body: { sessions: [] } };
        await jest.advanceTimersByTimeAsync(60000);
        expect(header().textContent).not.toContain('On now');
    });

    describe('QR code', () => {
        const promotional = {
            qrCode: { enabled: true, urlType: 'custom', url: 'https://example.test/x?a=1&b=2' },
        };
        const code = () => win.document.querySelector('.cinema-qr-code');

        test('comes from the own server', async () => {
            qr = { body: '<svg xmlns="http://www.w3.org/2000/svg"><path fill="#ffffff"/></svg>' };
            await startCinema({ promotional });
            expect(code().querySelector('img').src).toMatch(/^data:image\/svg\+xml,/);
            const urls = win.fetch.mock.calls.map(([url]) => String(url));
            expect(urls.find(url => url.startsWith('/api/qr'))).toContain(
                encodeURIComponent(promotional.qrCode.url)
            );
        });

        test('shows nothing when it is not available', async () => {
            await startCinema({ promotional });
            expect(code()).toBeNull();
        });
    });
});

describe('a title that is on its way', () => {
    const dayIn = days => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);
    const words = (day, year) =>
        new Date(day).toLocaleDateString(undefined, {
            day: 'numeric',
            month: 'long',
            ...(year && { year: 'numeric' }),
            timeZone: 'UTC',
        });
    const film = {
        ...movies(1)[0],
        comingSoon: true,
        releaseKind: 'cinema',
        tagline: 'A film',
        year: 2031,
    };
    const text = selector => win.document.querySelector(selector)?.textContent || '';

    async function startCinema(cinema, item) {
        const config = { cinemaMode: true, cinema };
        createPage('cinema', '<div id="poster-wrapper"><div id="poster"></div></div>', {
            '/get-config': () => ({ body: config }),
            '/get-media': () => ({ body: [item] }),
            sessions: () => ({ body: { sessions: [] } }),
            '/api/qr': () => ({ status: 404 }),
        });
        win.appConfig = config;
        win.eval(read('cinema/cinema-display.js'));
        win.document.dispatchEvent(new win.Event('DOMContentLoaded'));
        await jest.advanceTimersByTimeAsync(1000);
    }

    test('says so with the day in words, wherever the screen is', () => {
        jest.setSystemTime(new Date(2030, 5, 15, 12));
        createPage('screensaver', '', {});
        win.Date = Date; // The clock of the test
        const say = item => win.PosterramaCore.comingSoonText({ ...film, ...item });
        expect(say({ releaseDate: '2030-07-01' })).toBe(`Coming soon · ${words('2030-07-01')}`);
        expect(say({ releaseDate: '2030-06-15' })).toBe(`Coming soon · ${words('2030-06-15')}`);
        expect(say({ releaseDate: '2031-01-01' })).toBe(
            `Coming soon · ${words('2031-01-01', true)}`
        );
        expect(say({ releaseDate: new Date(2030, 5, 16, 1).toISOString() })).toBe(
            `Coming soon · ${words('2030-06-16')}`
        );
        // Past, unknown, or a title of the library that has a date too
        expect(say({ releaseDate: '2030-06-14' })).toBe('');
        expect(say({ releaseDate: new Date(2030, 5, 15, 11).toISOString() })).toBe('');
        expect(say({ releaseDate: 'soon' })).toBe('');
        expect(say({ releaseDate: '2030-07-01', comingSoon: undefined })).toBe('');
        expect(win.PosterramaCore.comingSoonText(null)).toBe('');
    });

    test('cinema says it in the header, in the words of the owner when there are any', async () => {
        const releaseDate = dayIn(20);
        const header = { enabled: true, text: 'Now Playing' };
        const footer = { enabled: true, type: 'tagline' };
        await startCinema({ header, footer }, { ...film, releaseDate });
        expect(text('.cinema-header')).toMatch(/^Coming soon · \d*/);
        expect(text('.cinema-header')).not.toContain('Now Playing');
        expect(text('.cinema-footer')).toBe('A film');

        header.contextHeaders = { enabled: true, default: 'Now Playing', comingSoon: 'Soon here' };
        await startCinema({ header, footer }, { ...film, releaseDate });
        expect(text('.cinema-header')).toMatch(/^Soon here · /);

        await startCinema({ header, footer }, movies(1)[0]);
        expect(text('.cinema-header')).toBe('Now Playing');
    });

    test.each([
        ['tagline', '.cinema-footer-tagline'],
        ['marquee', '.cinema-footer-marquee-content'],
        ['metadata', '.cinema-movie-details .coming-soon'],
    ])('without a header it is in the footer: %s', async (type, place) => {
        const footer = { enabled: true, type };
        const header = { enabled: false };
        await startCinema({ header, footer }, { ...film, releaseDate: dayIn(20) });
        expect(text(place)).toMatch(/^Coming soon · /);
        await startCinema({ header, footer }, movies(1)[0]);
        expect(text('.cinema-footer')).not.toContain('Coming soon');
    });

    test('the screensaver says it in the place of the tagline', async () => {
        const show = async item => {
            createPage(
                'screensaver',
                '<div id="layer-a" class="screensaver-layer"></div>' +
                    '<div id="layer-b" class="screensaver-layer"></div>' +
                    '<div id="info-container"><p id="tagline"></p></div>',
                {}
            );
            win.appConfig = { transitionIntervalSeconds: 60 };
            win.mediaQueue = [item];
            win.eval(read('screensaver/screensaver.js'));
            win.PosterramaScreensaver.start();
            await jest.advanceTimersByTimeAsync(5000);
            return text('#tagline');
        };
        expect(await show({ ...film, releaseDate: dayIn(20) })).toMatch(/^Coming soon · /);
        expect(await show({ ...film, comingSoon: false })).toBe('A film');
    });
});

describe('screensaver', () => {
    test('a media refresh keeps the current item and an unchanged config does nothing', async () => {
        const config = { transitionIntervalSeconds: 10, transitionEffect: 'fade' };
        createPage(
            'screensaver',
            '<div id="layer-a" class="screensaver-layer"></div>' +
                '<div id="layer-b" class="screensaver-layer"></div>',
            {}
        );
        win.appConfig = config;
        win.mediaQueue = movies(5);
        win.eval(read('screensaver/screensaver.js'));
        win.PosterramaScreensaver.start();
        await jest.advanceTimersByTimeAsync(5000);

        const current = win.__posterramaCurrentMediaId;
        expect(current).toBeTruthy();
        const layers = win.document.body.innerHTML;
        win.PosterramaScreensaver.updateMediaQueue(movies(8));
        update({ ...config });
        await jest.advanceTimersByTimeAsync(1000);
        expect(win.mediaQueue).toHaveLength(8);
        expect(win.__posterramaCurrentMediaId).toBe(current);
        expect(win.document.body.innerHTML).toBe(layers);
    });

    describe('item details', () => {
        async function show(item) {
            createPage(
                'screensaver',
                '<div id="layer-a" class="screensaver-layer"></div>' +
                    '<div id="layer-b" class="screensaver-layer"></div>' +
                    '<img id="clearlogo"><div id="info-container"><div id="poster-wrapper">' +
                    '<div id="poster"></div></div><span id="rating"></span>' +
                    '<span id="content-rating"></span></div>',
                {}
            );
            win.appConfig = { showRottenTomatoes: true, transitionIntervalSeconds: 60 };
            win.mediaQueue = [{ ...movies(1)[0], ...item }];
            win.eval(read('screensaver/screensaver.js'));
            win.PosterramaScreensaver.start();
            await jest.advanceTimersByTimeAsync(5000);
        }
        const el = id => win.document.getElementById(id);

        test.each([
            [{ rating: '93%', icon: 'fresh' }, 'rt-fresh.svg'],
            [{ score: 90, icon: 'certified-fresh' }, 'rt-certified-fresh.svg'],
            [{ score: 35, icon: 'rotten' }, 'rt-rotten.svg'],
            [{ rating: 70 }, 'rt-fresh.svg'],
        ])('Rotten Tomatoes %j shows %s', async (rottenTomatoes, icon) => {
            await show({ rottenTomatoes });
            expect(el('rt-icon').getAttribute('src')).toBe(`/icons/${icon}`);
            expect(el('rt-badge').style.display).toBe('block');

            el('rt-icon').dispatchEvent(new win.Event('error'));
            await jest.advanceTimersByTimeAsync(9000);
            expect(el('rt-badge').style.display).toBe('none');
        });

        test('nothing is shown for missing ratings and logos', async () => {
            await show({});
            expect(el('rating').textContent).toBe('');
            expect(el('rt-badge').style.display).toBe('none');
            expect(el('clearlogo').style.opacity).toBe('0');
        });

        test.each([
            [7.4, '7.4'],
            ['8', '8.0'],
            [83, '8.3'],
            [0, ''],
        ])('rating %p is shown as %p', async (rating, text) => {
            await show({ rating, contentRating: 'PG-13' });
            expect(el('rating').textContent).toBe(text);
            expect(el('content-rating').textContent).toBe('PG-13');
        });

        test('a logo shows once loaded and disappears when it is broken', async () => {
            await show({ clearLogoUrl: '/logo.png' });
            expect(el('clearlogo').style.opacity).toBe('0');
            el('clearlogo').dispatchEvent(new win.Event('load'));
            expect(el('clearlogo').style.opacity).toBe('1');
            el('clearlogo').dispatchEvent(new win.Event('error'));
            await jest.advanceTimersByTimeAsync(5000);
            expect(el('clearlogo').style.opacity).toBe('0');
        });
    });

    describe('pin, sync and options', () => {
        const el = id => win.document.getElementById(id);
        const current = () => win.__posterramaCurrentMediaId;
        async function startScreen(config = {}, media = movies(6)) {
            createPage(
                'screensaver',
                '<div id="layer-a"></div><div id="layer-b"></div><div id="clock-widget-container">' +
                    '<span id="time-hours"></span><span id="time-ampm"></span></div>',
                {}
            );
            win.appConfig = { transitionIntervalSeconds: 10, transitionEffect: 'fade', ...config };
            win.mediaQueue = media;
            win.eval(read('screensaver/screensaver.js'));
            win.PosterramaScreensaver.start();
            await jest.advanceTimersByTimeAsync(2000);
        }
        const tick = (slot, extra) =>
            win.__posterramaOnSyncTick({
                serverTime: slot * 10000 - 600,
                periodMs: 10000,
                nextAt: slot * 10000,
                ...extra,
            });

        test('a pinned item stays until it is unpinned or skipped', async () => {
            await startScreen();
            const pinned = current();
            win.__posterramaPlayback.pin();
            expect(win.__posterramaPinned).toBe(true);
            expect(win.__posterramaPinnedMediaId).toBe(pinned);
            await jest.advanceTimersByTimeAsync(60000);
            expect(current()).toBe(pinned);

            win.__posterramaPlayback.unpin();
            expect(win.__posterramaPinned).toBe(false);
            await jest.advanceTimersByTimeAsync(11000);
            expect(current()).not.toBe(pinned);

            win.__posterramaPlayback.pin();
            win.__posterramaPlayback.next();
            expect(win.__posterramaPinned).toBe(false);
        });

        test('synced screens show the same items, whatever the order of their list', async () => {
            const runs = [];
            for (const media of [movies(6), movies(6).reverse()]) {
                await startScreen({}, media);
                const shown = [];
                for (let slot = 600; slot < 606; slot++) {
                    tick(slot);
                    await jest.advanceTimersByTimeAsync(599);
                    const before = current();
                    await jest.advanceTimersByTimeAsync(2);
                    shown.push(current());
                    if (slot > 600) expect(before).toBe(shown[shown.length - 2]);
                    await jest.advanceTimersByTimeAsync(8000);
                }
                runs.push(shown);
                win.PosterramaScreensaver.stop();
            }
            expect(runs[0]).toEqual(runs[1]);
            expect(new Set(runs[0]).size).toBe(6);
        });

        test.each([
            ['sync is off', { syncEnabled: false }, {}],
            ['the change is too far away', { syncAlignMaxDelayMs: 100 }, {}],
            ['the screen has its own interval', {}, { periodMs: 15000 }],
        ])('a tick is ignored when %s', async (_name, config, extra) => {
            await startScreen(config);
            const before = current();
            tick(601, extra);
            await jest.advanceTimersByTimeAsync(2000);
            expect(current()).toBe(before);
        });

        test('the global scale applies to every element', async () => {
            await startScreen({ uiScaling: { global: 200, content: 50, clock: 150 } });
            const scale = name => win.document.documentElement.style.getPropertyValue(name);
            expect(scale('--content-scale')).toBe('1');
            expect(scale('--clock-scale')).toBe('3');
            expect(scale('--clearlogo-scale')).toBe('2');
        });

        test('the 12-hour clock says AM or PM', async () => {
            await startScreen({ clockFormat: '12h' });
            expect(el('time-ampm').textContent).toMatch(/^[AP]M$/);
            await startScreen({ clockFormat: '24h' });
            expect(el('time-ampm').textContent).toBe('');
        });
    });

    test('the page is only marked as in use after mouse movement or touch', () => {
        createPage('screensaver', '', {});
        const active = () => win.document.body.classList.contains('pointer-active');
        const move = screenX =>
            win.document.body.dispatchEvent(
                new win.MouseEvent('mousemove', { bubbles: true, screenX })
            );
        expect(active()).toBe(false);
        move(5);
        expect(active()).toBe(true);
        jest.advanceTimersByTime(3000);
        expect(active()).toBe(false);
        // Sent by the browser when the page changes under a mouse that lies still
        move(5);
        expect(active()).toBe(false);
        win.document.body.dispatchEvent(new win.Event('touchstart', { bubbles: true }));
        expect(active()).toBe(true);
    });
});
