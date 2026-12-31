/**
 * "Guess the film" on the screensaver: which hints come and when, and that the answer stays away
 * until its time. In a simulated browser page; all titles are made up.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const read = file => fs.readFileSync(path.join(__dirname, '../../public', file), 'utf8');

const film = {
    key: 'plex-1',
    type: 'movie',
    title: 'The Paper Moon Hotel',
    tagline: 'Nobody ever checks out',
    year: 2001,
    genres: ['Mystery', 'Drama'],
    directors: ['Ada Quill'],
    cast: [{ name: 'Tom Harrow' }, { name: 'Ida Vale' }, { name: 'Ben Lorne' }],
    posterUrl: '/image?server=Plex&path=/p1',
    backgroundUrl: '/image?server=Plex&path=/b1',
    clearLogoUrl: '/logo1.png',
};
const films = count =>
    Array.from({ length: count }, (_, i) => ({
        ...film,
        key: `plex-${i}`,
        title: `Zebra ${'ABCDEFGH'[i]}`,
        posterUrl: `/image?server=Plex&path=/p${i}`,
        backgroundUrl: `/image?server=Plex&path=/b${i}`,
    }));

let win;
let broken;
function createPage() {
    const dom = new JSDOM(
        `<!DOCTYPE html><head></head><body data-mode="screensaver">
            <div id="layer-a" class="screensaver-layer"></div>
            <div id="layer-b" class="screensaver-layer"></div>
            <div id="clearlogo-container"><img id="clearlogo"></div>
            <div id="info-container"><div id="poster-wrapper"><div id="poster"></div></div>
            <div id="text-wrapper"><h1 id="title"></h1><p id="tagline"></p></div></div>
        </body>`,
        { runScripts: 'outside-only', url: 'https://example.test/screensaver' }
    );
    win = dom.window;
    broken = [];
    for (const name of ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'])
        win[name] = (...args) => global[name](...args);
    // The same clock as the timers
    win.Date = Date;
    win.requestAnimationFrame = fn => global.setTimeout(fn, 16);
    win.matchMedia = () => ({ matches: false, addEventListener() {} });
    win.console = { log() {}, warn() {}, error() {}, debug() {}, info() {} };
    win.HTMLCanvasElement.prototype.getContext = () => ({
        drawImage() {},
        putImageData() {},
        createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(120) }),
    });
    win.Image = function () {
        const img = win.document.createElement('img');
        img.decode = async () => {
            if (broken.some(part => img.src.includes(part))) throw new Error('broken');
        };
        Object.defineProperties(img, {
            naturalWidth: { get: () => 64 },
            naturalHeight: { get: () => 36 },
            src: {
                get: () => img.getAttribute('src') || '',
                set: value => {
                    img.setAttribute('src', value);
                    global.setTimeout(() => img.dispatchEvent(new win.Event('load')), 5);
                },
            },
        });
        return img;
    };
    win.fetch = jest.fn(async url => ({
        ok: true,
        status: 200,
        url: String(url),
        headers: { get: () => null },
        blob: async () => ({}),
        json: async () => ({}),
    }));
    // The styles and the script that the page asks for
    const { append, appendChild } = win.HTMLHeadElement.prototype;
    const load = node => {
        if (node.tagName === 'LINK') global.setTimeout(() => node.onload?.(), 5);
        if (node.tagName === 'SCRIPT')
            global.setTimeout(() => {
                if (broken.includes('guess.js')) return node.onerror();
                win.eval(read(new URL(node.src).pathname.slice(1)));
                node.onload();
            }, 5);
    };
    win.document.head.append = function (...nodes) {
        append.apply(this, nodes);
        nodes.forEach(load);
    };
    win.document.head.appendChild = function (node) {
        appendChild.call(this, node);
        load(node);
        return node;
    };
    win.eval(read('core.js'));
}

const guess = () => {
    createPage();
    win.eval(read('screensaver/guess.js'));
    return win.PosterramaGuess;
};
const plain = value => JSON.parse(JSON.stringify(value));

describe('the hints', () => {
    test('come in this order: tagline, year and genre, director, two actors', () => {
        expect(plain(guess().hintsOf(film))).toEqual([
            { kind: 'tagline', text: 'Nobody ever checks out' },
            { kind: 'credit', label: 'Year and genre', text: '2001 · Mystery' },
            { kind: 'credit', label: 'Directed by', text: 'Ada Quill' },
            { kind: 'credit', label: 'With', text: 'Tom Harrow & Ida Vale' },
        ]);
    });

    test.each([
        ['a word of the title', { tagline: 'Meet me at the hotel' }],
        ['in capitals and with accents', { title: 'Café Zéro', tagline: 'Every ZERO counts' }],
        ['a word in another form', { title: 'Seven Quiet Trains', tagline: 'Take the last train' }],
        ['a part of a word', { title: 'A Lighthouse for Two', tagline: 'Keep the light on' }],
        ['a longer word', { title: 'Lamp', tagline: 'Nobody loves a lamplighter' }],
        ['the words as one', { title: 'Paper Boats', tagline: 'A small paperboat at sea' }],
        ['a number', { title: 'Platform 9', tagline: '9 lives, one ticket' }],
        ['the original title', { originalTitle: 'Das Uhrwerk', tagline: 'It runs like uhrwerk' }],
        ['only small words', { title: 'It Is You', tagline: 'And then there was you' }],
        ['a script without spaces', { title: '紙の月', tagline: '紙の月ホテルへようこそ' }],
    ])('no tagline that tells the title: %s', (_what, change) => {
        const texts = guess()
            .hintsOf({ ...film, ...change })
            .map(hint => hint.kind);
        expect(texts).not.toContain('tagline');
    });

    test('small words that are in every sentence tell nothing', () => {
        const [first] = guess().hintsOf({ ...film, tagline: 'The end is not the end' });
        expect(first.text).toBe('The end is not the end');
    });

    test('a year, a genre or a name in the title stays away too', () => {
        const item = {
            ...film,
            title: 'Quill: A Mystery of 2001',
            directors: ['Ada Quill', 'Lou Marten'],
        };
        const texts = guess()
            .hintsOf(item)
            .map(hint => hint.text);
        expect(texts).toEqual([
            'Nobody ever checks out',
            'Drama',
            'Lou Marten',
            'Tom Harrow & Ida Vale',
        ]);
    });

    test.each([
        ['a film', {}, true],
        ['a series', { type: 'show' }, true],
        ['a game', { type: 'game' }, false],
        ['music', { type: 'music' }, false],
        ['an own poster', { ownPoster: true }, false],
        ['a film that is still to come', { comingSoon: true }, false],
        ['without a scene', { backgroundUrl: null }, false],
        ['with one hint', { tagline: '', directors: [], cast: null }, false],
        ['with two hints', { tagline: '', cast: [] }, true],
    ])('can be guessed: %s', (_what, change, expected) => {
        expect(guess().canGuess({ ...film, ...change })).toBe(expected);
    });
});

test.each([5, 7, 10, 20, 60, 300])('%i seconds: time to think and to read the answer', seconds => {
    const ms = seconds * 1000;
    const times = guess().timesOf(ms, 4);
    expect(ms - times.answer).toBeGreaterThanOrEqual(ms * 0.4);
    expect(times.answer).toBeGreaterThanOrEqual(ms * 0.4);
    expect(times.hints).toHaveLength(seconds < 7 ? 2 : seconds < 10 ? 3 : 4);
    [...times.hints, times.answer].forEach((at, i, all) => {
        expect(at - (all[i - 1] ?? 0)).toBeGreaterThan(400);
    });
    // The picture is as sharp as it gets before the answer
    expect(times.focus[2] + times.focusMs).toBeLessThan(times.answer);
});

describe('on the screensaver', () => {
    const el = id => win.document.getElementById(id);
    const wait = ms => jest.advanceTimersByTimeAsync(ms);
    const until = async condition => {
        for (let i = 0; i < 300 && !condition(); i++) await wait(100);
        expect(condition()).toBe(true);
    };
    const isGuessing = () => win.document.body.classList.contains('ss-guessing');
    const current = () => win.__posterramaCurrentMedia;
    const set = change => {
        Object.assign(win.appConfig, change);
        win.dispatchEvent(new win.CustomEvent('settingsUpdated', { detail: { settings: change } }));
    };
    async function start(config = {}, media = films(6)) {
        createPage();
        win.appConfig = {
            transitionIntervalSeconds: 20,
            transitionEffect: 'fade',
            syncEnabled: false,
            guessTheFilm: 'always',
            ...config,
        };
        win.mediaQueue = media;
        win.eval(read('screensaver/screensaver.js'));
        win.PosterramaScreensaver.start();
        await wait(1500);
    }

    beforeEach(() => jest.useFakeTimers());
    afterEach(() => {
        win.PosterramaScreensaver?.stop();
        jest.useRealTimers();
    });

    test.each(['fade', 'slide', 'kenburns', 'travel'])(
        '%s: nothing in the page tells the answer before its time',
        async transitionEffect => {
            await start({ transitionEffect });
            for (let round = 0; round < 3; round++) {
                await until(isGuessing);
                const { title, posterUrl } = current();
                const seen = () =>
                    win.document.body.textContent.includes(title) ||
                    el('poster').style.backgroundImage.includes(`${posterUrl}&`);
                expect(win.document.querySelectorAll('.guess-step')).toHaveLength(5);
                for (let second = 0; second < 11; second++) {
                    expect(seen()).toBe(false);
                    expect(isGuessing()).toBe(true);
                    await wait(1000);
                }
                await wait(1000);
                expect(isGuessing()).toBe(false);
                expect(el('title').textContent).toBe(title);
                expect(el('poster').style.backgroundImage).toContain(posterUrl);
                // And that stays for a while, with nothing left of the game
                await wait(6000);
                expect(el('title').textContent).toBe(title);
                expect(win.document.querySelector('#guess, .guess-scene')).toBeNull();
            }
        }
    );

    test('off, it asks for nothing and changes nothing', async () => {
        await start({ guessTheFilm: 'off' });
        expect(el('title').textContent).toBe(current().title);
        expect(win.document.head.innerHTML).not.toContain('guess');
        expect(win.PosterramaGuess).toBeUndefined();
    });

    test('now and then: one in four', async () => {
        await start({ guessTheFilm: 'sometimes' });
        const rounds = [];
        for (let i = 0; i < 9; i++) {
            await wait(1000);
            rounds.push(isGuessing());
            await wait(19000);
        }
        expect(rounds).toEqual([true, false, false, false, true, false, false, false, true]);
    });

    test('screens that change together play the same titles', async () => {
        await start({ guessTheFilm: 'sometimes', syncEnabled: true }, films(8));
        const rounds = [];
        for (let slot = 800; slot < 808; slot++) {
            win.__posterramaOnSyncTick({
                serverTime: slot * 20000 - 600,
                periodMs: 20000,
                nextAt: slot * 20000,
            });
            await wait(3000);
            rounds.push(isGuessing());
            await wait(17000);
        }
        expect(rounds).toEqual([true, false, false, false, true, false, false, false]);
    });

    test('a pause stops the clock, and after it the same title goes on', async () => {
        await start();
        await wait(3000);
        const { title } = current();
        const seconds = () => win.document.querySelector('.guess-count').textContent;
        const before = seconds();
        win.__posterramaPlayback.pause();
        await wait(60000);
        expect(seconds()).toBe(before);
        expect(isGuessing()).toBe(true);
        expect(el('guess').classList.contains('is-paused')).toBe(true);

        win.__posterramaPlayback.resume();
        await wait(1500);
        expect(current().title).toBe(title);
        expect(Number(seconds())).toBeLessThan(Number(before));
        await wait(9000);
        expect(el('title').textContent).toBe(title);
        // And the answer stays long enough
        await wait(6000);
        expect(current().title).toBe(title);
        await wait(6000);
        expect(current().title).not.toBe(title);
    });

    test('next goes on without the answer, and back shows a title with its name', async () => {
        await start();
        await wait(3000);
        const first = current().title;
        win.__posterramaPlayback.next();
        for (let i = 0; i < 30; i++) {
            await wait(100);
            expect(win.document.body.textContent).not.toContain(first);
        }
        expect(current().title).not.toBe(first);
        expect(isGuessing()).toBe(true);
        expect(win.document.querySelectorAll('#guess')).toHaveLength(1);
        expect(win.document.querySelectorAll('.guess-scene')).toHaveLength(1);
        // The whole time for this one, whenever somebody pressed
        await wait(8000);
        expect(isGuessing()).toBe(true);

        win.__posterramaPlayback.prev();
        await wait(3000);
        expect(isGuessing()).toBe(false);
        expect(el('title').textContent).toBe(first);
        expect(win.document.querySelector('.guess-scene')).toBeNull();
    });

    test('turned on it starts at once, turned off the answer comes', async () => {
        await start({ guessTheFilm: 'off' });
        const before = current().title;
        set({ guessTheFilm: 'sometimes' });
        await wait(3000);
        expect(current().title).not.toBe(before);
        expect(isGuessing()).toBe(true);
        set({ guessTheFilm: 'off' });
        await wait(500);
        expect(isGuessing()).toBe(false);
        expect(el('title').textContent).toBe(current().title);
        // Another setting does not start it again
        set({ showPoster: false });
        await wait(25000);
        expect(isGuessing()).toBe(false);
    });

    test.each([['guess.js'], ['width=480']])('without %s films still come by', async part => {
        await start();
        await wait(20000);
        createPage();
        broken = [part];
        win.appConfig = { transitionIntervalSeconds: 20, guessTheFilm: 'always' };
        win.mediaQueue = films(3);
        win.eval(read('screensaver/screensaver.js'));
        win.PosterramaScreensaver.start();
        await wait(16000);
        expect(el('title').textContent).toBe(current().title);
    });

    test('stopping leaves nothing behind', async () => {
        await start();
        await wait(3000);
        win.PosterramaScreensaver.stop();
        await wait(30000);
        expect(el('guess')).toBeNull();
        expect(isGuessing()).toBe(false);
    });
});
