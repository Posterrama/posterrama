/**
 * Cinema on a screen that stays on: several viewers, one title, the time that passes, and the
 * places where one setting used to get in the way of another
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const read = file => fs.readFileSync(path.join(__dirname, '../../public', file), 'utf8');
const MINUTE = 60000;
const movies = count =>
    Array.from({ length: count }, (_, i) => ({
        id: `m${i}`,
        key: `plex-m${i}`,
        title: `Movie ${i}`,
        type: 'movie',
        posterUrl: `/image?server=Plex&path=/p${i}`,
    }));
const session = (id, percent = 0, more = {}) => ({
    ratingKey: String(id),
    title: `Film ${id}`,
    type: 'movie',
    thumb: `/film${id}`,
    duration: 100000,
    viewOffset: percent * 1000,
    username: `viewer${id}`,
    ...more,
});

let win;
let media;
let sessions;
let others;
let hasCode;

async function start(cinema, more = {}) {
    const config = { cinemaMode: true, cinema: { rotationIntervalMinutes: 5, ...cinema }, ...more };
    win = new JSDOM(
        '<!DOCTYPE html><body data-mode="cinema"><div id="poster-wrapper"><div id="poster"></div></div></body>',
        { runScripts: 'outside-only', url: 'https://example.test/cinema' }
    ).window;
    ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'].forEach(name => {
        win[name] = (...args) => global[name](...args);
    });
    win.Date = Date; // The clock of the test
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
        img.decode = async () => {};
        return img;
    };
    win.fetch = jest.fn(async url => {
        const address = String(url);
        const code = address.includes('/api/qr');
        let body = config;
        if (address.includes('/get-media')) body = media;
        else if (address.includes('plex/sessions')) body = { sessions };
        else if (address.includes('players/sessions')) body = { sessions: others };
        return {
            ok: code ? hasCode : true,
            status: 200,
            headers: { get: () => null },
            json: async () => JSON.parse(JSON.stringify(body)),
            text: async () => '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
            blob: async () => ({}),
        };
    });
    win.appConfig = config;
    win.eval(read('core.js'));
    win.eval(read('cinema/cinema-display.js'));
    win.document.dispatchEvent(new win.Event('DOMContentLoaded'));
    await later(3000);
}
const later = ms => jest.advanceTimersByTimeAsync(ms);
const change = async cinema => {
    win.cinemaDisplay.updateConfig({ cinema });
    await later(1000);
};
/** The number of the poster on screen */
const poster = () => {
    const image = decodeURIComponent(win.document.getElementById('poster').style.backgroundImage);
    return Number(image.match(/\/(?:p|film)(\d+)/)?.[1]);
};
const header = () => win.document.querySelector('.cinema-header');
const body = () => win.document.body.classList;
/** Counts how often another poster comes in */
const countEntrances = () => {
    const play = jest.fn((_place, _from, _to, { started }) => started());
    win.PosterramaChanges = { play };
    return () => play.mock.calls.length;
};

beforeEach(() => {
    jest.useFakeTimers();
    media = movies(5);
    sessions = [];
    others = [];
    hasCode = true;
});
afterEach(() => {
    jest.useRealTimers();
    win.close();
});

