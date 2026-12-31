/**
 * Look: what is changed is saved, nothing is lost, and a setting only shows where it does something.
 */
const { openAdmin, closeAdmin, serve, flush } = require('../../test-support/admin-page');

let look, settings, view, stored, hold, tell, app;

const open = async (
    config = {},
    path = [],
    { films = [], profiles = [], env = {}, players = {} } = {}
) => {
    stored = JSON.parse(JSON.stringify(config));
    hold = null;
    serve({
        '/api/admin/config': async (sent, method) => {
            if (method !== 'POST') return { config: stored, env };
            Object.assign(stored, JSON.parse(JSON.stringify(sent.config)));
            await hold;
            return { success: true };
        },
        '/api/profiles': (sent, method) => (method === 'GET' ? profiles : {}),
        '/get-media': { body: films },
        '/api/players': { body: players },
        '/api/': { body: {} },
    });
    app = { go: jest.fn(), title() {}, badge: jest.fn() };
    const root = document.getElementById('main');
    view = await look.show(root, app, path);
    view.shown();
    await flush();
};
const cinema = more => ({ cinemaMode: true, cinema: more || {} });
const moments = more => cinema({ header: { contextHeaders: { enabled: true, ...more } } });
const line = key => document.querySelector(`#main [data-key="${key}"]`);
const shows = key => !!line(key) && !line(key).hidden;
const press = (text, from = document) =>
    [...from.querySelectorAll('button')].find(one => one.textContent.trim() === text).click();
const head = text =>
    [...document.querySelectorAll('.head button')].find(one => one.textContent === text);
const status = () => document.querySelector('.head [role=status]').textContent;
const mode = () => document.querySelector('.look-panel .seg [aria-pressed=true]').textContent;
const type = (input, text) => {
    input.focus();
    input.value = text;
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
};
const choose = (key, text) => {
    line(key).querySelector('.select').click();
    [...document.querySelectorAll('.menu.list [role=option]')]
        .find(one => one.textContent === text)
        .click();
};

beforeEach(() => {
    jest.resetModules();
    const load = openAdmin();
    window.ResizeObserver = global.ResizeObserver = class {
        observe() {}
        disconnect() {}
    };
    global.history = window.history;
    const heard = {};
    window.EventSource = global.EventSource = class {
        addEventListener(name, handler) {
            heard[name] = handler;
        }
        close() {}
    };
    tell = name => heard[name]?.({ data: '{}' });
    look = load('look');
    settings = load('look-settings');
});
afterEach(() => {
    view?.leave();
    delete global.ResizeObserver;
    delete global.EventSource;
    delete global.history;
    closeAdmin();
});

test('a text for a moment can be typed to the end', async () => {
    await open(moments({ weekend: '' }), ['top']);
    const input = document.querySelector('[aria-label="Text when: At the weekend"]');
    for (const text of ['S', 'Sa', 'Saturday fun']) type(input, text);
    expect(input.isConnected).toBe(true);
    expect(document.activeElement).toBe(input);
    head('Save').click();
    await flush();
    expect(stored.cinema.header.contextHeaders.weekend).toBe('Saturday fun');
});

test('the text for 90% or more is the new one, unless it is an own text', async () => {
    const field = () => document.querySelector('[aria-label="Text when: Rated 90% or more"]').value;
    await open(moments({ certifiedFresh: 'Certified Fresh' }), ['top']);
    expect(field()).toBe('Highly Rated');
    expect(status()).toBe('Everything is saved');
    view.leave();
    await open(moments({ certifiedFresh: 'A gem' }), ['top']);
    expect(field()).toBe('A gem');
});

