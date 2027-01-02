/**
 * Cinema: the complete designs. What each shows of a film, what it does without a picture or a
 * text, and that the own arrangement comes back as it was.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const read = file => fs.readFileSync(path.join(__dirname, '../../public', file), 'utf8');
const MINUTE = 60000;
const person = i => ({ name: `Actor Number ${i}`, role: `Role ${i}`, thumbUrl: `/image?face${i}` });
const FILM = {
    key: 'plex-1',
    title: 'Orbit Nine',
    type: 'movie',
    year: 2016,
    releaseDate: '2016-12-31',
    tagline: 'Eight came back',
    contentRating: 'PG-13',
    runtimeMs: 118 * MINUTE,
    qualityLabel: '4K',
    hasHDR: true,
    posterUrl: '/image?server=Plex&path=/p1',
    backgroundUrl: '/image?server=Plex&path=/b1',
    clearLogoUrl: '/image?server=Plex&path=/l1',
    studios: ['Paper Moon'],
    directors: ['Mara Lindqvist'],
    cast: [1, 2, 3, 4, 5].map(person),
};

let win;
let gone; // Pictures that are not there
let asked;
const later = ms => jest.advanceTimersByTimeAsync(ms);

async function open({ media = [FILM], cinema } = {}) {
    const config = { cinemaMode: true, cinema: { rotationIntervalMinutes: 5, ...cinema } };
    win = new JSDOM(
        '<!DOCTYPE html><body data-mode="cinema"><div id="poster-wrapper"><div id="poster"></div></div><script src="/cinema/cinema-display.js?v=1"></script></body>',
        { runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://example.test/cinema' }
    ).window;
    ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'].forEach(name => {
        win[name] = (...args) => global[name](...args);
    });
    win.Date = Date;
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
        for (const side of ['naturalWidth', 'naturalHeight'])
            Object.defineProperty(img, side, { get: () => 1000 });
        img.decode = async () => {};
        return img;
    };
    asked = [];
    win.fetch = jest.fn(async url => {
        const address = decodeURIComponent(String(url));
        if (address.includes('/get-media')) asked.push(address);
        const body = address.includes('/get-media') ? media : config;
        return {
            ok: !gone.some(one => address.includes(one)),
            status: 200,
            url: address,
            headers: { get: () => null },
            json: async () => JSON.parse(JSON.stringify(body)),
            text: async () => '',
            blob: async () => ({}),
        };
    });
    // What a browser does with <script src>
    const append = win.document.head.appendChild.bind(win.document.head);
    win.document.head.appendChild = node => {
        append(node);
        const file = /(cinema\/designs|pictures)\.js/.exec(node.src || '')?.[0];
        if (file) win.eval(read(file));
        if (node.onload) global.setTimeout(node.onload, 1);
        return node;
    };
    win.appConfig = config;
    win.eval(read('core.js'));
    win.eval(read('changes.js'));
    win.eval(read('cinema/cinema-display.js'));
    win.document.dispatchEvent(new win.Event('DOMContentLoaded'));
    await later(4000);
}
const stage = () => win.document.getElementById('cinema-design');
const design = () => win.document.body.dataset.design;
const said = selector =>
    stage()?.querySelector(`.one.is-on ${selector}, .card.is-on ${selector}`)?.textContent;
/** What a premiere says of where its poster is */
const placed = name => stage().querySelector('.card.is-on').style.getPropertyValue(`--${name}`);
const facts = () =>
    [...stage().querySelectorAll('.is-on .fact')].map(one =>
        [...one.children].map(part => part.textContent)
    );
const change = async cinema => {
    win.cinemaDisplay.updateConfig({ cinema });
    await later(4000);
};
const film = async more => {
    win.cinemaDisplay.update({ ...FILM, key: 'plex-2', ...more });
    await later(7000);
};

beforeEach(() => {
    jest.useFakeTimers({ now: new Date(2026, 11, 31, 12) });
    gone = [];
});
afterEach(() => {
    jest.useRealTimers();
    win.close();
});