describe('several viewers', () => {
    const playing = { enabled: true, updateIntervalSeconds: 5, priority: 'first' };
    let border;
    const watch = () => {
        border = [];
        win.PosterramaTimelineBorder = {
            updateFromSession: one => border.push(one.ratingKey),
            ...{ init() {}, show() {}, hide() {}, destroy() {}, setAutoColor() {} },
        };
    };

    test('a server that is slow is asked once, and an old answer does not count any more', async () => {
        await start({ nowPlaying: playing });
        const answers = [];
        const quick = win.fetch.getMockImplementation();
        win.fetch.mockImplementation(url =>
            String(url).includes('plex/sessions')
                ? new Promise(resolve => answers.push(resolve))
                : quick(url)
        );
        const say = list => ({
            ok: true,
            status: 200,
            headers: { get: () => null },
            json: async () => ({ sessions: list }),
        });
        await later(20000);
        expect(answers).toHaveLength(1);
        // Gone, as far as anybody can tell
        await later(20000);
        expect(answers).toHaveLength(2);
        answers[1](say([session(6)]));
        await later(2000);
        expect(poster()).toBe(6);
        answers[0](say([session(4)]));
        await later(2000);
        expect(poster()).toBe(6);
    });

    test('a film that has ended makes room for the next, which gets its full turn', async () => {
        sessions = [session(4), session(6), session(8)];
        await start({ nowPlaying: playing });
        watch();
        expect(poster()).toBe(4);

        await later(4 * MINUTE);
        sessions = [session(6), session(8)];
        await later(6000);
        expect(poster()).toBe(6);
        expect(border.at(-1)).toBe('6');

        await later(4 * MINUTE);
        expect(poster()).toBe(6);
        await later(MINUTE);
        expect(poster()).toBe(8);
    });

    test('the line belongs to the film on screen when another one ends', async () => {
        sessions = [session(4), session(6), session(8)];
        await start({ nowPlaying: playing });
        watch();
        await later(5 * MINUTE);
        expect(poster()).toBe(6);
        sessions = [session(6), session(8)];
        await later(6000);
        expect(poster()).toBe(6);
        expect(border.at(-1)).toBe('6');
    });

    /** Every poster that comes by in these minutes */
    const comeBy = async (minutes, seconds = 30) => {
        const seen = new Set();
        for (let i = 0; i < (minutes * 60) / seconds; i++) {
            seen.add(poster());
            await later(seconds * 1000);
        }
        return [...seen].sort();
    };
    const on = (id, player, more) => session(id, 0, { playerId: `plex:${player}`, ...more });

    test('only the chosen players count, also when the choice changes', async () => {
        sessions = [on(4, 'bedroom'), on(6, 'film'), on(8, 'attic')];
        await start({ nowPlaying: { ...playing, players: ['plex:film'] } });
        expect(await comeBy(20)).toEqual([6]);
        // The preview in the admin has the names with them
        await change({ nowPlaying: { players: [{ id: 'plex:attic', name: 'Attic' }] } });
        expect(await comeBy(1)).toEqual([8]);
        // The chosen player is off: the other posters, not somebody else's film
        sessions = [on(4, 'bedroom')];
        await later(6000);
        expect(
            decodeURIComponent(win.document.getElementById('poster').style.backgroundImage)
        ).toMatch(/path=\/p\d/);
        await change({ nowPlaying: { players: [] } });
        expect(await comeBy(1)).toEqual([4]);
    });

    test('only the chosen libraries count; other players have none', async () => {
        sessions = [on(4, 'a', { library: 'Series' }), on(6, 'b', { library: 'Films' })];
        others = [session(8, 0, { _source: 'kodi', posterUrl: '/film8' })];
        await start({ nowPlaying: { ...playing, libraries: ['Films'], otherPlayers: true } });
        expect(await comeBy(15)).toEqual([6, 8]);
    });

    test('Kodi and Home Assistant are only asked when the server says so', async () => {
        const asked = () => win.fetch.mock.calls.filter(([url]) => /players/.test(url)).length;
        others = [session(8, 0, { _source: 'kodi', posterUrl: '/film8' })];
        await start({ nowPlaying: playing });
        expect(asked()).toBe(0);
        await change({ nowPlaying: { otherPlayers: true } });
        await later(6000);
        expect(asked()).toBeGreaterThan(0);
        expect(poster()).toBe(8);
    });

    test('looks at once when the server says that something else plays', async () => {
        const asked = () => win.fetch.mock.calls.filter(([url]) => /plex.ses/.test(url)).length;
        const hint = () => win.dispatchEvent(new win.Event('posterrama:now-playing'));
        await start({ nowPlaying: { ...playing, updateIntervalSeconds: 300 } });
        await later(1000);
        sessions = [session(3)];
        hint();
        await later(1000);
        expect(poster()).toBe(3);
        // While it is asking, the answer can be from before the change: once more after it
        const quick = win.fetch.getMockImplementation();
        const answers = [];
        win.fetch.mockImplementation(async (...given) => {
            const answer = await quick(...given);
            if (/plex.ses/.test(given[0])) await new Promise(done => answers.push(done));
            return answer;
        });
        const before = asked();
        hint();
        hint();
        hint();
        await later(100);
        expect(asked()).toBe(before + 1);
        answers[0]();
        await later(100);
        expect(asked()).toBe(before + 2);
        answers[1]();
        await later(100);
        expect(asked()).toBe(before + 2);
        // Nothing when Now playing is off
        await change({ nowPlaying: { enabled: false } });
        hint();
        await later(1000);
        expect(asked()).toBe(before + 2);
    });

    test('the same film from a player and Plex is there once; of Kodi both count', async () => {
        sessions = [session(4)];
        const from = (id, _source) =>
            session(id, 0, { _source, title: 'Film 4', posterUrl: `/film${id}` });
        others = [from(6, 'kaleidescape'), from(7, 'kodi')];
        await start({ nowPlaying: { ...playing, otherPlayers: true } });
        expect(await comeBy(25)).toEqual([4, 7]);
    });

    test('the same film from Home Assistant and Plex is there once', async () => {
        sessions = [session(4)];
        const from = (id, title) =>
            session(id, 0, { _source: 'homeassistant', title, posterUrl: `/film${id}` });
        others = [from(6, 'film 4'), from(8, 'Song'), from(9, 'Song')];
        await start({ nowPlaying: { ...playing, otherPlayers: true } });
        expect(await comeBy(25)).toEqual([4, 8]);
    });

    test('of music it shows the whole cover, the song and who makes it', async () => {
        const song = { type: 'track', song: 'Slow Rain · The Paper Boats', posterUrl: '/film8' };
        others = [session(8, 0, { _source: 'homeassistant', ...song })];
        await start({
            nowPlaying: { ...playing, otherPlayers: true },
            footer: { enabled: true, type: 'metadata' },
            metadata: { showGenre: true },
        });
        expect(body().contains('cinema-whole-picture')).toBe(true);
        expect(win.document.querySelector('.cinema-footer').textContent).toBe(song.song);
        others = [];
        await later(6000);
        expect(body().contains('cinema-whole-picture')).toBe(false);
    });

    test('a scene of the film itself is not cut off by a frame', async () => {
        const still = { _source: 'homeassistant', posterUrl: '/film8', isStill: true };
        others = [session(8, 0, still)];
        await start({ nowPlaying: { ...playing, otherPlayers: true } });
        expect(body().contains('cinema-whole-picture')).toBe(true);
        others = [session(8, 0, { ...still, posterUrl: '/better', isStill: undefined })];
        await later(6000);
        expect(body().contains('cinema-whole-picture')).toBe(false);
    });

    test('a better poster for the same film comes in', async () => {
        others = [session(8, 0, { _source: 'homeassistant', posterUrl: '/film8' })];
        await start({ nowPlaying: { ...playing, otherPlayers: true } });
        expect(poster()).toBe(8);
        others = [{ ...others[0], posterUrl: '/film9' }];
        await later(6000);
        expect(poster()).toBe(9);
    });

    test('how long each one stays can be chosen, also when posters never change', async () => {
        sessions = [session(4), session(6)];
        await start({
            rotationIntervalMinutes: 0,
            nowPlaying: { ...playing, turnSeconds: 30 },
        });
        expect(await comeBy(1, 10)).toEqual([4, 6]);
        await change({ nowPlaying: { turnSeconds: 0 } });
        await later(6000);
        // As before: nothing changes on this screen
        expect(await comeBy(20)).toHaveLength(1);
        await change({ nowPlaying: { turnSeconds: 60 } });
        await later(6000);
        const first = poster();
        await later(50000);
        expect(poster()).toBe(first);
        await later(10000);
        expect(poster()).not.toBe(first);
    });

    test('a film chosen at random stays until it ends', async () => {
        sessions = [session(4), session(6)];
        await start({
            rotationIntervalMinutes: 0,
            nowPlaying: { ...playing, priority: 'random' },
        });
        const first = poster();
        expect([4, 6]).toContain(first);
        expect(await comeBy(5)).toEqual([first]);
        sessions = [session(first === 4 ? 6 : 4)];
        await later(20000);
        expect(poster()).toBe(first === 4 ? 6 : 4);
    });

    test('two people with the same film do not keep the others away', async () => {
        sessions = [session(4), session(4, 50), session(6)];
        await start({ nowPlaying: playing });
        const seen = new Set();
        for (let i = 0; i < 4; i++) {
            await later(5 * MINUTE);
            seen.add(poster());
        }
        expect([...seen].sort()).toEqual([4, 6]);
    });

    test('a second viewer does not bring the poster in again', async () => {
        sessions = [session(4)];
        await start({ nowPlaying: playing });
        await later(6000);
        const entrances = countEntrances();
        sessions = [session(4), session(6)];
        await later(12000);
        expect(poster()).toBe(4);
        expect(entrances()).toBe(0);
        await later(5 * MINUTE);
        expect(poster()).toBe(6);
        expect(entrances()).toBe(1);
    });

    test.each([
        ['as always', {}, [4, 6]],
        ['without taking turns', { takeTurns: false }, [4]],
    ])('who started first, %s', async (_, choice, expected) => {
        sessions = [session(4), session(6)];
        await start({ nowPlaying: { ...playing, ...choice } });
        const seen = new Set();
        for (let i = 0; i < 4; i++) {
            seen.add(poster());
            await later(5 * MINUTE);
        }
        expect([...seen]).toEqual(expected);
    });
});