test('a change while saving stays a change, and can be undone and saved', async () => {
    await open(cinema(), ['poster']);
    choose('cinema.poster.style', 'Polaroid');
    let go;
    hold = new Promise(resolve => (go = resolve));
    head('Save').click();
    await flush();
    choose('cinema.poster.overlay', 'Film grain');
    // The server tells every page about the save, this one too
    tell('config-updated');
    go();
    hold = null;
    await flush();
    expect(stored.cinema.poster).toMatchObject({ style: 'polaroid', overlay: 'none' });
    expect(status()).toBe('1 change not saved');
    head('Undo').click();
    expect(status()).toBe('Everything is saved');
    expect(line('cinema.poster.style').querySelector('.select').textContent).toBe('Polaroid');
    choose('cinema.poster.overlay', 'Film grain');
    head('Save').click();
    await flush();
    expect(stored.cinema.poster).toMatchObject({ style: 'polaroid', overlay: 'grain' });
    expect(status()).toBe('Everything is saved');
});

describe('saved on another page', () => {
    test('is shown here', async () => {
        await open(cinema({ poster: { overlay: 'none' } }), ['poster']);
        stored.cinema = { poster: { overlay: 'grain' } };
        tell('config-updated');
        await flush();
        expect(line('cinema.poster.overlay').textContent).toContain('Film grain');
    });

    test('does not touch work that is not saved, also when that began just now', async () => {
        await open(cinema({ poster: { overlay: 'none' } }), ['poster']);
        stored.cinema = { poster: { overlay: 'grain' } };
        tell('config-updated');
        choose('cinema.poster.style', 'Polaroid');
        await flush();
        expect(status()).toBe('1 change not saved');
        expect(line('cinema.poster.style').textContent).toContain('Polaroid');
    });

    test('is shown after saving, when there was work here at the time', async () => {
        await open(cinema({ poster: { overlay: 'none' } }), ['poster']);
        choose('cinema.poster.style', 'Polaroid');
        stored.cinema = { poster: { overlay: 'grain' } };
        tell('config-updated');
        await flush();
        head('Save').click();
        await flush();
        await flush();
        expect(stored.cinema.poster).toMatchObject({ style: 'polaroid', overlay: 'grain' });
        expect(line('cinema.poster.style').textContent).toContain('Polaroid');
        expect(line('cinema.poster.overlay').textContent).toContain('Film grain');
        expect(status()).toBe('Everything is saved');
    });

    test('the same settings leave the page and Undo alone', async () => {
        await open(cinema(), ['poster']);
        choose('cinema.poster.style', 'Polaroid');
        choose('cinema.poster.style', 'Floating');
        const field = line('cinema.poster.style');
        tell('config-updated');
        await flush();
        expect(field.isConnected).toBe(true);
        expect(head('Undo').disabled).toBe(false);
    });
});

describe('a profile', () => {
    test('keeps what was changed in it on another page', async () => {
        const profile = {
            id: 'p1',
            name: 'Film room',
            settings: cinema({ poster: { overlay: 'none' } }),
        };
        let sent;
        await open(cinema(), ['profile', 'p1'], { profiles: [profile] });
        const answers = global.fetch;
        global.fetch = async (url, options) => {
            if (options.method === 'PATCH') sent = JSON.parse(options.body).settings;
            return answers(url, options);
        };
        await view.open(['profile', 'p1']);
        view.open(['poster']);
        choose('cinema.poster.style', 'Polaroid');
        // Meanwhile, at Screens and in another tab
        const times = { enabled: true, on: '08:00', off: '23:00', days: {} };
        profile.settings = {
            ...cinema({ poster: { overlay: 'grain' } }),
            displaySchedule: times,
            syncEnabled: false,
        };
        head('Save').click();
        await flush();
        await flush();
        expect(sent).toMatchObject({ displaySchedule: times, syncEnabled: false });
        expect(sent.cinema.poster).toMatchObject({ style: 'polaroid', overlay: 'grain' });
    });

    test('shows what its screens show, and only stores what was changed in it', async () => {
        const profile = { id: 'p1', name: 'Kids', settings: { cinema: { poster: {} } } };
        const all = { ...cinema({ poster: { overlay: 'grain' } }), uiScaling: { global: 130 } };
        let sent;
        await open(all, ['profile', 'p1'], { profiles: [profile] });
        const answers = global.fetch;
        global.fetch = async (url, options) => {
            if (options.method === 'PATCH') sent = JSON.parse(options.body).settings;
            return answers(url, options);
        };
        await view.open(['profile', 'p1']);
        expect(mode()).toBe('Cinema');
        view.open(['poster']);
        choose('cinema.poster.style', 'Polaroid');
        head('Save').click();
        await flush();
        await flush();
        expect(sent).toEqual({ cinema: { poster: { style: 'polaroid' } } });
    });
});

