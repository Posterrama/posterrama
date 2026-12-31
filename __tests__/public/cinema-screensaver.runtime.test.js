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
        const answer = key ? responses[key](String(url)) : { status: 404 };
        const { status = 200, body = {}, wait = 0 } = answer;
        if (wait) await new Promise(resolve => global.setTimeout(resolve, wait));
        return {
            url: answer.url || String(url),
            blob: async () => ({}),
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

/** Titles as Plex gives them, with a key and no id; the last one is not among those on this page */
const keyed = movies(6).map(({ id: _, ...item }) => item);
const elsewhere = keyed.at(-1);

const update = patch =>
    win.dispatchEvent(new win.CustomEvent('settingsUpdated', { detail: { settings: patch } }));

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
    jest.useRealTimers();
    if (dom) dom.window.close();
});

// What the image address of the server answers: the image, late, or its replacement
let images;
const image = url => {
    const [, name] = url.match(/path=\/(\w+)/) || [];
    if (images.broken.some(start => name.startsWith(start))) return { url: '/fallback-poster.png' };
    return { wait: images.wait };
};
beforeEach(() => {
    images = { broken: [], wait: 0 };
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

    async function startCinema(overrides = {}, prepare = () => {}) {
        const config = { cinemaMode: true, cinema: { ...cinema, ...overrides } };
        createPage('cinema', '<div id="poster-wrapper"><div id="poster"></div></div>', {
            '/get-config': () => ({ body: config }),
            '/get-media': () => media,
            sessions: () => sessions,
            '/api/qr': () => qr,
            '/image?': image,
        });
        win.appConfig = config;
        prepare();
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

    test('the pause sign goes when its setting is turned off, and comes back', async () => {
        const config = await startCinema();
        win.__posterramaPlayback.pause();
        const isShown = () =>
            win.document.querySelector('.cinema-pause-indicator').classList.contains('visible');
        expect(isShown()).toBe(true);
        for (const enabled of [false, true]) {
            config.pauseIndicator = { enabled };
            update(config);
            expect(isShown()).toBe(enabled);
        }
    });

    test('shows a poster and escapes configured text', async () => {
        await startCinema();
        expect(poster()).toContain('/image?server=Plex');
        expect(header().textContent).toContain('<b>');
        expect(header().querySelector('b')).toBeNull();
    });

    test.each([
        ['at home', {}, true],
        ['on the public page', { isPublicSite: true }, false],
    ])('counts the poster %s: %j', async (_name, more, counts) => {
        await startCinema({}, () => Object.assign(win.appConfig, more));
        const counted = win.fetch.mock.calls.some(([url]) => /track-display/.test(url));
        expect(counted).toBe(counts);
    });

    test.each([
        ['emptied on purpose', { header: { text: '' }, footer: { marqueeText: '' } }, '', ''],
        [
            'emptied, with texts for the moment',
            { header: { text: 'A', contextHeaders: { enabled: true, default: '' } } },
            '',
            'Feature Presentation',
        ],
        ['not in the settings', {}, 'Now Playing', 'Feature Presentation'],
    ])('texts %s', async (_name, texts, above, below) => {
        await startCinema({
            header: { enabled: true, ...texts.header },
            footer: { enabled: true, type: 'marquee', ...texts.footer },
        });
        expect(header().textContent).toBe(above);
        const marquee = win.document.querySelector('.cinema-footer-marquee-content');
        expect(marquee.textContent).toBe(below);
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

    describe('while sessions cannot be read', () => {
        const playing = {
            body: { sessions: [{ ratingKey: '1', title: 'A', type: 'movie', thumb: '/on-now' }] },
        };
        const isPlaying = () => decodeURIComponent(poster()).includes('/on-now');
        beforeEach(async () => {
            sessions = playing;
            await startCinema({ nowPlaying: { enabled: true, updateIntervalSeconds: 15 } });
            await jest.advanceTimersByTimeAsync(5000);
            expect(isPlaying()).toBe(true);
        });

        test('one or two failures do not end Now Playing', async () => {
            sessions = { status: 500 };
            await jest.advanceTimersByTimeAsync(30000);
            expect(isPlaying()).toBe(true);
            sessions = playing;
            await jest.advanceTimersByTimeAsync(15000);
            sessions = { status: 502 };
            await jest.advanceTimersByTimeAsync(30000);
            expect(isPlaying()).toBe(true);
        });

        test('three failures in a row do', async () => {
            sessions = { status: 500 };
            await jest.advanceTimersByTimeAsync(50000);
            expect(isPlaying()).toBe(false);
        });

        test('an answer without sessions ends it at once', async () => {
            sessions = { body: { sessions: [] } };
            await jest.advanceTimersByTimeAsync(17000);
            expect(isPlaying()).toBe(false);
        });
    });

    describe('changing the poster', () => {
        test('the old one stays until the new one has loaded', async () => {
            await startCinema();
            const before = poster();
            images.wait = 8000;
            win.__posterramaPlayback.next();
            await jest.advanceTimersByTimeAsync(7000);
            expect(poster()).toBe(before);
            await jest.advanceTimersByTimeAsync(2000);
            expect(poster()).not.toBe(before);
            expect(poster()).not.toContain('quality=30');
        });

        test('the admin can show any film in its preview', async () => {
            media = { body: keyed.slice(0, 5) };
            await startCinema();
            for (const film of [keyed[3], keyed[1], elsewhere, keyed[4]]) {
                win.__posterramaPlayback.show(film);
                await jest.advanceTimersByTimeAsync(3000);
                expect(poster()).toContain(film.posterUrl.split('path=')[1]);
            }
            const last = poster();
            win.__posterramaPlayback.show(undefined);
            await jest.advanceTimersByTimeAsync(3000);
            expect(poster()).toBe(last);
        });

        test('posters that cannot be loaded are skipped', async () => {
            await startCinema();
            const number = () => Number(poster().match(/\/p(\d)/)[1]);
            const left = (number() + 1) % 5;
            images.broken = [0, 1, 2, 3, 4].filter(n => n !== left).map(n => `p${n}`);
            win.__posterramaPlayback.next();
            await jest.advanceTimersByTimeAsync(10000);
            expect(number()).toBe(left);
        });

        test('is asked for no larger than the screen needs', async () => {
            await startCinema({}, () => {
                Object.defineProperty(win, 'innerWidth', { value: 1920 });
                Object.defineProperty(win, 'innerHeight', { value: 1080 });
            });
            expect(poster()).toMatch(/&width=720"?\)$/);
        });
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

    describe('intermission', () => {
        const plays = state => {
            const film = { ratingKey: '1', title: 'A', type: 'movie', thumb: '/a', state };
            sessions = {
                body: { sessions: [{ ...film, duration: 6000000, viewOffset: 1500000 }] },
            };
        };
        const script = () => win.document.querySelector('script[src*="intermission.js"]');
        const later = () => jest.advanceTimersByTimeAsync(20000);
        const start = async more => {
            await startCinema({ nowPlaying: { enabled: true, ...more } });
            await later();
        };

        test('stays away until somebody chooses it', async () => {
            plays('paused');
            await start();
            expect(script()).toBeNull();
        });

        test('comes when the film is paused, and goes when it plays or ends', async () => {
            plays('playing');
            await start({ intermission: true, intermissionText: 'Popcorn' });
            const stage = { show: jest.fn(), hide: jest.fn() };
            win.PosterramaIntermission = stage;
            script().onload();
            await later();
            expect(stage.show).not.toHaveBeenCalled();

            plays('paused');
            await later();
            expect(stage.show).toHaveBeenLastCalledWith(
                expect.objectContaining({ text: 'Popcorn', length: 6000000, position: 1500000 })
            );
            for (const next of [
                () => plays('playing'),
                () => (sessions = { body: { sessions: [] } }),
            ]) {
                plays('paused');
                await later();
                stage.hide.mockClear();
                next();
                await later();
                expect(stage.hide).toHaveBeenCalled();
            }
        });
    });

    describe('details of a film, as the server gives them', () => {
        const film = {
            ...movies(1)[0],
            runtimeMs: 7560000,
            audienceRating: 7,
            rottenTomatoes: { score: 93, icon: 'certified-fresh', originalScore: 9.3 },
        };
        const show = async (item, overrides) => {
            media = { body: [{ ...film, ...item }] };
            await startCinema(overrides);
        };
        const text = selector => win.document.querySelector(selector)?.textContent.trim();
        const specs = () =>
            [...win.document.querySelectorAll('.cinema-spec-item')].map(el => el.textContent);
        // As older versions stored it
        const contextHeaders = { enabled: true, certifiedFresh: 'Certified Fresh' };

        test('length in hours and minutes', async () => {
            await show();
            expect(text('.runtime')).toBe('2h 6m');
        });

        test.each([
            [7.4567, '7.5'],
            [7, '7.0'],
            ['8.25', '8.3'],
            [80, '8.0'], // A game: out of 100
            [0, undefined],
            [undefined, undefined],
        ])('a rating of %p is shown as %p', async (rating, shown) => {
            await show({ rating, rottenTomatoes: null }, { promotional: { showRating: true } });
            expect(text('.cinema-detail-item.rating')).toBe(shown && `★ ${shown}`);
            expect(text('.cinema-rating-badge .rating-value')).toBe(shown);
        });

        test.each([
            [{ score: 93 }, 7, '93%', true],
            [{ score: 59 }, 9.6, '59%', false],
            [null, 95, undefined, false],
        ])('Rotten Tomatoes %j with audience rating %p', async (rt, audience, badge, acclaimed) => {
            await show(
                { rottenTomatoes: rt, audienceRating: audience },
                {
                    promotional: { showRating: true, showAwardsBadge: true },
                    header: { ...cinema.header, contextHeaders },
                }
            );
            expect(text('.cinema-rating-badge .rating-value')).toBe(badge);
            expect(!!text('.cinema-awards-badge')).toBe(acclaimed);
            expect(header().textContent.includes('Highly Rated')).toBe(acclaimed);
            expect(header().textContent).not.toContain('Certified');
        });

        test('an own text for 90% or more stays', async () => {
            const own = { enabled: true, certifiedFresh: 'A gem' };
            await show(
                { rottenTomatoes: { score: 93 } },
                { header: { ...cinema.header, contextHeaders: own } }
            );
            expect(header().textContent).toBe('A gem');
        });

        test.each([
            [{ aspectRatio: '2.39:1' }, '2.39:1'],
            [{ aspectRatio: '1.85' }, '1.85:1'],
            [{ mediaStreams: [{ aspectRatio: 2.35 }] }, '2.35:1'],
            [{ videoStreams: [{ aspectRatio: 1.78 }] }, '1.78:1'],
        ])('picture shape of %j', async (item, shown) => {
            await show(item, { metadata: { specs: { showAspectRatio: true } } });
            expect(specs()).toContain(shown);
        });

        test.each([
            [{ codec: 'truehd', title: 'Dolby TrueHD Atmos 7.1' }, 'Dolby Atmos'],
            [{ codec: 'truehd', title: 'English' }, 'Dolby TrueHD'],
            [{ codec: 'eac3', title: 'Dolby Digital Plus Atmos' }, 'Dolby Atmos'],
            [{ codec: 'dca', codecProfile: 'ma' }, 'DTS-HD MA'],
            [{ codec: 'dca' }, 'DTS'],
        ])('sound of %j', async (track, shown) => {
            await show({ audioTracks: [track] });
            expect(specs()).toEqual([shown]);
        });
    });

    // jsdom has no layout: every line of the footer is 1.5 units high here, as on a real screen
    describe.each([
        [1920, 1080],
        [965, 1137],
        [1024, 768],
    ])('footer on %ix%i', (width, height) => {
        const root = () => win.document.documentElement;
        const px = name => parseFloat(root().style.getPropertyValue(name));
        const plot = () => win.document.querySelector('.cinema-movie-plot');
        let bottom;
        const start = async (lines, plotLines) => {
            media = { body: [{ ...movies(1)[0], overview: 'A story.', year: 2008 }] };
            const layout = () => {
                Object.defineProperty(win, 'innerWidth', { value: width });
                Object.defineProperty(win, 'innerHeight', { value: height });
                win.Element.prototype.getBoundingClientRect = function () {
                    if (this.className.includes('cinema-footer '))
                        return {
                            top: height - px('--poster-bottom'),
                            bottom: height,
                            height: px('--poster-bottom'),
                            left: 0,
                            right: width,
                        };
                    const unit = parseFloat(
                        this.closest('.cinema-footer').style.getPropertyValue('--footer-unit')
                    );
                    const shown = plot().style.getPropertyValue('--plot-lines') || plotLines;
                    const high = unit * 1.5 * (lines + Number(shown));
                    const middle = height - px('--poster-bottom') / 2;
                    bottom = middle + high / 2;
                    return { top: middle - high / 2, bottom, left: 0, right: width };
                };
            };
            await startCinema({ metadata: { showPlot: true } }, layout);
        };

        test('keeps the usual bar as long as the text fits', async () => {
            await start(0, 1);
            const usual = Math.round(Math.min(width, height) * 0.11);
            expect(px('--poster-bottom')).toBe(usual);
            expect(plot().className).toBe('cinema-movie-plot');
        });

        test.each([
            [4, 8],
            [6, 30],
        ])('keeps %i lines and a plot of %i lines inside the screen', async (lines, plotLines) => {
            await start(lines, plotLines);
            expect(bottom).toBeLessThanOrEqual(height);
            expect(px('--poster-top') + px('--poster-height') + px('--poster-bottom')).toBe(height);
        });
    });

    describe('the details below the poster', () => {
        const all = {
            showPlot: true,
            showCast: true,
            showDirector: true,
            showStudioLogo: true,
            showGenre: true,
            showCertification: true,
        };
        const film = {
            year: 2008,
            runtimeMs: 7560000,
            contentRating: 'PG',
            genres: ['Drama', 'Comedy', 'Music', 'War'],
            directors: ['One Director'],
            studios: ['One Studio'],
            cast: [{ name: 'First Actor' }, { name: 'Second Actor' }],
            overview: 'A story. And more of it. And the end.',
            qualityLabel: '4K',
            audioTracks: [{ codec: 'eac3', channels: 6 }],
        };
        const show = async (item, metadata = all) => {
            media = { body: [{ ...movies(1)[0], ...item }] };
            await startCinema({ metadata });
            return [...win.document.querySelectorAll('.cinema-line, .cinema-movie-plot')].map(el =>
                [...(el.children.length ? el.children : [el])].map(one => one.textContent.trim())
            );
        };

        test('are on the same lines with every film', async () => {
            expect(await show(film)).toEqual([
                ['2008', '2h 6m', 'PG', 'Drama', 'Comedy', 'Music'],
                ['Director: One Director', 'Studio: One Studio'],
                ['Cast: First Actor, Second Actor'],
                ['A story. And more of it.'],
            ]);
            const size = () => [
                win.document
                    .querySelector('.cinema-footer')
                    .style.getPropertyValue('--footer-unit'),
                win.document.documentElement.style.getPropertyValue('--poster-height'),
            ];
            const full = size();
            expect(await show({ year: 1999 })).toEqual([['1999']]);
            expect(size()).toEqual(full);
        });

        test.each([
            [undefined, 'icons-text'],
            ['icons-only', 'icons-text'],
            ['dark-glass', 'glass'],
            ['glass', 'glass'],
        ])('picture and sound stored as %p are shown as %p', async (style, shown) => {
            await show(film, { ...all, specs: { style } });
            const specs = win.document.querySelector('.cinema-footer-specs');
            expect(specs.className).toBe(`cinema-footer-specs ${shown}`);
            expect([...specs.children].map(el => el.textContent)).toEqual([
                '4K',
                'Dolby Digital+ 5.1',
            ]);
        });
    });

    test('the starfield has no more pixels at 4K than at 1080p', async () => {
        const size = async (width, height) => {
            await startCinema({ background: { mode: 'starfield' } }, () => {
                win.innerWidth = width;
                win.innerHeight = height;
            });
            // Every layer, without the bit it drifts over
            const layers = [...win.document.querySelectorAll('#cinema-starfield canvas')];
            expect(layers.length).toBeGreaterThan(0);
            const sizes = layers.map(({ width: w, height: h }) => `${w},${Math.round(h / 1.06)}`);
            expect(new Set(sizes).size).toBe(1);
            return sizes[0].split(',').map(Number);
        };
        expect(await size(1920, 1080)).toEqual([1920, 1080]);
        expect(await size(1366, 768)).toEqual([1366, 768]);
        expect(await size(3840, 2160)).toEqual([1920, 1080]);
        expect(await size(2160, 3840)).toEqual([1080, 1920]);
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
        const season = { releaseDate: '2030-07-01', releaseSeason: 2, releaseEpisode: 1 };
        expect(say(season)).toBe(`New season · ${words('2030-07-01')}`);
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
                { '/image?': image }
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
    test('the pause sign goes when its setting is turned off, and comes back', async () => {
        createPage('screensaver', '<div id="layer-a"></div><div id="layer-b"></div>', {
            '/image?': image,
        });
        win.appConfig = { transitionIntervalSeconds: 10 };
        win.mediaQueue = movies(5);
        win.eval(read('screensaver/screensaver.js'));
        win.PosterramaScreensaver.start();
        await jest.advanceTimersByTimeAsync(1000);
        win.__posterramaPlayback.pause();
        const seen = () =>
            [...win.document.querySelectorAll('.screensaver-pause-indicator')].map(
                sign => sign.style.visibility
            );
        expect(seen()).toEqual(['visible']);
        win.appConfig.pauseIndicator = { enabled: false };
        update(win.appConfig);
        expect(seen()).toEqual(['hidden']);
        win.appConfig.pauseIndicator = { enabled: true };
        update(win.appConfig);
        expect(seen()).toEqual(['visible']);
    });

    test('a media refresh keeps the current item and an unchanged config does nothing', async () => {
        const config = { transitionIntervalSeconds: 10, transitionEffect: 'fade' };
        createPage(
            'screensaver',
            '<div id="layer-a" class="screensaver-layer"></div>' +
                '<div id="layer-b" class="screensaver-layer"></div>',
            { '/image?': image }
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

    describe('with one title', () => {
        /** Counts how often a title comes in */
        async function run(ownPosters) {
            createPage('screensaver', '<div id="layer-a"></div><div id="layer-b"></div>', {
                '/image?': image,
            });
            win.appConfig = { transitionIntervalSeconds: 10, transitionEffect: 'fade', ownPosters };
            win.mediaQueue = movies(1);
            win.eval(read('screensaver/screensaver.js'));
            win.PosterramaScreensaver.start();
            await jest.advanceTimersByTimeAsync(5000);
            win.fetch.mockClear();
        }
        const entrances = () =>
            win.fetch.mock.calls.filter(([url]) => /track-display/.test(url)).length;

        test('it stays, until something about it or the effect changes', async () => {
            await run();
            const layers = win.document.body.innerHTML;
            await jest.advanceTimersByTimeAsync(60000);
            expect(win.document.body.innerHTML).toBe(layers);
            expect(entrances()).toBe(0);

            win.PosterramaScreensaver.updateMediaQueue([{ ...movies(1)[0], tagline: 'New' }]);
            await jest.advanceTimersByTimeAsync(30000);
            expect(entrances()).toBe(1);

            win.appConfig.transitionEffect = 'slide';
            update(win.appConfig);
            await jest.advanceTimersByTimeAsync(30000);
            expect(entrances()).toBe(2);

            win.__posterramaPlayback.next();
            await jest.advanceTimersByTimeAsync(3000);
            expect(entrances()).toBe(3);
        });

        test('it stays when the server says that it is time', async () => {
            await run();
            for (let i = 1; i <= 5; i++) {
                const now = Date.now();
                win.PosterramaScreensaver.onSyncTick({
                    serverTime: now,
                    nextAt: Math.ceil((now + 1) / 10000) * 10000,
                    periodMs: 10000,
                });
                await jest.advanceTimersByTimeAsync(10000);
            }
            expect(entrances()).toBe(0);
        });

        test('own posters still come, and the title after them', async () => {
            const pictures = [{ title: 'A', url: '/own-posters/A.jpg' }];
            await run({ enabled: true, every: 2, order: 'in-turn', pictures });
            const seen = [];
            for (let i = 0; i < 6; i++) {
                await jest.advanceTimersByTimeAsync(10000);
                seen.push(win.PosterramaCore.isOwnPosterShown());
            }
            expect(seen.filter(Boolean)).toHaveLength(2);
            expect(seen.join()).not.toContain('true,true');
        });
    });

    test('the small poster changes once it has loaded, and broken ones are skipped', async () => {
        createPage(
            'screensaver',
            '<div id="layer-a"></div><div id="layer-b"></div>' +
                '<div id="poster-wrapper"><div id="poster"></div></div>',
            { '/image?': image }
        );
        win.appConfig = { transitionIntervalSeconds: 600, transitionEffect: 'fade' };
        win.mediaQueue = movies(5);
        win.eval(read('screensaver/screensaver.js'));
        win.PosterramaScreensaver.start();
        await jest.advanceTimersByTimeAsync(5000);
        const poster = () => win.document.getElementById('poster').style.backgroundImage;
        const before = poster();
        expect(before).toContain('/p');

        images.wait = 4000;
        win.PosterramaScreensaver.showNextBackground({ forceNext: true });
        await jest.advanceTimersByTimeAsync(7000);
        expect(poster()).toBe(before);
        await jest.advanceTimersByTimeAsync(3000);
        const second = poster();
        expect(second).not.toBe(before);
        expect(second).not.toContain('quality=30');

        // Only the first poster is left
        images.wait = 0;
        const name = before.match(/p\d/)[0];
        images.broken = ['p0', 'p1', 'p2', 'p3', 'p4'].filter(p => p !== name);
        for (let i = 0; i < 4 && poster() !== before; i++) {
            win.PosterramaScreensaver.showNextBackground({ forceNext: true });
            await jest.advanceTimersByTimeAsync(3000);
        }
        expect(poster().match(/p\d/)[0]).toBe(name);
    });

    test('the replacement for missing artwork never fills the screen', async () => {
        createPage('screensaver', '<div id="layer-a"></div><div id="layer-b"></div>', {
            '/image?': image,
        });
        win.appConfig = { transitionIntervalSeconds: 600, transitionEffect: 'fade' };
        win.mediaQueue = movies(5);
        win.eval(read('screensaver/screensaver.js'));
        images.broken = ['b0', 'b1', 'b2', 'b3', 'p0', 'p1'];
        win.PosterramaScreensaver.start();
        const seen = new Set();
        for (let i = 0; i < 12; i++) {
            await jest.advanceTimersByTimeAsync(3000);
            const shown = win.activeLayer.style.backgroundImage.match(/[bp]\d/)[0];
            // The poster of the title that is shown, not of another one
            expect(shown[1]).toBe(win.__posterramaCurrentMediaId.at(-1));
            seen.add(shown);
            win.PosterramaScreensaver.showNextBackground({ forceNext: true });
        }
        expect([...seen].sort()).toEqual(['b4', 'p2', 'p3']);
    });

    test('a long title gets smaller and then shorter, so that it stays on the screen', async () => {
        createPage(
            'screensaver',
            '<div id="layer-a"></div><div id="layer-b"></div><div id="info-container">' +
                '<div id="text-wrapper"><h1 id="title"></h1><p id="tagline"></p></div></div>',
            { '/image?': image }
        );
        // Here a scale of 100% is just that
        Object.assign(win, { innerWidth: 1920 / 1.5, innerHeight: 1080 / 1.5 });
        const style = win.document.createElement('style');
        style.textContent = '#title { font-size: 50px } #info-container { padding-bottom: 50px }';
        win.document.head.append(style);
        // A page of 720 high, in a column where 20 letters of 50px fit
        const { title, tagline } = Object.fromEntries(
            ['title', 'tagline'].map(id => [id, win.document.getElementById(id)])
        );
        const size = () => parseFloat(win.getComputedStyle(title).fontSize);
        const height = (element, value) =>
            ['offsetHeight', 'clientHeight'].forEach(name =>
                Object.defineProperty(element, name, { get: value })
            );
        const titleHeight = () => {
            const lines = Math.ceil((title.textContent.length * size()) / 1000);
            return Math.min(lines, Number(title.style.webkitLineClamp) || lines) * size();
        };
        const getStyle = win.getComputedStyle.bind(win);
        win.getComputedStyle = element =>
            element === title
                ? { fontSize: getStyle(title).fontSize, lineHeight: getStyle(title).fontSize }
                : getStyle(element);
        const textHeight = () => titleHeight() + (tagline.style.display === 'none' ? 0 : 90);
        height(title, titleHeight);
        height(win.document.getElementById('text-wrapper'), textHeight);
        height(win.document.getElementById('info-container'), () => 670);

        const show = async (letters, scale) => {
            win.appConfig = { transitionIntervalSeconds: 600, uiScaling: { global: scale } };
            win.mediaQueue = [{ ...movies(1)[0], title: 'x'.repeat(letters) }];
            win.PosterramaScreensaver.showNextBackground({ forceNext: true });
            await jest.advanceTimersByTimeAsync(3000);
            expect(textHeight() * (scale / 100)).toBeLessThanOrEqual(620);
            return [size(), Number(title.style.webkitLineClamp) || 'whole'];
        };
        win.appConfig = {};
        win.mediaQueue = movies(1);
        win.eval(read('screensaver/screensaver.js'));
        win.PosterramaScreensaver.start();
        await jest.advanceTimersByTimeAsync(3000);
        expect(await show(100, 100)).toEqual([50, 'whole']);
        expect(await show(100, 200)).toEqual([40, 'whole']);
        expect(await show(400, 200)).toEqual([30, 7]);
        // And back again for the next title
        expect(await show(20, 200)).toEqual([50, 'whole']);
    });

    test.each([
        ['The Glass Harbour', false],
        ['Été à Łódź – 2', false],
        ['ガラスの港', true],
        ['Стеклянная гавань', true],
    ])('the letters for %s', async (title, isOther) => {
        createPage(
            'screensaver',
            '<div id="layer-a"></div><div id="layer-b"></div><h1 id="title"></h1>',
            { '/image?': image }
        );
        win.appConfig = { transitionIntervalSeconds: 600 };
        win.mediaQueue = [{ ...movies(1)[0], title }];
        win.eval(read('screensaver/screensaver.js'));
        win.PosterramaScreensaver.start();
        await jest.advanceTimersByTimeAsync(5000);
        const { classList } = win.document.getElementById('title');
        expect(classList.contains('is-other-script')).toBe(isOther);
    });

    test('without any picture it still shows its text', async () => {
        createPage(
            'screensaver',
            '<div id="layer-a"></div><div id="layer-b"></div><h1 id="title"></h1>',
            { '/image?': image }
        );
        win.appConfig = { transitionIntervalSeconds: 600, transitionEffect: 'fade' };
        win.mediaQueue = movies(5);
        images.broken = ['b', 'p'];
        win.eval(read('screensaver/screensaver.js'));
        win.PosterramaScreensaver.start();
        await jest.advanceTimersByTimeAsync(5000);
        expect(win.document.getElementById('title').textContent).toMatch(/^Movie \d$/);
    });

    describe('changing the background', () => {
        const layer = id => win.document.getElementById(id);
        const start = async transitionEffect => {
            createPage(
                'screensaver',
                '<div id="layer-a" class="screensaver-layer"></div>' +
                    '<div id="layer-b" class="screensaver-layer"></div>',
                { '/image?': image }
            );
            win.appConfig = { transitionIntervalSeconds: 600, transitionEffect };
            win.mediaQueue = movies(5);
            win.eval(read('screensaver/screensaver.js'));
            win.PosterramaScreensaver.start();
            await jest.advanceTimersByTimeAsync(5000);
        };
        const next = () => win.PosterramaScreensaver.showNextBackground({ forceNext: true });

        test.each(['fade', 'slide', 'kenburns', 'travel'])(
            '%s: the old one stays whole under the new one until that covers it',
            async effect => {
                await start(effect);
                for (let round = 0; round < 3; round++) {
                    const old = win.activeLayer;
                    const picture = old.style.backgroundImage;
                    next();
                    // Halfway, and the same when somebody already asks for another one
                    for (const again of [false, true]) {
                        if (again) next();
                        await jest.advanceTimersByTimeAsync(300);
                        const coming =
                            old === layer('layer-a') ? layer('layer-b') : layer('layer-a');
                        expect(coming.style.opacity).toBe('1');
                        expect(old.style.opacity).toBe('1');
                        expect(old.style.backgroundImage).toBe(picture);
                        expect(old.style.transform).not.toMatch(/translate3d\(-?[1-9]/);
                        expect(Number(coming.style.zIndex)).toBeGreaterThan(
                            Number(old.style.zIndex)
                        );
                    }
                    await jest.advanceTimersByTimeAsync(3000);
                    expect(win.activeLayer).not.toBe(old);
                    expect(win.activeLayer.style.opacity).toBe('1');
                    expect(old.style.opacity).toBe('0');
                }
            }
        );

        test.each([
            [540, 960],
            [960, 540],
        ])('travelling along never shows an edge at %ix%i', async (width, height) => {
            await start('travel');
            Object.assign(win, { innerWidth: width, innerHeight: height });
            for (let round = 0; round < 20; round++) {
                next();
                await jest.advanceTimersByTimeAsync(3000);
                const { style, classList } = win.activeLayer;
                const value = name => parseFloat(style.getPropertyValue(`--ss-travel-${name}`));
                expect(classList.contains('is-travelling')).toBe(true);
                expect(win.inactiveLayer.classList.contains('is-travelling')).toBe(false);
                expect(value('from-x')).not.toBe(value('to-x'));
                for (const end of ['from', 'to']) {
                    expect(value(`${end}-x`)).toBeLessThanOrEqual(0);
                    expect(value(`${end}-y`)).toBeLessThanOrEqual(0);
                    expect(value(`${end}-x`) + value('width')).toBeGreaterThanOrEqual(width);
                    expect(value(`${end}-y`) + value('height')).toBeGreaterThanOrEqual(height);
                }
            }
        });

        test('slow zoom never moves further than its scale leaves room for', async () => {
            await start('kenburns');
            for (let round = 0; round < 40; round++) {
                next();
                await jest.advanceTimersByTimeAsync(3000);
                const value = name =>
                    win.activeLayer.style.getPropertyValue(`--ss-kb-${name}`).trim();
                for (const end of ['from', 'to'])
                    for (const axis of ['x', 'y']) {
                        const pan = value(`${end}-${axis}`);
                        expect(pan).toMatch(/%$/);
                        const room = (Number(value(`${end}-scale`)) - 1) * 50;
                        expect(Math.abs(parseFloat(pan))).toBeLessThan(room);
                    }
            }
        });

        test.each([
            [undefined, true],
            [true, false],
        ])('counts what it shows, but not on the public page: %s', async (isPublicSite, counts) => {
            await start('fade');
            win.fetch.mockClear();
            win.appConfig.isPublicSite = isPublicSite;
            next();
            await jest.advanceTimersByTimeAsync(3000);
            const counted = win.fetch.mock.calls.some(([url]) => /track-display/.test(url));
            expect(counted).toBe(counts);
        });
    });

    describe('item details', () => {
        async function show(item, texts = '<span id="rating"></span>', settings = {}) {
            createPage(
                'screensaver',
                '<div id="layer-a" class="screensaver-layer"></div>' +
                    '<div id="layer-b" class="screensaver-layer"></div>' +
                    '<img id="clearlogo"><div id="info-container"><div id="poster-wrapper">' +
                    '<div id="poster"></div></div>' +
                    texts +
                    '<span id="content-rating"></span></div>',
                { '/image?': image }
            );
            win.appConfig = {
                showRottenTomatoes: true,
                transitionIntervalSeconds: 60,
                ...settings,
            };
            win.mediaQueue = [{ ...movies(1)[0], ...item }];
            win.eval(read('screensaver/screensaver.js'));
            win.PosterramaScreensaver.start();
            await jest.advanceTimersByTimeAsync(5000);
        }
        const el = id => win.document.getElementById(id);

        test.each([
            [{ rating: '93%', icon: 'fresh' }, 'rt-fresh.svg'],
            [{ score: 90, icon: 'certified-fresh', certified: true }, 'rt-certified-fresh.svg'],
            // Guessed from the score, in posterpacks of an older version
            [{ score: 90, icon: 'certified-fresh' }, 'rt-fresh.svg'],
            [{ rating: 97 }, 'rt-fresh.svg'],
            [{ score: 35, icon: 'rotten' }, 'rt-rotten.svg'],
            [{ rating: 70 }, 'rt-fresh.svg'],
        ])('Rotten Tomatoes %j shows %s', async (rottenTomatoes, icon) => {
            await show({ rottenTomatoes });
            expect(el('rt-icon').getAttribute('src')).toBe(`/icons/${icon}`);
            expect(el('rt-badge').style.display).toBe('');

            el('rt-icon').dispatchEvent(new win.Event('error'));
            await jest.advanceTimersByTimeAsync(9000);
            expect(el('rt-badge').style.display).toBe('none');
        });

        test.each([
            // The rating of Plex is the same score: once is enough
            [{ rating: 8.2, rottenTomatoes: { score: 82 } }, '', '82%'],
            [{ rating: 7.4, rottenTomatoes: { score: 91 } }, '7.4', '91%'],
            // Only fresh or rotten is known
            [{ rating: 7.4, rottenTomatoes: { icon: 'fresh' } }, '7.4', ''],
        ])('the tomato of %j stands in the line of the texts', async (item, rating, score) => {
            await show(item, '<div id="meta-info"><span id="rating"></span></div>');
            expect(el('rt-badge').parentNode.id).toBe('meta-info');
            expect([el('rating').textContent, el('rt-score').textContent]).toEqual([rating, score]);
        });

        test('without texts the tomato stands on the poster', async () => {
            await show(
                { rottenTomatoes: { score: 82 } },
                '<div id="meta-info"><span id="rating"></span></div>',
                { showMetadata: false }
            );
            expect(el('rt-badge').parentNode.id).toBe('poster');
        });

        test.each([
            [[1000, 1414], '0.7072'],
            [[600, 600], '1.0000'],
            [[1920, 1080], ''],
        ])('a poster of %j gets its own shape', async ([width, height], shape) => {
            await show({});
            for (const [name, value] of Object.entries({
                naturalWidth: width,
                naturalHeight: height,
            }))
                Object.defineProperty(win.HTMLImageElement.prototype, name, { get: () => value });
            win.PosterramaScreensaver.showNextBackground({ forceNext: true });
            await jest.advanceTimersByTimeAsync(5000);
            const { style } = win.document.documentElement;
            expect(style.getPropertyValue('--poster-shape')).toBe(shape);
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
                { '/image?': image }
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
            // The key, as in cinema: not every title has an id of its own
            expect(pinned).toMatch(/^plex-m\d$/);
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

        test('the admin can show any film in its preview', async () => {
            await startScreen({ transitionIntervalSeconds: 600 }, keyed.slice(0, 5));
            const title = () => win.__posterramaCurrentMedia.title;
            for (const film of [keyed[3], keyed[1], elsewhere, keyed[4]]) {
                win.__posterramaPlayback.show(film);
                await jest.advanceTimersByTimeAsync(3000);
                expect(title()).toBe(film.title);
            }
            expect(win.mediaQueue).toHaveLength(6);
            win.__posterramaPlayback.show(undefined);
            await jest.advanceTimersByTimeAsync(3000);
            expect(title()).toBe(keyed[4].title);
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
            ['the screen has its own interval', {}, { periodMs: 15000 }],
        ])('a tick is ignored when %s', async (_name, config, extra) => {
            await startScreen(config);
            const before = current();
            tick(601, extra);
            await jest.advanceTimersByTimeAsync(2000);
            expect(current()).toBe(before);
        });

        test('an old setting for waiting does not keep a screen from changing along', async () => {
            await startScreen({ syncAlignMaxDelayMs: 0 });
            const shown = [];
            for (const slot of [601, 602, 603]) {
                tick(slot);
                await jest.advanceTimersByTimeAsync(700);
                shown.push(current());
            }
            expect(new Set(shown).size).toBe(3);
        });

        test('the global scale applies to every element', async () => {
            await startScreen({ uiScaling: { global: 200, content: 50, clock: 150 } });
            const scale = name => Number(win.document.documentElement.style.getPropertyValue(name));
            const screen = scale('--screen-scale');
            expect(scale('--content-scale')).toBeCloseTo(screen);
            expect(scale('--clock-scale')).toBeCloseTo(3 * screen);
            expect(scale('--clearlogo-scale')).toBeCloseTo(2 * screen);
        });

        // The poster is 270 high at a scale of 1
        test.each([
            ['a TV', 960, 540, 0.375],
            ['a laptop', 1366, 768, 0.375],
            ['a monitor', 1920, 1080, 0.375],
            ['a wide monitor', 2560, 1080, 0.375],
            ['a TV of 4K', 3840, 2160, 0.375],
            ['an upright TV', 540, 960, 0.225],
            ['an upright monitor', 2160, 3840, 0.225],
            ['a phone', 390, 844, 0.2],
        ])('%s has its poster in the same proportion', async (_name, width, height, part) => {
            await startScreen({ uiScaling: { content: 150 } });
            win.innerWidth = width;
            win.innerHeight = height;
            win.dispatchEvent(new win.Event('resize'));
            const scale = name => Number(win.document.documentElement.style.getPropertyValue(name));
            expect((scale('--screen-scale') * 270) / height).toBeCloseTo(part, 2);
            expect(scale('--content-scale')).toBeCloseTo(1.5 * scale('--screen-scale'));
            expect(scale('--clock-scale')).toBe(scale('--screen-scale'));
        });

        test('the 12-hour clock says AM or PM', async () => {
            await startScreen({ clockFormat: '12h' });
            expect(el('time-ampm').textContent).toMatch(/^[AP]M$/);
            await startScreen({ clockFormat: '24h' });
            expect(el('time-ampm').textContent).toBe('');
        });
    });

    describe('keeping the screen on', () => {
        const open = async (mode, request) => {
            createPage(mode, '', {});
            Object.defineProperty(win.document, 'visibilityState', {
                configurable: true,
                value: 'visible',
            });
            if (request) win.navigator.wakeLock = { request };
            // The browser itself says that the page is ready
            await jest.advanceTimersByTimeAsync(10);
        };
        const visibility = value => {
            Object.defineProperty(win.document, 'visibilityState', { configurable: true, value });
            win.document.dispatchEvent(new win.Event('visibilitychange'));
        };

        test.each(['cinema', 'screensaver', 'wallart'])(
            '%s asks for it again when it is back',
            async mode => {
                const request = jest.fn(async () => ({}));
                await open(mode, request);
                expect(request).toHaveBeenCalledTimes(1);
                visibility('hidden');
                expect(request).toHaveBeenCalledTimes(1);
                visibility('visible');
                expect(request).toHaveBeenCalledTimes(2);
            }
        );

        test('a screen that is off lets the TV sleep, until it is on again', async () => {
            const release = jest.fn(async () => {});
            const request = jest.fn(async () => ({ released: false, release }));
            const power = async on => {
                win.__posterramaPoweredOff = !on;
                win.dispatchEvent(new win.CustomEvent('posterrama:power', { detail: { on } }));
                await jest.advanceTimersByTimeAsync(10);
            };
            await open('cinema', request);
            await power(false);
            expect(release).toHaveBeenCalledTimes(1);
            // Coming back into view does not wake it
            visibility('hidden');
            visibility('visible');
            expect(request).toHaveBeenCalledTimes(1);
            await power(true);
            expect(request).toHaveBeenCalledTimes(2);
            expect(release).toHaveBeenCalledTimes(1);

            // Off before the browser has answered
            let answer;
            request.mockImplementation(() => new Promise(resolve => (answer = resolve)));
            await power(false);
            await power(true);
            await power(false);
            release.mockClear();
            answer({ released: false, release });
            await jest.advanceTimersByTimeAsync(10);
            expect(release).toHaveBeenCalledTimes(1);
        });

        test('other pages do not, and a refusal or old browser is no problem', async () => {
            const request = jest.fn(async () => {
                throw new Error('NotAllowedError');
            });
            await open('admin', request);
            expect(request).not.toHaveBeenCalled();
            await open('cinema', request);
            expect(request).toHaveBeenCalledTimes(1);
            await open('cinema');
        });
    });

    test('images are asked for in a few sizes only', () => {
        createPage('screensaver', '', {});
        const { sizedImage } = win.PosterramaCore;
        const url = '/image?server=Plex&path=/p1';
        expect(sizedImage(url, 194)).toBe(`${url}&width=240`);
        expect(sizedImage(url, 200)).toBe(sizedImage(url, 239));
        expect(sizedImage(url, 1920, 1080)).toBe(`${url}&width=1920&height=1080`);
        win.devicePixelRatio = 2;
        expect(sizedImage(url, 194)).toBe(`${url}&width=480`);
        // Too large, unknown, or not from a media server: as it is
        expect(sizedImage(url, 3000)).toBe(url);
        expect(sizedImage(url, 0)).toBe(url);
        expect(sizedImage('/image?url=https://a.test/x.jpg', 194)).not.toContain('width');
        // Those of the user's own folders too
        const own = '/local-posterpack?entry=1&entryKey=poster';
        expect(sizedImage(own, 194)).toBe(`${own}&width=480`);
        expect(sizedImage('/local-media/posters/A.jpg', 194)).toBe(
            '/local-media/posters/A.jpg?width=480'
        );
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