describe('a film that ends', () => {
    const nowPlaying = { enabled: true, updateIntervalSeconds: 5, priority: 'first' };

    test('leaves the screen, also when the library has nothing to follow it', async () => {
        media = [];
        sessions = [session(4)];
        await start({ nowPlaying, footer: { enabled: true, type: 'metadata' } });
        expect(poster()).toBe(4);
        expect(win.document.querySelector('.cinema-footer')).not.toBeNull();
        sessions = [];
        await later(15000);
        expect(poster()).toBeNaN();
        expect(win.document.querySelector('.cinema-footer')).toBeNull();
        expect(win.__posterramaCurrentMedia).toBeNull();
        expect(header().textContent).toBe('Now Playing');

        media = movies(1);
        await later(2 * MINUTE);
        expect(poster()).toBe(0);
        // And a next film
        sessions = [session(6)];
        await later(6000);
        expect(poster()).toBe(6);
    });

    test('of a player that does not count any more makes room at once', async () => {
        sessions = [session(4, 0, { player: 'Hall', playerId: 'hall' })];
        await start({ nowPlaying });
        expect(poster()).toBe(4);
        await change({ nowPlaying: { ...nowPlaying, players: ['plex:den'] } });
        await later(3000);
        expect(win.__posterramaCurrentMedia.title).toMatch(/^Movie/);
    });

    test('at the moment that somebody changes how often to look, twice', async () => {
        sessions = [session(4)];
        await start({ nowPlaying });
        sessions = [];
        win.cinemaDisplay.updateConfig({
            cinema: { nowPlaying: { ...nowPlaying, updateIntervalSeconds: 7 } },
        });
        await change({ nowPlaying: { ...nowPlaying, updateIntervalSeconds: 9 } });
        await later(3000);
        expect(win.__posterramaCurrentMedia.title).toMatch(/^Movie/);
    });
});