describe('Undo', () => {
    test('has nothing to do after choosing what was chosen already', async () => {
        await open(cinema());
        press('Cinema');
        expect(head('Undo').disabled).toBe(true);
        press('Noir');
        const count = status();
        press('Noir');
        expect(status()).toBe(count);
        head('Undo').click();
        expect(status()).toBe('Everything is saved');
        expect(head('Undo').disabled).toBe(true);
    });

    test('goes back in one press after a search result in another mode', async () => {
        await open(cinema());
        view.open(['layout', 'wallart']);
        expect(status()).toContain('Saving turns on Wallart');
        head('Undo').click();
        expect(status()).toBe('Everything is saved');
        view.open([]);
        expect(mode()).toBe('Cinema');
    });
});

test('another poster to try goes to the preview as it is', async () => {
    const films = ['Paper', 'Lantern'].map(title => ({
        key: `plex-Attic-${title}`,
        title,
        posterUrl: `/image?path=/${title}`,
    }));
    await open(cinema(), [], { films });
    const show = jest.fn();
    document.querySelector('iframe').contentWindow.__posterramaPlayback = { show };
    document.querySelector('.strip [aria-label=Lantern]').click();
    expect(show).toHaveBeenCalledWith(expect.objectContaining({ key: 'plex-Attic-Lantern' }));
});

describe('the text above the poster', () => {
    const TEXT = 'cinema.header.text';
    const OTHERWISE = 'cinema.header.contextHeaders.default';
    const turnOn = () => line('cinema.header.contextHeaders.enabled').querySelector('.sw').click();
    const words = key => line(key).querySelector('input').value;

    test('becomes the text for all other moments, and one Undo takes it back', async () => {
        await open(cinema({ header: { text: 'Welcome home' } }), ['top']);
        turnOn();
        await flush();
        expect([shows(TEXT), shows(OTHERWISE)]).toEqual([false, true]);
        expect(words(OTHERWISE)).toBe('Welcome home');
        head('Undo').click();
        expect(status()).toBe('Everything is saved');
        expect(words(TEXT)).toBe('Welcome home');
    });

    test('does not replace a text for other moments that was chosen before', async () => {
        const header = { text: 'Welcome home', contextHeaders: { default: 'Film time' } };
        await open(cinema({ header }), ['top']);
        turnOn();
        await flush();
        expect(words(OTHERWISE)).toBe('Film time');
    });
});

test('a code for the trailer says for which titles there is none', async () => {
    const promotional = { qrCode: { enabled: false } };
    await open(cinema({ promotional }), ['code']);
    const note = () => document.querySelector('.look-panel .note')?.textContent || '';
    expect(note()).toBe('');
    line('cinema.promotional.qrCode.enabled').querySelector('.sw').click();
    await flush();
    expect(note()).toContain('with Plex, let it open IMDb');
    choose('cinema.promotional.qrCode.urlType', 'IMDb');
    expect(note()).toBe('');
});