test('nothing of it is loaded with an arrangement of your own', async () => {
    await open();
    expect(win.PosterramaDesigns).toBeUndefined();
    expect(stage()).toBeNull();
    expect(win.document.querySelector('.cinema-header').textContent).toBe('Now Playing');
});

describe('each design', () => {
    test('a lit case has the text above the poster and the facts below it', async () => {
        await open({ cinema: { design: 'lightbox' } });
        expect(design()).toBe('lightbox');
        expect(said('.sign')).toBe('Now Playing');
        expect(stage().querySelector('.place > img').src).toContain('p1');
        expect(facts().slice(0, 2)).toEqual([
            ['1h 58', 'Running time'],
            ['PG-13', 'Certificate'],
        ]);
    });

    test('a text that is too long for its place becomes smaller', async () => {
        await open({ cinema: { design: 'museum' } });
        const sides = win.HTMLElement.prototype;
        Object.defineProperty(sides, 'clientWidth', { get: () => 600, configurable: true });
        Object.defineProperty(sides, 'scrollWidth', { get: () => 800, configurable: true });
        const words = 'Coming soon · 14 February';
        await change({ design: 'lightbox', header: { enabled: true, text: words } });
        const size = () => Number(stage().querySelector('.sign').style.getPropertyValue('--fit'));
        const long = size();
        Object.defineProperty(sides, 'scrollWidth', { get: () => 600, configurable: true });
        await change({ header: { enabled: true, text: '14 February · Coming soon' } });
        expect(said('.sign')).toBe('14 February · Coming soon');
        expect(long).toBeCloseTo(size() * 0.75, 0);
        expect(long).toBeLessThan(size());
    });

    test('a frame has a plate with who made it', async () => {
        await open({ cinema: { design: 'museum' } });
        expect(said('.title')).toBe('Orbit Nine');
        expect(said('.small')).toContain('2016');
        await film({ title: 'Orbit Ten (2018)', year: 2018 });
        expect(said('.title')).toBe('Orbit Ten');
    });

    test('a premiere on its side has the whole poster, as far from the top as from the edge', async () => {
        await open({ cinema: { design: 'premiere' } });
        const of = name => parseFloat(placed(name));
        expect(of('top')).toBe(of('edge'));
        expect(Math.abs(win.innerHeight - 2 * of('top') - of('high'))).toBeLessThan(2);
        expect(of('high') / of('wide')).toBeCloseTo(1.5, 1);
        // Its light is drawn, as a gradient of the browser shows stripes on a TV
        expect(win.document.querySelector('.design-premiere canvas.glow')).not.toBeNull();
    });

    // The poster has its own title and small letters, and they may not be cut or show through the words
    test.each([
        ['a TV', 1080, 1920, 1544],
        ['a TV with a long line', 1080, 1920, 1440],
        ['an iPad', 820, 1180, 923],
    ])(
        'a premiere on %s that stands has the whole poster above the words',
        async (_, w, h, words) => {
            await open({ cinema: { design: 'premiere' } });
            Object.assign(win, { innerWidth: w, innerHeight: h });
            Object.defineProperty(win.HTMLElement.prototype, 'offsetTop', { get: () => words });
            await film({ title: 'Paper Moons' });
            const of = name => parseFloat(placed(name));
            expect(of('high') / of('wide')).toBeCloseTo(1.5, 1);
            expect(of('top') + of('high')).toBeLessThan(words);
            expect(of('top') + of('high')).toBeGreaterThan(words - w * 0.07);
            expect(of('top')).toBeLessThanOrEqual(of('edge') + 1);
            expect(Math.abs(of('wide') + 2 * of('edge') - w)).toBeLessThan(2);
        }
    );

    test('a premiere measures its words again when their letters come late', async () => {
        await open({ cinema: { design: 'premiere' } });
        Object.assign(win, { innerWidth: 1080, innerHeight: 1920 });
        let words = 1494; // Two lines in the letters that stand in for them
        Object.defineProperty(win.HTMLElement.prototype, 'offsetTop', { get: () => words });
        let arrive;
        const ready = new Promise(done => (arrive = done));
        win.document.fonts = { status: 'loading', ready, addEventListener() {} };
        win.cinemaDisplay.update({ ...FILM, key: 'plex-2', title: 'Salt' });
        await later(300);
        words = 1544;
        arrive();
        await later(7000);
        const of = name => parseFloat(placed(name));
        expect(of('top') + of('high')).toBeGreaterThan(words - 1080 * 0.07);
    });

    test('a premiere without its poster hangs no empty frame', async () => {
        await open({ cinema: { design: 'premiere' } });
        gone = ['p3'];
        await film({ posterUrl: '/image?path=/p3' });
        expect(stage().dataset.design).toBe('scene');
        gone = ['p4', 'b4'];
        await film({
            key: 'plex-4',
            posterUrl: '/image?path=/p4',
            backgroundUrl: '/image?path=/b4',
        });
        expect(stage().dataset.design).toBe('premiere');
        expect(stage().querySelector('.card.is-on .melt')).toBeNull();
        expect(said('.tag')).toBe('Orbit Nine');
    });

    test('a premiere has the tagline, or else the title', async () => {
        await open({ cinema: { design: 'premiere' } });
        expect(said('.tag')).toBe('Eight came back');
        await film({ tagline: '', title: 'Paper Moons' });
        expect(said('.tag')).toBe('Paper Moons');
    });

    test('a scene has the logo of the film and who is in it', async () => {
        await open({ cinema: { design: 'scene' } });
        expect(stage().querySelector('.is-on .still').src).toContain('b1');
        expect(stage().querySelector('.is-on .logo').src).toContain('l1');
        expect(stage().querySelectorAll('.is-on .cast span')).toHaveLength(4);
        gone = ['l1'];
        await film({ clearLogoUrl: null });
        expect(said('.name')).toBe('Orbit Nine');
    });
});