test('a chosen poster that is let go makes room, also with Now Playing on', async () => {
    const nowPlaying = { enabled: true, updateIntervalSeconds: 5 };
    await start({ nowPlaying, pinnedMediaKey: 'plex-m3', rotationIntervalMinutes: 0 });
    // Something of its own, so that it is not chosen by chance
    win.cinemaDisplay.update({ key: 'x', title: 'Chosen', posterUrl: '/image?path=/p99' });
    await later(1000);
    expect(poster()).toBe(99);
    await change({ pinnedMediaKey: null });
    await later(3000);
    expect(poster()).toBeLessThan(5);
});

describe('something without a poster', () => {
    const nowPlaying = { enabled: true, updateIntervalSeconds: 5, priority: 'first' };
    const card = () => win.document.getElementById('poster-title');

    test('has its title there, and nothing of the one before it', async () => {
        const title = 'Home <img src=x onerror=alert(1)> Video';
        await start({ nowPlaying, background: { mode: 'blurred' } });
        expect(poster()).toBeLessThan(5);
        expect(card()).toBeNull();
        const { style } = win.document.documentElement;
        expect(style.getPropertyValue('--cinema-poster-url')).toContain('image');

        sessions = [session(4, 0, { title, thumb: null, year: 1998 })];
        await later(6000);
        expect(card().querySelector('strong').textContent).toBe(title);
        expect(card().querySelector('span').textContent).toBe('1998');
        expect(card().querySelector('img')).toBeNull();
        expect(win.document.getElementById('poster').style.backgroundImage).toBe('none');
        expect(style.getPropertyValue('--cinema-poster-url')).toBe('');

        sessions = [session(6)];
        await later(6000);
        expect(card()).toBeNull();
        expect(poster()).toBe(6);
    });
});

describe('games instead of films', () => {
    const games = async () => {
        win.PosterramaCore.leaveWithoutMedia = jest.fn();
        win.appConfig.wallartMode = { gamesOnly: true };
        win.dispatchEvent(
            new win.CustomEvent('settingsUpdated', { detail: { settings: win.appConfig } })
        );
        await later(5000);
        return win.PosterramaCore.leaveWithoutMedia;
    };

    test('come at once, also when posters never change', async () => {
        await start({ rotationIntervalMinutes: 0 });
        expect(poster()).toBeLessThan(5);
        media = [{ ...movies(1)[0], key: 'romm-1', posterUrl: '/image?server=R&path=/p77' }];
        const leave = await games();
        expect(poster()).toBe(77);
        const asked = win.fetch.mock.calls.map(([url]) => String(url));
        expect(asked.filter(url => /get-media/.test(url)).at(-1)).toContain('gamesOnly=true');
        expect(leave).not.toHaveBeenCalled();
    });

    test('that are not there: to the page that says so', async () => {
        await start({});
        media = [];
        expect(await games()).toHaveBeenCalled();
    });

    test('that are not there while films that play are shown: stays', async () => {
        await start({ nowPlaying: { enabled: true, updateIntervalSeconds: 5 } });
        media = [];
        expect(await games()).not.toHaveBeenCalled();
        expect(poster()).toBeNaN();
    });

    test('a library that is still being read is no empty one', async () => {
        await start({});
        media = { status: 'building' };
        expect(await games()).not.toHaveBeenCalled();
    });
});