test('a code that opened a place that is gone now opens the trailer', async () => {
    const promotional = { qrCode: { enabled: true, urlType: 'tmdb' }, showWatchProviders: true };
    const jellyfin = { type: 'jellyfin', name: 'Attic', enabled: true };
    await open({ ...cinema({ promotional }), mediaServers: [jellyfin] }, ['code']);
    const opens = line('cinema.promotional.qrCode.urlType');
    expect(opens.querySelector('[role=combobox]').textContent).toBe('The trailer');
    expect(document.querySelector('.look-panel .note')).toBeNull();
    // Only looking at it is no change
    expect(status()).toBe('Everything is saved');
});

test('the address in a code is an address', async () => {
    const promotional = { qrCode: { enabled: true, urlType: 'custom' } };
    await open(cinema({ promotional }), ['code']);
    const input = line('cinema.promotional.qrCode.url').querySelector('input');
    type(input, 'Even pauze');
    expect(status()).toBe('“Address” is not right yet');
    // Not in the way when the code opens something else
    choose('cinema.promotional.qrCode.urlType', 'IMDb');
    expect(status()).toBe('1 change not saved');
    head('Save').click();
    await flush();
    expect(stored.cinema.promotional.qrCode).toMatchObject({ urlType: 'imdb', url: '' });
    choose('cinema.promotional.qrCode.urlType', 'An address of my own');
    type(
        line('cinema.promotional.qrCode.url').querySelector('input'),
        ' https://example.test/menu'
    );
    head('Save').click();
    await flush();
    expect(stored.cinema.promotional.qrCode.url).toBe('https://example.test/menu');
});

test('the lines under the topics say what a value is about', async () => {
    await open(cinema({ globalEffects: { contrast: 120 }, background: { vignette: 'subtle' } }));
    const topics = Object.fromEntries(
        [...document.querySelectorAll('.topics a')].map(one => [
            one.querySelector('b').textContent,
            one.querySelector('.small').textContent,
        ])
    );
    expect(topics['Colour and light']).toBe('No filter, Contrast 120%');
    expect(topics.Background).toBe('One colour, Edges a little darker, Glow around the poster');
    expect(topics['Font and colour']).toBe('Cinematic (Bebas Neue), Custom colour, Soft shadow');
    // What is off says so, and what is on does not repeat its own name
    expect(topics.Trailer).toBe('Off');
    expect(topics['Above the poster']).toMatch(/^“Now Playing”, /);
});

test.each([
    ['cinema', { cinemaMode: true }],
    ['screensaver', {}],
])('only games can be seen and turned off in %s', async (_name, chosen) => {
    const key = 'wallartMode.gamesOnly';
    const said = () => document.querySelector('.topics a[href="#look/games"] .small').textContent;
    await open({ ...chosen, wallartMode: { enabled: false, gamesOnly: true } });
    expect(said()).toBe('On');
    view.open(['games']);
    line(key).querySelector('[role=switch]').click();
    head('Save').click();
    await flush();
    expect(stored.wallartMode.gamesOnly).toBe(false);
    view.open([]);
    expect(said()).toBe('Off');
});

test('what hangs on the wall is one choice, one step back, and says what is missing', async () => {
    const key = 'wallartMode.musicMode.enabled';
    await open({ wallartMode: { enabled: true, gamesOnly: true } }, ['content']);
    const chosen = () => line(key).querySelector('[aria-pressed=true]').textContent;
    expect(chosen()).toBe('Games');
    press('Music', line(key));
    expect(document.querySelector('.look-panel .note').textContent).toContain('Plex');
    expect(status()).toMatch(/^2 changes/);
    head('Undo').click();
    expect([chosen(), status()]).toEqual(['Games', 'Everything is saved']);
    press('Music', line(key));
    head('Save').click();
    await flush();
    expect(stored.wallartMode).toMatchObject({ gamesOnly: false, musicMode: { enabled: true } });
});

