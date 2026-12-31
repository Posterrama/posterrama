/**
 * Cinema: the teaser poster, the cast and the day a film came out. When each comes, and that the
 * poster is always there when something is missing.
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
        const file = /cinema\/scenes\.js/.test(node.src || '') && 'cinema/scenes.js';
        if (file) win.eval(read(file));
        if (node.onload) global.setTimeout(node.onload, 1);
        return node;
    };
    win.appConfig = config;
    win.eval(read('core.js'));
    win.eval(read('cinema/cinema-display.js'));
    win.document.dispatchEvent(new win.Event('DOMContentLoaded'));
    await later(4000);
}
const scene = () => win.document.querySelector('.scn.is-on');
const kind = () => /scn-(\w+)/.exec(scene()?.className || '')?.[1] || 'poster';
const said = selector => scene()?.querySelector(selector)?.textContent;
const header = () => win.document.querySelector('.cinema-header')?.textContent;
const change = async scenes => {
    win.cinemaDisplay.updateConfig({ cinema: { scenes } });
    await later(3000);
};
const plan = (media, wishes) =>
    win.PosterramaScenes.planOf(media, { turnMs: 5 * MINUTE, ...wishes }).map(one => one.kind);

beforeEach(() => {
    jest.useFakeTimers({ now: new Date(2026, 11, 31, 12) });
    gone = [];
});
afterEach(() => {
    jest.useRealTimers();
    win.close();
});

test('as it was: nothing is loaded, asked for or shown when all of it is off', async () => {
    await open();
    expect(win.PosterramaScenes).toBeUndefined();
    expect(kind()).toBe('poster');
    expect(header()).toBe('Now Playing');
    expect(asked[0]).not.toMatch(/faces|day=/);
});

describe('what comes when', () => {
    beforeEach(() => open({ cinema: { scenes: { teaser: 'always' } } }));

    test('the time of a film is divided, and the day itself comes first', () => {
        const all = win.PosterramaScenes.planOf(FILM, {
            teaser: 'turns',
            cast: true,
            years: 10,
            turnMs: 5 * MINUTE,
        });
        expect(all.map(one => one.kind)).toEqual(['years', 'poster', 'teaser', 'cast']);
        expect(all.reduce((sum, one) => sum + one.ms, 0)).toBe(5 * MINUTE);
        expect(plan(FILM, { teaser: 'always', cast: true })).toEqual(['teaser', 'cast']);
        expect(plan(FILM, {})).toEqual(['poster']);
    });

    test('films that follow each other fast get one thing each, in turns', () => {
        const wishes = { teaser: 'turns', cast: true, turnMs: 20000 };
        expect([0, 1, 2, 3].flatMap(count => plan(FILM, { ...wishes, count }))).toEqual([
            'cast',
            'poster',
            'teaser',
            'cast',
        ]);
        expect(plan(FILM, { ...wishes, years: 10, count: 2 })).toEqual(['years']);
    });

    test('only the poster without a scene, without faces, and for what is no film', () => {
        const wishes = { teaser: 'always', cast: true, years: 10 };
        expect(plan({ ...FILM, backgroundUrl: null, cast: ['A', 'B'] }, wishes)).toEqual([
            'poster',
        ]);
        for (const other of [{ type: 'game' }, { isWhole: true }, { ownPoster: true }])
            expect(plan({ ...FILM, ...other }, wishes)).toEqual(['poster']);
        expect(plan({ ...FILM, cast: FILM.cast.slice(0, 3) }, { cast: true })).toEqual(['poster']);
    });
});

describe('the teaser poster', () => {
    test('says what a film poster says', async () => {
        await open({ cinema: { scenes: { teaser: 'always' } } });
        expect(kind()).toBe('teaser');
        expect(said('.tagline')).toBe('Eight came back');
        expect(said('.when')).toBe('2016');
        expect(said('.bill').replace(/\s+/g, ' ').trim()).toBe(
            'Paper Moon presents a film by Mara Lindqvist starring Actor Number 1 ' +
                'Actor Number 2 Actor Number 3 Actor Number 4 and Actor Number 5'
        );
        expect(said('.facts')).toBe('PG-13118 min4KHDR');
        expect(scene().querySelector('.logo')).not.toBeNull();
        expect(win.document.body.classList.contains('cinema-scene-covers')).toBe(true);
    });

    test('the title in letters when there is no logo, and names are never read as HTML', async () => {
        const film = { ...FILM, clearLogoUrl: null, title: '<b>Salt</b>', directors: ['<i>x</i>'] };
        await open({ media: [film], cinema: { scenes: { teaser: 'always' } } });
        expect(said('h1')).toBe('<b>Salt</b>');
        expect(scene().querySelector('.bill i')).toBeNull();
    });

    test('takes turns with the poster, and stands still during a pause', async () => {
        await open({ cinema: { rotationIntervalMinutes: 0, scenes: { teaser: 'turns' } } });
        expect(kind()).toBe('poster');
        await later(2.5 * MINUTE);
        expect(kind()).toBe('teaser');
        win.__posterramaPaused = true;
        await later(10 * MINUTE);
        expect(kind()).toBe('teaser');
        win.__posterramaPaused = false;
        await later(2.6 * MINUTE);
        expect(kind()).toBe('poster');
        expect(win.document.querySelectorAll('.scn')).toHaveLength(0);
    });

    test('the poster stays when the scene cannot be loaded', async () => {
        gone = ['/b1'];
        await open({ cinema: { scenes: { teaser: 'always' } } });
        await later(MINUTE);
        expect(kind()).toBe('poster');
    });

    test('comes and goes with the setting, also while a film is shown', async () => {
        await open();
        await change({ teaser: 'always' });
        expect(kind()).toBe('teaser');
        await change({ teaser: 'never' });
        expect(kind()).toBe('poster');
        expect(win.document.body.className).not.toMatch(/cinema-scene/);
    });
});

test('a trailer goes for as long as something else has its turn', async () => {
    await open({ cinema: { rotationIntervalMinutes: 0, scenes: { teaser: 'turns' } } });
    const calls = [];
    let isPlaying = true;
    win.PosterramaScenes.start(FILM, {
        teaser: 'turns',
        turnMs: MINUTE,
        isBusy: () => isPlaying,
        makeRoom: what => {
            calls.push(what);
            isPlaying = what === 'poster';
        },
    });
    await later(33000);
    expect(kind()).toBe('teaser');
    await later(31000);
    expect(kind()).toBe('poster');
    expect(calls).toEqual(['poster', 'teaser', 'poster']);
    // One that begins by itself takes the screen
    await later(31000);
    expect(kind()).toBe('teaser');
    isPlaying = true;
    await later(1000);
    expect(kind()).toBe('poster');
});

test('the cast: faces, names and roles, and the faces are asked for', async () => {
    await open({ cinema: { scenes: { cast: true } } });
    expect(asked[0]).toContain('faces=1');
    expect(kind()).toBe('poster');
    await later(4.4 * MINUTE);
    expect(kind()).toBe('cast');
    const cards = [...scene().querySelectorAll('figure')];
    expect(cards).toHaveLength(4);
    expect(cards[0].querySelector('h2').textContent).toBe('ActorNumber 1');
    expect(cards[0].querySelector('.role').textContent).toBe('Role 1');
});

test('a face that is not there makes room for the next', async () => {
    gone = ['face2'];
    await open({ cinema: { scenes: { cast: true } } });
    await later(4.4 * MINUTE);
    const roles = [...scene().querySelectorAll('.role')].map(one => one.textContent);
    expect(roles).toEqual(['Role 1', 'Role 3', 'Role 4', 'Role 5']);
});

describe('films of this day', () => {
    const others = Array.from({ length: 20 }, (_, i) => ({
        ...FILM,
        key: `plex-other${i}`,
        title: `Other ${i}`,
        releaseDate: '1999-06-15',
    }));
    const scenes = { anniversary: true };

    test('come soon after the start and say how long ago it was', async () => {
        await open({ media: [...others, FILM], cinema: { scenes } });
        expect(asked[0]).toContain('day=12-31');
        // The films are shuffled: it can also be the first one
        for (let i = 0; i < 2 && win.__posterramaCurrentMedia.title !== 'Orbit Nine'; i++) {
            win.__posterramaPlayback.next();
            await later(3000);
        }
        expect(win.__posterramaCurrentMedia.title).toBe('Orbit Nine');
        expect(kind()).toBe('years');
        expect(said('.number')).toBe('10');
        expect(said('.day')).toBe('31 December 2016');
        expect(header()).toBe('10 years ago today');
        await later(25000);
        expect(kind()).toBe('poster');
        win.__posterramaPlayback.next();
        await later(3000);
        expect(header()).toBe('Now Playing');
    });

    test('not on the first of January, which stands for "only the year is known"', async () => {
        jest.setSystemTime(new Date(2027, 0, 1, 12));
        await open({
            media: [{ ...FILM, releaseDate: '2016-01-01' }],
            cinema: { scenes },
        });
        expect(kind()).toBe('poster');
        expect(header()).toBe('Now Playing');
    });

    test('one year ago', async () => {
        await open({ media: [{ ...FILM, releaseDate: '2025-12-31' }], cinema: { scenes } });
        expect(header()).toBe('1 year ago today');
        expect(said('.ago')).toBe('Year ago today');
    });

    test('nothing on the day itself that a film comes out', async () => {
        await open({ media: [{ ...FILM, releaseDate: '2026-12-31' }], cinema: { scenes } });
        expect(kind()).toBe('poster');
        expect(header()).toBe('Now Playing');
    });
});