test('a screen that is turned on again plays no trailer over an own poster', async () => {
    media = [{ ...movies(1)[0], trailerUrl: '/trailer?key=plex-Home-7' }];
    const pictures = [{ title: 'A', url: '/own-posters/A.jpg' }];
    const loading = start(
        { promotional: { trailer: { enabled: true, delay: 1 } } },
        { ownPosters: { enabled: true, every: 2, order: 'in-turn', pictures } }
    );
    const { prototype } = win.HTMLMediaElement;
    prototype.play = jest.fn(async () => {});
    prototype.pause = prototype.load = jest.fn();
    await loading;
    const trailer = () => win.document.querySelector('.cinema-trailer-overlay');
    const power = async off => {
        win.__posterramaPoweredOff = off;
        win.dispatchEvent(new win.Event('posterrama:power'));
        await later(5000);
    };
    expect(trailer()).not.toBeNull();
    await power(true);
    expect(trailer()).toBeNull();
    await power(false);
    expect(trailer()).not.toBeNull();

    for (let i = 0; i < 4 && !win.PosterramaCore.isOwnPosterShown(); i++) await later(5 * MINUTE);
    expect(win.PosterramaCore.isOwnPosterShown()).toBe(true);
    await power(true);
    await power(false);
    expect(trailer()).toBeNull();
});