test('a topic begins at its top, and on the way back the list is where it was', async () => {
    await open(cinema());
    const scrollTo = jest.spyOn(window, 'scrollTo').mockImplementation(() => {});
    // On a computer the example stands beside the panel, on a phone above it
    let isPhone = false;
    const box = jest.spyOn(window.Element.prototype, 'getBoundingClientRect');
    box.mockImplementation(function () {
        const isPanel = this.classList.contains('look-panel');
        return { left: isPanel && !isPhone ? 700 : 0, top: isPanel ? -300 : 0 };
    });
    window.scrollY = 900;
    await view.open(['bottom']);
    expect(scrollTo).toHaveBeenLastCalledWith(0, 0);
    window.scrollY = 300;
    scrollTo.mockClear();
    // Another choice in the same topic moves nothing
    await view.open(['bottom']);
    expect(scrollTo).not.toHaveBeenCalled();
    await view.open([]);
    expect(scrollTo).toHaveBeenLastCalledWith(0, 900);

    isPhone = true;
    window.scrollY = 900;
    await view.open(['bottom']);
    // The panel begins at 600: the example above it stays in view
    expect(scrollTo).toHaveBeenLastCalledWith(0, 600);
    await view.open([]);
    expect(scrollTo).toHaveBeenLastCalledWith(0, 900);
    window.scrollY = 0;
    box.mockRestore();
    scrollTo.mockRestore();
});

test('the same groups in the same order in every mode, each with something in it', async () => {
    const names = settings.GROUPS.map(([id]) => id);
    for (const topics of Object.values(settings.TOPICS)) {
        const order = topics.map(topic => names.indexOf(topic.group));
        expect(order).toEqual([...order].sort((a, b) => a - b));
        expect(order).not.toContain(-1);
        expect(new Set(topics.map(topic => topic.id)).size).toBe(topics.length);
    }
    await open(cinema());
    expect([...document.querySelectorAll('.topics h3')].map(one => one.textContent)).toEqual([
        'Look',
        'Texts',
        'Extras',
        'The screens',
    ]);
});

test('a name between the settings is only there with something below it', async () => {
    await open(cinema({ footer: { type: 'metadata' } }), ['bottom']);
    const parts = () =>
        [...document.querySelectorAll('.part')]
            .filter(one => !one.hidden)
            .map(one => one.textContent);
    expect(parts()).toEqual(['Film details', 'Font and colour']);
    press('Tagline', line('cinema.footer.type'));
    expect(parts()).toEqual(['Font and colour']);
});

describe('a wall only offers what does something there', () => {
    const wall = more => ({ wallartMode: { enabled: true, ...more } });
    const music = { musicMode: { enabled: true, displayStyle: 'covers-only' } };
    /** Every setting that shows, over all topics */
    const offered = async config => {
        await open(config);
        const keys = [];
        for (const id of ['layout', 'movement', 'light', 'albums', 'together']) {
            view.open([id]);
            if (document.querySelector('.topic-head'))
                for (const one of document.querySelectorAll('.look-panel [data-key]'))
                    if (!one.hidden) keys.push(one.dataset.key.replace('wallartMode.', ''));
        }
        return keys;
    };
    const PACE = ['refreshRate', 'ambientGradient'];

    test('posters', async () => {
        expect(await offered(wall({ layoutVariant: 'heroGrid' }))).toEqual(
            expect.arrayContaining(['layoutVariant', 'density', 'animationType', ...PACE])
        );
    });

    test('film cards have a pace of their own', async () => {
        const keys = await offered(wall({ layoutVariant: 'filmCards' }));
        expect(keys).toContain('layoutSettings.filmCards.groupBy');
        for (const key of ['animationType', 'density', ...PACE]) expect(keys).not.toContain(key);
    });

    test('scrolling with depth has its own arrangement, and can be turned off', async () => {
        const keys = await offered(
            wall({ layoutVariant: 'heroGrid', animationType: 'parallaxDepth' })
        );
        expect(keys).toEqual(
            expect.arrayContaining(['animationType', 'density', 'parallaxDepth.speed'])
        );
        for (const key of ['layoutSettings.heroGrid.heroSide', ...PACE])
            expect(keys).not.toContain(key);
    });

    test('album covers have the arrangement, the pace and the light', async () => {
        const keys = await offered(
            wall({ ...music, layoutVariant: 'heroGrid', animationType: 'parallaxDepth' })
        );
        expect(keys).toEqual(
            expect.arrayContaining([
                'layoutVariant',
                'layoutSettings.heroGrid.heroSide',
                ...PACE,
                'musicMode.density',
            ])
        );
        for (const key of ['animationType', 'density', 'parallaxDepth.speed'])
            expect(keys).not.toContain(key);
    });

    test('album covers know no film cards, and leave that choice for the films', async () => {
        await open(wall({ ...music, layoutVariant: 'filmCards' }), ['layout']);
        const list = line('wallartMode.layoutVariant').querySelector('.select');
        expect(list.textContent).toBe('All equal');
        list.click();
        const choices = [...document.querySelectorAll('.menu.list [role=option]')];
        expect(choices.map(one => one.textContent)).toEqual(['One large poster', 'All equal']);
        expect(status()).toBe('Everything is saved');
    });

    test('artist cards have none of it', async () => {
        const keys = await offered(
            wall({ musicMode: { enabled: true, displayStyle: 'artist-cards' } })
        );
        for (const key of ['layoutVariant', ...PACE]) expect(keys).not.toContain(key);
    });
});