test('an album that is on its way tells who made it, and its square cover stays whole', async () => {
    const album = {
        key: 'lidarr_1',
        title: 'Slow Tide',
        type: 'music',
        comingSoon: true,
        releaseDate: '2027-01-11',
        artist: 'The Paper Boats',
        tagline: 'The Paper Boats',
        year: 2027,
        posterUrl: '/image?server=Lidarr&path=/c1',
        backgroundUrl: '/image?server=Lidarr&path=/a1',
    };
    await open({ media: [album], cinema: { design: 'museum' } });
    expect(said('.small')).toBe('The Paper Boats  ·  2027');
    expect(win.document.body.classList.contains('cinema-whole-picture')).toBe(true);
    await change({ design: 'premiere' });
    expect(said('.tag')).toBe('Slow Tide');
    expect(said('.meta')).toContain('The Paper Boats');
    await change({ design: 'scene' });
    expect(said('.words .meta')).toContain('The Paper Boats');

    // The pen is there on a real screen: then the cover gets the shape of a poster
    const drawn = [];
    const pen = new Proxy(
        {},
        {
            get: (_, name) =>
                name === 'drawImage'
                    ? (...args) => drawn.push(args)
                    : name === 'getImageData'
                      ? () => ({ data: new Uint8ClampedArray(4) })
                      : () => ({ addColorStop() {} }),
            set: () => true,
        }
    );
    win.HTMLCanvasElement.prototype.getContext = () => pen;
    win.HTMLCanvasElement.prototype.toDataURL = function () {
        return `data:${this.width}x${this.height}`;
    };
    await change({ design: 'museum' });
    expect(stage().querySelector('.place > img').src).toBe('data:1000x1500');
    expect(drawn.some(([, ...at]) => at.join() === '0,250,1000,1000')).toBe(true);
});