describe('changing posters', () => {
    test.each(['next', 'prev'])('after %s the new poster gets its full time', async button => {
        await start({});
        await later(4.5 * MINUTE);
        win.__posterramaPlayback[button]();
        await later(1000);
        const chosen = poster();
        await later(4.5 * MINUTE);
        expect(poster()).toBe(chosen);
        await later(MINUTE);
        expect(poster()).not.toBe(chosen);
    });

    test.each([
        ['an old poster', [1000, 1414], '0.7072'],
        ['a cover of music', [600, 600], '1.0000'],
        ['a very wide picture', [1920, 1080], ''],
    ])('the card gets the shape of %s', async (_, [width, height], shape) => {
        await start({});
        const { prototype } = win.HTMLImageElement;
        Object.defineProperty(prototype, 'naturalWidth', { get: () => width });
        Object.defineProperty(prototype, 'naturalHeight', { get: () => height });
        win.__posterramaPlayback.next();
        await later(1000);
        const { style } = win.document.documentElement;
        expect(style.getPropertyValue('--picture-shape')).toBe(shape);
    });

    test('movement waits until the new picture is drawn, and then always goes on', async () => {
        await start({});
        const one = (currentTime, endTime) => {
            const animation = {
                playState: 'running',
                currentTime,
                effect: { getComputedTiming: () => ({ endTime }) },
                pause: jest.fn(() => (animation.playState = 'paused')),
                play: jest.fn(() => (animation.playState = 'running')),
            };
            return animation;
        };
        const [fresh, older, endless] = [one(0, 1500), one(700, 1500), one(0, Infinity)];
        win.document.getAnimations = () => [fresh, older, endless];
        const before = poster();
        win.__posterramaPlayback.next();
        while (poster() === before) await later(5);
        await later(5);
        expect(fresh.playState).toBe('paused');
        await later(500);
        expect(fresh.play).toHaveBeenCalledTimes(1);
        for (const other of [older, endless]) expect(other.pause).not.toHaveBeenCalled();
    });

    test('the only title stays, until something about it changes', async () => {
        media = movies(1);
        await start({});
        const entrances = countEntrances();
        await later(16 * MINUTE);
        win.__posterramaPlayback.prev();
        await later(1000);
        expect(entrances()).toBe(0);
        expect(poster()).toBe(0);

        media = [{ ...media[0], posterUrl: '/image?server=Plex&path=/p7' }];
        await later(3 * 60 * MINUTE);
        expect(poster()).toBe(7);
        expect(entrances()).toBe(1);
    });

    test('the only title comes back after an own poster', async () => {
        media = movies(1);
        const pictures = [{ title: 'A', url: '/own-posters/A.jpg' }];
        await start({}, { ownPosters: { enabled: true, every: 2, order: 'in-turn', pictures } });
        const seen = [];
        for (let i = 0; i < 6; i++) {
            await later(5 * MINUTE);
            seen.push(win.PosterramaCore.isOwnPosterShown());
        }
        expect(seen.filter(Boolean)).toHaveLength(2);
    });

    test.each([
        // At 1 minute it is there, at 11 it has gone, at 16 a turn has passed
        ['never', [true, false, true]],
        ['30min', [true, false, false]],
    ])('the trailer of the only title keeps its times, back: %s', async (reshow, expected) => {
        media = [{ ...movies(1)[0], youtubeTrailerId: 'madeUpFilm1' }];
        const trailer = { enabled: true, delay: 1, autohide: '10min', reshow };
        const loading = start({ promotional: { trailer } });
        win.YT = {
            PlayerState: { ENDED: 0 },
            Player: function (id, { events }) {
                ['playVideo', 'pauseVideo', 'seekTo', 'destroy'].forEach(name => {
                    this[name] = () => {};
                });
                global.setTimeout(() => events.onReady({ target: this }), 100);
            },
        };
        await loading;
        const seen = [];
        for (const minutes of [1, 10, 5]) {
            await later(minutes * MINUTE);
            seen.push(win.document.querySelector('.cinema-trailer-overlay.visible') !== null);
        }
        expect(seen).toEqual(expected);
    });

    describe('a trailer from our own server', () => {
        const trailerUrl = '/trailer?key=plex-Home-7';
        const box = () => win.document.querySelector('.cinema-trailer-overlay');
        let video;
        const play = async (about, trailer) => {
            media = movies(1).map(one => ({ ...one, ...about }));
            const loading = start({
                promotional: { trailer: { enabled: true, delay: 1, ...trailer } },
            });
            const { prototype } = win.HTMLMediaElement;
            prototype.play = jest.fn(async () => {});
            prototype.pause = jest.fn();
            prototype.load = jest.fn();
            await loading;
            video = win.document.querySelector('.cinema-trailer-overlay video');
        };
        const tell = async (name, videoWidth = 1280) => {
            Object.defineProperty(video, 'videoWidth', { value: videoWidth });
            video.dispatchEvent(new win.Event(name));
            await later(1000);
        };

        test('is a video in the page, that shows once there is a picture', async () => {
            await play({ trailerUrl });
            expect(video.getAttribute('src')).toBe(trailerUrl);
            expect(video.muted).toBe(true);
            expect(box().classList.contains('visible')).toBe(false);
            await tell('loadeddata');
            expect(box().classList.contains('visible')).toBe(true);
            expect(video.play).toHaveBeenCalledTimes(1);
            // Again, until the next title
            await tell('ended');
            expect(video.play).toHaveBeenCalledTimes(2);
            // Nothing is asked from YouTube
            expect(win.document.querySelector('script[src*="youtube"]')).toBeNull();
        });

        test('played once gives the poster back', async () => {
            await play({ trailerUrl }, { loop: false });
            await tell('loadeddata');
            await tell('ended');
            expect(box()?.classList.contains('visible') || false).toBe(false);
        });

        test.each([
            ['cannot be loaded', 'error', 1280],
            ['has only sound for this browser', 'loadeddata', 0],
        ])('that %s leaves nothing behind', async (_, event, width) => {
            await play({ trailerUrl });
            await tell(event, width);
            await later(MINUTE);
            expect(box()).toBeNull();
        });

        const press = key =>
            win.document.body.dispatchEvent(
                new win.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
            );

        test.each([
            ['OK', 'Enter', 'Enter'],
            ['play/pause', 'MediaPlayPause', 'MediaPlayPause'],
            ['pause and play', 'MediaPause', 'MediaPlay'],
        ])('stands still with %s, and goes on from there', async (_, hold, go) => {
            await play({ trailerUrl }, { autohide: '1min' });
            await tell('loadeddata');
            video.currentTime = 12;
            press(hold);
            expect(video.pause).toHaveBeenCalledTimes(1);
            // Its time does not run while it stands still
            await later(5 * MINUTE);
            expect(box().classList.contains('visible')).toBe(true);
            expect(video.play).toHaveBeenCalledTimes(1);

            press(go);
            expect(video.play).toHaveBeenCalledTimes(2);
            expect(video.currentTime).toBe(12);
            await later(1.1 * MINUTE);
            expect(box().classList.contains('visible')).toBe(false);
        });

        test('that was still loading waits for a paused screen to go on', async () => {
            await play({ trailerUrl });
            press('Enter');
            await tell('loadeddata');
            expect(box().classList.contains('visible')).toBe(false);
            press('Enter');
            await later(1000);
            expect(video.play).toHaveBeenCalledTimes(1);
            expect(box().classList.contains('visible')).toBe(true);
        });

        test('stands still too when it was just about to show', async () => {
            await play({ trailerUrl });
            Object.defineProperty(video, 'videoWidth', { value: 1280 });
            video.dispatchEvent(new win.Event('loadeddata'));
            press('Enter');
            expect(video.pause).toHaveBeenCalledTimes(1);
            await later(1000);
            press('Enter');
            expect(video.play).toHaveBeenCalledTimes(2);
        });

        test('does not begin on a paused screen', async () => {
            await play({ trailerUrl }, { delay: 60 });
            press('Enter');
            await later(2 * MINUTE);
            expect(box()).toBeNull();
            press('Enter');
            await later(100);
            expect(box()).not.toBeNull();
        });

        test('goes on with the next poster, also when that is the same one', async () => {
            await play({ trailerUrl });
            await tell('loadeddata');
            press('Enter');
            press('ArrowRight');
            await later(2000);
            const now = win.document.querySelector('.cinema-trailer-overlay video');
            expect(now).not.toBeNull();
            expect(video.play.mock.calls.length).toBeGreaterThan(1);
        });

        test('that is not there is no empty box, also with an old number', async () => {
            await play({ tmdbId: 7, guids: [{ source: 'tmdb', id: '7' }] });
            expect(box()).toBeNull();
            const asked = win.fetch.mock.calls.map(([url]) => String(url));
            expect(asked.filter(url => /trailer|provider/.test(url))).toEqual([]);
        });
    });

    test.each([
        [
            'trailer',
            { youtubeTrailerId: 'madeUpFilm1' },
            'https://www.youtube.com/watch?v=madeUpFilm1',
        ],
        // Of an earlier version: opens the trailer now
        [
            'tmdb',
            { youtubeTrailerId: 'madeUpFilm1' },
            'https://www.youtube.com/watch?v=madeUpFilm1',
        ],
        ['trailer', { trailerUrl: '/trailer?key=plex-Home-7' }, null],
        ['trailer', {}, null],
        ['imdb', { imdbUrl: 'https://www.imdb.com/title/tt1/' }, 'https://www.imdb.com/title/tt1/'],
    ])('a code for %s with %j opens %s', async (urlType, about, address) => {
        media = movies(1).map(one => ({ ...one, ...about }));
        await start({ promotional: { qrCode: { enabled: true, urlType } } });
        const asked = win.fetch.mock.calls
            .map(([url]) => String(url))
            .filter(url => url.includes('/api/qr'))
            .map(url => new URL(url, 'https://example.test').searchParams.get('text'));
        expect(asked.at(-1) ?? null).toBe(address);
        expect(win.document.querySelector('.cinema-qr-code') !== null).toBe(!!address);
    });

    test('the effect goes away once the poster is there, for its own look', async () => {
        await start({});
        const ends = (animationName, more) => {
            const event = Object.assign(new win.Event('animationend', { bubbles: true }), {
                animationName,
                ...more,
            });
            win.document.getElementById('poster').dispatchEvent(event);
            return /cinema-anim-/.test(win.document.body.className);
        };
        win.document.body.classList.add('cinema-anim-fade');
        expect(ends('neonPulse')).toBe(true);
        expect(ends('cinemaFade')).toBe(false);
    });
});