describe('the direction of the screen', () => {
    test.each([
        ['portrait', 'As the screen reports'],
        ['landscape', 'As the screen reports'],
        ['portrait-flipped', 'Turned around'],
        ['landscape-flipped', 'Turned around'],
    ])('%s from before is shown as what it does, and stays stored', async (orientation, said) => {
        await open({ screensaverMode: { orientation } }, ['screen']);
        expect(line('screensaverMode.orientation').querySelector('.select').textContent).toBe(said);
        expect(status()).toBe('Everything is saved');
        // Both shapes can be tried
        const tried = document.querySelector('.preview-tools .seg');
        expect(tried.hidden).toBe(false);
    });
});

describe('the settings themselves', () => {
    const all = () => settings.allLookFields().map(one => one.field);
    const field = key => all().find(one => one.key === key);
    const at = values => key => values[key];

    test('a calm look is slower than a busy one', () => {
        const speed = label =>
            settings.LOOKS.wallart.find(one => one.label === label).set['wallartMode.refreshRate'];
        expect(speed('Museum')).toBeLessThan(speed('Lounge'));
        expect(speed('Lounge')).toBeLessThan(speed('Original'));
        for (const one of settings.LOOKS.wallart)
            expect(speed('Busy')).toBeGreaterThanOrEqual(speed(one.label));
    });

    test('details can be turned off without a poster', () => {
        expect(field('showMetadata').off?.(at({ showPoster: false }))).toBeFalsy();
    });

    test('colour, shadow and entrance follow what the text above the poster is made of', () => {
        const header = 'cinema.header.typography';
        const shown = (name, textEffect) =>
            !!field(`${header}.${name}`).when(
                at({ 'cinema.header.enabled': true, [`${header}.textEffect`]: textEffect })
            );
        expect(shown('entranceAnimation', 'pulse')).toBe(true);
        expect(shown('entranceAnimation', 'marquee')).toBe(false);
        for (const name of ['color', 'shadow']) {
            for (const letters of ['none', 'pulse', 'marquee'])
                expect(shown(name, letters)).toBe(true);
            // A drawn text has colours and a depth of its own
            for (const drawn of ['gold', 'film', 'dust']) expect(shown(name, drawn)).toBe(false);
        }
    });

    test('no setting and no ready-made look offers a choice that went away', () => {
        const { BEFORE } = require('../../utils/choices-before');
        const ids = options =>
            options.flatMap(one => (Array.isArray(one) ? [one[0]] : ids(one.options)));
        for (const [path, old] of Object.entries(BEFORE)) {
            const key = `cinema.${path}`;
            const offered = all().find(one => one.key === key)?.options;
            if (offered)
                expect(ids(offered)).not.toEqual(
                    expect.arrayContaining([
                        expect.stringMatching(`^(${Object.keys(old).join('|')})$`),
                    ])
                );
            for (const { label, set } of settings.LOOKS.cinema)
                expect([label, key, Object.keys(old).includes(set[key])]).toEqual([
                    label,
                    key,
                    false,
                ]);
        }
    });

    test('a time zone is found by its name of today and by the old one', () => {
        const { options, read } = field('clockTimezone');
        // Whichever of the two this browser lists
        const id = options.map(([one]) => one).find(one => /Calcutta|Kolkata/.test(one));
        expect(options.find(([one]) => one === id)[1]).toContain('Kolkata');
        expect(read('Asia/Kolkata')).toBe(id);
        expect(read('Europe/Amsterdam')).toBe('Europe/Amsterdam');
        expect(read('auto')).toBe('auto');
    });

    test('one pixel is one pixel', () => {
        const { show } = field('cinema.nowPlaying.timelineBorder.thickness');
        expect([show(1), show(2)]).toEqual(['1 pixel', '2 pixels']);
    });
});