describe('the sign at the door', () => {
    const word = () =>
        [...stage().querySelectorAll('.states > .is-on .word span')].map(one => one.textContent);
    const line = () => stage().querySelector('.states > .is-on .line').textContent;
    const evening = minutes => ({
        door: { evening: { startsAt: Date.now() + minutes * MINUTE, isBlind: false } },
    });

    test('counts down to the film by itself', async () => {
        await open({ cinema: { design: 'door', header: { enabled: true, text: 'Welcome' } } });
        expect(word()).toEqual(['Welcome']);
        await change(evening(17));
        expect(stage().dataset.state).toBe('tonight');
        expect(word()[0]).toMatch(/\d:\d\d/);
        await later(3 * MINUTE);
        expect(word()).toEqual(['Doors', 'open']);
        expect(line()).toBe('The film starts in 14 minutes');
        await later(12 * MINUTE);
        expect(word()).toEqual(['Take your', 'seats']);
        await later(3 * MINUTE);
        expect(line()).toBe('The film is about to start');
        // Nobody started a film after all
        await later(31 * MINUTE);
        expect(word()).toEqual(['Welcome']);
        await change({ door: { evening: null } });
        expect(stage().dataset.state).toBe('idle');
    });

    test('a date after the words comes on a line of its own', async () => {
        const text = 'Coming Soon · 14 February';
        await open({ cinema: { design: 'door', header: { enabled: true, text } } });
        expect(word()).toEqual(['Coming', 'Soon']);
        expect(line()).toBe('14 February');
    });

    test('without words above the poster it has the name of the cinema', async () => {
        const door = { name: 'The Rialto' };
        await open({ cinema: { design: 'door', door, header: { enabled: false } } });
        expect(word()).toEqual(['The', 'Rialto']);
        expect(said('.cinema')).toBe('');
    });
});

test('without a scene there is the poster, and without a poster its title', async () => {
    await open({ cinema: { design: 'scene' } });
    await film({ backgroundUrl: null });
    expect(design()).toBe('premiere');
    await film({ key: 'plex-3', backgroundUrl: null, posterUrl: null });
    expect(design()).toBe('lightbox');
    expect(stage().querySelector('.blank').textContent).toContain('Orbit Nine');
});

test('another design, other words and no words show at once', async () => {
    await open({ cinema: { design: 'lightbox', header: { enabled: true, text: 'Now Playing' } } });
    await change({ header: { enabled: true, text: 'Tonight' } });
    expect(said('.sign')).toBe('Tonight');
    await change({ design: 'scene' });
    expect(design()).toBe('scene');
    expect(said('.kind')).toBe('Tonight');
    await change({ header: { enabled: false, text: 'Tonight' } });
    expect(said('.kind')).toBe('');
    expect(win.document.querySelectorAll('#cinema-design')).toHaveLength(1);
});

describe('the chosen change of film', () => {
    const turns = {
        selectionMode: 'single',
        singleTransition: 'roll',
        enabledTransitions: ['roll'],
    };
    const withPictures = () => {
        const pen = { createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) };
        for (const name of ['drawImage', 'putImageData', 'fillRect', 'scale', 'save', 'restore'])
            pen[name] = () => {};
        pen.translate = () => {};
        pen.getImageData = (x, y, w, h) => pen.createImageData(w, h);
        pen.createLinearGradient = pen.createRadialGradient = () => ({ addColorStop() {} });
        win.HTMLCanvasElement.prototype.getContext = () => pen;
        win.HTMLCanvasElement.prototype.toBlob = done => done({});
        win.URL.createObjectURL = jest.fn(() => 'blob:https://example.test/1');
        win.URL.revokeObjectURL = jest.fn();
    };

    test.each(['lightbox', 'premiere', 'scene', 'museum'])('is played in %s', async name => {
        await open({
            cinema: {
                design: name,
                poster: { cinematicTransitions: turns, transitionDuration: 3 },
            },
        });
        withPictures();
        const play = jest.spyOn(win.PosterramaChanges, 'play');
        await film({ title: 'Salt' });
        expect(play).toHaveBeenCalledTimes(1);
        expect(play.mock.calls[0][3]).toMatchObject({ name: 'roll', ms: 3000 });
        expect(stage().querySelectorAll('.card, .room.is-on')).toHaveLength(1);
        expect(stage().querySelector('.is-quiet')).toBeNull();
        const { createObjectURL, revokeObjectURL } = win.URL;
        expect(revokeObjectURL).toHaveBeenCalledTimes(createObjectURL.mock.calls.length);
    });

    test('a picture that cannot be read fades, and its words come back', async () => {
        await open({
            cinema: {
                design: 'premiere',
                poster: { cinematicTransitions: turns, transitionDuration: 3 },
            },
        });
        await film({ title: 'Salt', tagline: 'Dry' });
        expect(stage().querySelectorAll('.card')).toHaveLength(1);
        expect(stage().querySelector('.is-quiet')).toBeNull();
        expect(said('.tag')).toBe('Dry');
    });
});