describe('a text for the moment', () => {
    const contextHeaders = {
        ...{ enabled: true, default: 'Now Playing' },
        ...{ lateNight: 'Late Night Feature', weekend: 'Weekend Matinee' },
    };
    test('comes and goes at its time, also when the film stays', async () => {
        jest.setSystemTime(new Date(2030, 5, 12, 22, 58));
        await start({ rotationIntervalMinutes: 0, header: { enabled: true, contextHeaders } });
        expect(header().textContent).toBe('Now Playing');
        const before = header().firstChild;
        await later(MINUTE);
        expect(header().firstChild).toBe(before);
        await later(2 * MINUTE);
        expect(header().textContent).toBe('Late Night Feature');
        await later(7 * 60 * MINUTE);
        expect(header().textContent).toBe('Now Playing');
    });

    test('is typed only once', async () => {
        jest.setSystemTime(new Date(2030, 5, 12, 12));
        const typography = { entranceAnimation: 'typewriter' };
        const text = 'A long text that takes its time '.repeat(40);
        await start({ rotationIntervalMinutes: 0, header: { enabled: true, text, typography } });
        await later(58000);
        const { length } = header().textContent;
        await later(5000);
        expect(header().textContent.length).toBeGreaterThan(length);
    });
});

describe('colours', () => {
    const typography = { tonSurTon: true };
    const color = async background => {
        await change({ background });
        return header().style.color;
    };

    test('a stored colour that is not in use does not decide the colour of the text', async () => {
        await start({ header: { enabled: true, text: 'A', typography } });
        const mode = 'spotlight';
        expect(await color({ mode, solidColor: '#ffffff' })).toBe(
            await color({ mode, solidColor: '#000000' })
        );
        expect(await color({ mode: 'solid', solidColor: '#ffffff' })).not.toBe(
            await color({ mode: 'solid', solidColor: '#000000' })
        );
    });

    test('the tint has a layer of its own, whatever the background', async () => {
        await start({ globalEffects: { colorFilter: 'tint', tintColor: '#00ff00' } });
        const html = win.document.documentElement.classList;
        expect(html.contains('cinema-tint-active')).toBe(true);
        // The backgrounds use both pseudo-elements of body
        const css = read('cinema/cinema-display.css');
        expect(css).toContain('html.cinema-tint-active::after');
        await change({ globalEffects: { colorFilter: 'sepia' } });
        expect(html.contains('cinema-tint-active')).toBe(false);
    });
});