describe('which players count for Now playing', () => {
    const KEY = 'cinema.nowPlaying.players';
    const PLAYERS = [
        { id: 'plex:film', name: 'TV', source: 'plex', playing: true },
        { id: 'homeassistant:media_player.bed', name: 'TV', source: 'homeassistant' },
    ];
    const chips = key => [...line(key).querySelectorAll('.chip')];
    const chosen = key =>
        chips(key)
            .filter(one => one.getAttribute('aria-pressed') === 'true')
            .map(one => one.textContent);
    const openPlaying = (nowPlaying, players) =>
        open(cinema({ rotationIntervalMinutes: 5, nowPlaying }), ['playing', 'cinema'], {
            players,
        });

    test('two with the same name can be told apart, and the id is what is stored', async () => {
        await openPlaying({ enabled: true }, { players: PLAYERS, libraries: ['Films'] });
        expect(chips(KEY).map(one => one.textContent)).toEqual([
            'TV (Plex), playing now',
            'TV (Home Assistant)',
        ]);
        // One library is no choice
        expect(shows('cinema.nowPlaying.libraries')).toBe(false);
        chips(KEY)[1].click();
        head('Save').click();
        await flush();
        expect(stored.cinema.nowPlaying.players).toEqual([
            { id: 'homeassistant:media_player.bed', name: 'TV' },
        ]);
    });

    test('a chosen player that is off keeps its name', async () => {
        const players = [{ id: 'plex:old', name: 'Projector' }];
        await openPlaying({ enabled: true, players }, { players: PLAYERS });
        expect(chosen(KEY)).toEqual(['Projector']);
        await openPlaying({ enabled: true, players }, { players: [] });
        expect(chosen(KEY)).toEqual(['Projector']);
    });

    test('libraries are there when there is more than one', async () => {
        await openPlaying({ enabled: true }, { players: [], libraries: ['Films', 'Series'] });
        expect(line(KEY).textContent).toContain('No players seen yet');
        expect(shows('cinema.nowPlaying.libraries')).toBe(true);
        chips('cinema.nowPlaying.libraries')[1].click();
        head('Save').click();
        await flush();
        expect(stored.cinema.nowPlaying.libraries).toEqual(['Series']);
    });

    test('how long each film stays; only a question when they take turns', async () => {
        await openPlaying({ enabled: true }, {});
        choose('cinema.nowPlaying.turnSeconds', '30 seconds');
        head('Save').click();
        await flush();
        expect(stored.cinema.nowPlaying.turnSeconds).toBe(30);
        line('cinema.nowPlaying.takeTurns').querySelector('[role=switch]').click();
        await flush();
        expect(shows('cinema.nowPlaying.turnSeconds')).toBe(false);
    });
});