test('the own arrangement comes back as it was', async () => {
    await open({ cinema: { design: 'museum' } });
    expect(win.document.body.style.getPropertyValue('--cinema-card-width')).not.toBe('');
    await change({ design: 'classic' });
    expect(stage()).toBeNull();
    expect(design()).toBeUndefined();
    expect(win.document.body.className).not.toMatch(/design/);
    expect(win.document.body.style.getPropertyValue('--cinema-card-width')).toBe('');
    expect(win.document.getElementById('poster').style.backgroundImage).toContain('p1');
});

test('the next film takes the place of the one before, and nothing stays behind', async () => {
    await open({ cinema: { design: 'lightbox' } });
    for (const n of [2, 3, 4]) await film({ key: `plex-${n}`, posterUrl: `/image?path=/p${n}` });
    const posters = [...stage().querySelectorAll('.place img')].map(img => img.src);
    expect(posters).toHaveLength(1);
    expect(posters[0]).toContain('p4');
    expect(stage().querySelectorAll('.texts > *')).toHaveLength(1);
    expect(stage().querySelectorAll('.rooms > *')).toHaveLength(1);
});

describe('something that moves over the poster', () => {
    const layer = () => win.document.createElement('div');

    test.each(['lightbox', 'museum', 'premiere', 'scene', 'classic'])(
        'lies on the poster itself in %s, and goes with it',
        async design => {
            await open({ cinema: { design } });
            const { lay, media, isMoving } = win.__posterramaPoster;
            expect([media.key, isMoving]).toEqual(['plex-1', false]);
            const element = layer();
            const isLaid = lay(element);
            // A design that shows no poster has no place for it
            expect(isLaid).toBe(!!element.parentElement);
            if (design !== 'scene') expect(isLaid).toBe(true);
            await film({ posterUrl: '/image?path=/p2' });
            expect(win.__posterramaPoster.media.key).toBe('plex-2');
            // Who still holds the one before cannot put anything over the new one
            expect(lay(layer())).toBe(false);
            if (design !== 'classic') expect(win.document.contains(element)).toBe(false);
        }
    );

    test('a page tells which poster comes, and that the one before goes', async () => {
        await open({ cinema: { design: 'premiere' } });
        const heard = [];
        win.addEventListener('posterrama:poster-goes', () => heard.push('goes'));
        win.addEventListener('posterrama:poster', event => heard.push(event.detail.media.key));
        await film({ posterUrl: '/image?path=/p2' });
        expect(heard).toEqual(['goes', 'plex-2']);
    });

    test('a moving poster of somebody shows, unless they chose another one for it', async () => {
        await open({
            cinema: { design: 'classic' },
            media: [{ ...FILM, motionPosterUrl: '/local-media/motion/a.mp4' }],
        });
        const video = () => win.document.getElementById('poster-video');
        expect(win.__posterramaPoster.isMoving).toBe(true);
        expect(video()).not.toBeNull();
        win.PosterramaLiving = { wantsOwn: () => false };
        win.__posterramaPoster.again();
        await later(4000);
        expect(win.__posterramaPoster.isMoving).toBe(false);
        expect(video()).toBeNull();
    });

    test('the next poster waits for a great moment, but not for long', async () => {
        await open({
            cinema: { design: 'premiere', rotationIntervalMinutes: 1 },
            media: [FILM, { ...FILM, key: 'plex-2', posterUrl: '/image?path=/p2' }],
        });
        const now = () => win.__posterramaPoster?.media.key;
        const first = now();
        win.PosterramaLiving = { calm: () => new Promise(() => {}), isOn: () => true };
        await later(58000);
        expect(now()).toBe(first);
        await later(16000);
        expect(now()).not.toBe(first);
    });
});