test('a badge makes room for a code in the same corner, and only while there is one', async () => {
    const code = { enabled: true, urlType: 'custom', url: 'https://example.test', size: 160 };
    const qrCode = position => ({ promotional: { qrCode: { ...code, position } } });
    await start(qrCode('topLeft'));
    expect(win.document.querySelector('.cinema-qr-code.position-topLeft')).not.toBeNull();
    expect(body().contains('cinema-qr-at-topLeft')).toBe(true);
    const size = win.document.documentElement.style.getPropertyValue('--cinema-qr-size');
    expect(size).toBe('10rem');

    await change(qrCode('bottomLeft'));
    expect(win.document.body.className.match(/cinema-qr-at-\w+/g)).toEqual([
        'cinema-qr-at-bottomLeft',
    ]);

    hasCode = false;
    await change(qrCode('topRight'));
    expect(win.document.body.className).not.toMatch(/cinema-qr-at-/);

    hasCode = true;
    await change(qrCode('topLeft'));
    await change(qrCode('topRight'));
    expect(body().contains('cinema-qr-at-topRight')).toBe(true);
    await change({ promotional: { qrCode: { enabled: false } } });
    expect(win.document.body.className).not.toMatch(/cinema-qr-at-/);
});

test.each([
    [0.1, 0.1],
    [0.15, 0.15],
    [0.6, 0.6],
])('while paused a line of %s fades slowly, without flicker', async (opacity, highest) => {
    await start({});
    win.eval(read('cinema/timeline-border.js'));
    const line = win.PosterramaTimelineBorder;
    line.init({ enabled: true, opacity, pausedIndicator: true });
    line.show();
    line.updateFromSession(session(4, 40, { state: 'paused' }));
    const seen = [];
    for (let i = 0; i < 240; i++) {
        await later(16);
        const side = win.document.querySelector('.timeline-border-top');
        seen.push(Number(side.style.opacity));
    }
    const pulse = seen.slice(20);
    expect(Math.max(...pulse)).toBeCloseTo(highest);
    expect(Math.min(...pulse)).toBeCloseTo(Math.min(0.15, highest / 2));
    // Turns, one way or the other: a few in four seconds
    const steps = pulse.slice(1).map((value, i) => Math.sign(value - pulse[i]));
    const turns = steps.slice(1).filter((step, i) => step && steps[i] && step !== steps[i]);
    expect(turns.length).toBeGreaterThan(0);
    expect(turns.length).toBeLessThan(10);
});

test('a long text on the intermission sign is smaller from the third line on', async () => {
    await start({});
    // jsdom has no layout: every letter is half as wide as it is high
    const { prototype } = win.HTMLElement;
    const size = el => parseFloat(el.style.fontSize);
    Object.defineProperty(prototype, 'clientWidth', {
        get() {
            return this.className === 'intermission-sign' ? 1000 : 1;
        },
    });
    Object.defineProperty(prototype, 'offsetWidth', {
        get() {
            const words = this.textContent.split(' ').map(word => word.length);
            return Math.max(...words) * size(this) * 0.5;
        },
    });
    Object.defineProperty(prototype, 'offsetHeight', {
        get() {
            const room = 10 * (parseFloat(this.style.maxWidth) || 82);
            const lines = Math.ceil((this.textContent.length * size(this) * 0.5) / room);
            return lines * size(this) * 1.08;
        },
    });
    win.SVGElement.prototype.getTotalLength = () => 0;
    win.HTMLCanvasElement.prototype.getContext = () => ({
        createImageData: () => ({ data: [] }),
        putImageData() {},
    });
    win.eval(read('cinema/intermission.js'));
    const sign = text => {
        win.PosterramaIntermission.show({ text, length: 6000000, position: 3000000 });
        return win.document.querySelector('.intermission-text').style;
    };
    expect(sign('Back in a minute, really').fontSize).toBe('92px');
    const long = sign('Short break. The film goes on in about fifteen minutes. Bye');
    expect(long.fontSize).toBe('78px');
    expect(long.maxWidth).toBe('74%');
});
