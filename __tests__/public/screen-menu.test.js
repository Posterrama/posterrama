/**
 * The menu on a screen, with only the arrows, OK and Back of a remote control.
 */
const { JSDOM } = require('jsdom');
const { KEYS } = require('../../lib/own-look');

const NAMES = ['window', 'document', 'sessionStorage', 'location', 'Node'];

let menu, sent, answer;
const flush = () => jest.advanceTimersByTimeAsync(50);
const press = async (...keys) => {
    for (const key of keys) {
        window.dispatchEvent(
            new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
        );
        await flush();
    }
};
const text = node => node?.textContent.trim() ?? null;
const title = () => text(document.querySelector('.tvm-title'));
const rows = () => [...document.querySelectorAll('.tvm-list button')];
const at = () => document.querySelector('.is-on');
const label = node => text(node.querySelector('.tvm-label'));
const value = node => text(node.querySelector('.tvm-value'));
/** From the first list into a group, and into a topic of it */
const into = async (...names) => {
    for (const name of names) {
        await goTo(name);
        await press('Enter');
    }
};
/** Down until a row, as somebody with a remote does */
const goTo = async name => {
    for (let i = 0; i < 40 && label(at()) !== name; i++) await press('ArrowDown');
    expect(label(at())).toBe(name);
};

beforeEach(async () => {
    jest.useFakeTimers();
    jest.resetModules();
    const page = new JSDOM('<!DOCTYPE html><body></body>', {
        url: 'http://localhost/wallart',
        pretendToBeVisual: true,
    }).window;
    for (const name of NAMES) global[name] = name === 'window' ? page : page[name];
    global.requestAnimationFrame = run => setTimeout(run, 16);
    global.cancelAnimationFrame = clearTimeout;
    sent = [];
    answer = { status: 200, body: { name: 'Hall', own: false, has: {}, keys: KEYS } };
    window.Element.prototype.scrollTo = jest.fn();
    window.fetch = global.fetch = jest.fn(async (url, { body }) => {
        const { deviceId, deviceSecret, ...choice } = JSON.parse(body);
        expect([url, deviceId, deviceSecret]).toEqual(['/api/devices/own-look', 'me', 'secret']);
        if (Object.keys(choice).length) sent.push(choice);
        const { status } = answer;
        return { ok: status === 200, status, json: async () => answer.body };
    });
    window.PosterramaDevice = { getState: () => ({ deviceId: 'me', deviceSecret: 'secret' }) };
    window.PosterramaCore = {
        navigateToMode: jest.fn(),
        fetchConfig: jest.fn(async () => ({ mode: 'cinema' })),
        getActiveMode: config => config.mode || 'wallart',
    };
    window.applySettings = jest.fn();
    window.posterramaApp = { postMessage: jest.fn() };
    window.appConfig = {
        wallartMode: { enabled: true, layoutVariant: 'heroGrid', density: 'medium' },
    };
    menu = require('../../public/screen-menu.js');
    // The style sheet never loads here
    const real = document.head.append.bind(document.head);
    jest.spyOn(document.head, 'append').mockImplementation(node => {
        real(node);
        setTimeout(() => node.onload?.());
    });
    const shown = menu.show();
    await flush();
    await shown;
    await flush();
});
afterEach(async () => {
    menu.hide();
    await flush(); // What was chosen last is still being stored
    jest.restoreAllMocks();
    jest.useRealTimers();
    window.close();
    for (const name of [...NAMES, 'fetch', 'requestAnimationFrame', 'cancelAnimationFrame'])
        delete global[name];
});

test('starts at the mode that is on, and tells the app that it is there', () => {
    expect(title()).toBe('This screen');
    expect(label(at())).toBe('Wallart');
    expect(window.posterramaApp.postMessage).toHaveBeenCalledWith('menu:open');
});

test('a choice shows at once, and is stored once for a row of steps', async () => {
    await into('Look', 'Design');
    expect(title()).toBe('Design');
    await goTo('Number of posters');
    expect(value(at())).toBe('Normal');
    await press('ArrowRight', 'ArrowRight');
    expect(value(at())).toBe('Packed');
    expect(window.applySettings.mock.calls).toEqual([
        [{ wallartMode: { density: 'high' } }],
        [{ wallartMode: { density: 'ludicrous' } }],
    ]);
    expect(sent).toEqual([]);
    await jest.advanceTimersByTimeAsync(600);
    expect(sent).toEqual([{ set: { 'wallartMode.density': 'ludicrous' } }]);
});

test('a setting that does nothing now is not there', async () => {
    await into('Look', 'Design');
    expect(rows().map(label)).toContain('Position of the large poster');
    await goTo('Design');
    await press('ArrowRight');
    expect(value(at())).toBe('All equal');
    expect(rows().map(label)).not.toContain('Position of the large poster');
});

test('on and off times: every day the same, and dark only after the menu', async () => {
    await into('This screen');
    await goTo('On and off times');
    expect(value(at())).toBe('Always on');
    await press('Enter', 'ArrowRight');
    await goTo('Off at');
    expect(value(at())).toBe('23:00');
    await press('ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight');
    expect(value(at())).toBe('00:00');
    await press('ArrowLeft');
    expect(value(at())).toBe('23:45');
    await press('Escape');
    expect(value(at())).toBe('08:00 to 23:45');
    await jest.advanceTimersByTimeAsync(600);
    expect(Object.assign({}, ...sent.map(one => one.set))).toEqual({
        'displaySchedule.enabled': true,
        'displaySchedule.off': '23:45',
        'displaySchedule.days': {},
    });
    for (const [patch] of window.applySettings.mock.calls) expect(patch).toEqual({});
});

test('several to choose from: each has a switch, one stays, and a new one shows itself', async () => {
    const effects = 'cinema.poster.cinematicTransitions.enabledTransitions';
    menu.hide();
    await flush();
    window.appConfig = {
        cinemaMode: true,
        cinema: {
            poster: {
                cinematicTransitions: { selectionMode: 'random', enabledTransitions: ['dissolve'] },
            },
        },
    };
    const shown = menu.show();
    await flush();
    await shown;
    await flush();
    window.postMessage = jest.fn();
    await into('Next film');
    expect(title()).toBe('Next film');
    await goTo('Changes to choose from');
    expect(value(at())).toMatch(/^1 of /);
    await press('Enter');
    expect(title()).toBe('Changes to choose from');
    await press('Enter'); // The only one
    expect(sent).toEqual([]);
    await press('ArrowDown', 'Enter');
    expect(window.postMessage).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(600);
    expect(sent).toHaveLength(1);
    expect(sent[0].set[effects]).toHaveLength(2);
    await press('Escape');
    expect(title()).toBe('Next film');
    expect(label(at())).toBe('Changes to choose from');
    // It is alone in its group, so there is nothing in between
    await press('Escape');
    expect([title(), label(at())]).toEqual(['This screen', 'Next film']);
});

test('a look of your own is between the ready-made ones', async () => {
    menu.hide();
    await jest.advanceTimersByTimeAsync(500); // The one before is gone
    const mine = {
        id: 'custom_1',
        name: 'Mine',
        poster: { style: 'framed' },
        header: { secret: 1 },
    };
    window.appConfig = { cinemaMode: true, cinema: { presets: { customStyles: [mine] } } };
    const shown = menu.show();
    await flush();
    await shown;
    await flush();
    await into('Ready-made looks');
    await goTo('Mine');
    await press('Enter');
    expect(at().classList.contains('is-chosen')).toBe(true);
    await jest.advanceTimersByTimeAsync(600);
    // Only what a screen may choose
    expect(sent).toEqual([{ set: { 'cinema.poster.style': 'framed' } }]);
});

test('Back goes one level up, to where somebody was, and then closes', async () => {
    await into('Look');
    await goTo('Coloured light');
    await press('ArrowRight'); // The way the arrow points
    expect(title()).toBe('Coloured light');
    expect(text(document.querySelector('.tvm-sub'))).toBe('Look');
    await press('Escape');
    expect([title(), label(at())]).toEqual(['Look', 'Coloured light']);
    await press('ArrowLeft');
    expect([title(), label(at())]).toEqual(['This screen', 'Look']);
    await press('Escape');
    expect(menu.isOpen()).toBe(false);
    expect(window.posterramaApp.postMessage).toHaveBeenLastCalledWith('menu:closed');
});

test('what hangs on the wall: only what the server has, and stored as it always was', async () => {
    // Without games and music there is nothing to choose
    expect(rows().map(label)).not.toContain('On the wall');
    menu.hide();
    await jest.advanceTimersByTimeAsync(500);
    answer.body = { ...answer.body, has: { music: true } };
    menu.show();
    await flush();
    await flush();
    await goTo('On the wall');
    expect(value(at())).toBe('Films and series');
    await press('Enter', 'ArrowRight');
    expect(value(at())).toBe('Music');
    await jest.advanceTimersByTimeAsync(600);
    expect(sent).toEqual([
        { set: { 'wallartMode.musicMode.enabled': true, 'wallartMode.gamesOnly': false } },
    ]);
    // Now there are albums to choose as well
    await press('Escape');
    expect(title()).toBe('On the wall');
    expect(rows().map(label)).toEqual(['Films, games or music', 'Albums']);
});

test('the first list says what is on', async () => {
    menu.hide();
    await jest.advanceTimersByTimeAsync(500);
    window.appConfig = {
        cinemaMode: true,
        cinema: {
            header: { enabled: true, text: 'Coming Soon' },
            promotional: { trailer: { enabled: true }, qrCode: { enabled: true } },
        },
    };
    menu.show();
    await flush();
    await flush();
    const said = Object.fromEntries(rows().map(row => [label(row), value(row)]));
    expect(said).toMatchObject({
        Look: 'My own',
        Texts: 'Coming Soon',
        Extras: 'Trailer, QR code',
        'Next film': '5 minutes',
        'Now playing': 'Off',
        'This screen': 'Always on',
    });
    // Few enough to see at once
    expect(rows().length).toBeLessThan(14);
});

test('what was just chosen is stored when the menu closes right away', async () => {
    await into('Look', 'Design');
    await goTo('Number of posters');
    await press('ArrowLeft', 'm');
    await flush();
    expect(menu.isOpen()).toBe(false);
    expect(sent).toEqual([{ set: { 'wallartMode.density': 'low' } }]);
});

test('another mode: stored first, and the menu is there again after it', async () => {
    await press('ArrowRight', 'Enter');
    expect(sent).toEqual([{ mode: 'cinema' }]);
    expect(window.PosterramaCore.navigateToMode).toHaveBeenCalledWith('cinema');
    expect(menu.placeToReturn()).toMatchObject({ topic: '', at: 2 });
    expect(menu.placeToReturn()).toBeNull();
});

test('the page starts again below an open menu: the app hears that it is gone, and it comes back', async () => {
    await into('Look', 'Design');
    window.dispatchEvent(new window.Event('pagehide'));
    expect(window.posterramaApp.postMessage).toHaveBeenLastCalledWith('menu:closed');
    expect(menu.placeToReturn()).toMatchObject({ group: 'look', topic: 'layout' });
});

test('a closed menu does not come back on the next page', async () => {
    await press('Escape');
    window.dispatchEvent(new window.Event('pagehide'));
    expect(menu.placeToReturn()).toBeNull();
});

test('another mode that the server did not store does not come', async () => {
    answer = { status: 500, body: {} };
    await press('ArrowRight', 'Enter');
    expect(window.PosterramaCore.navigateToMode).not.toHaveBeenCalled();
    expect(text(document.querySelector('.tvm-help'))).toMatch(/did not keep/);
});

test('the page underneath hears nothing of the keys', async () => {
    const page = jest.fn();
    document.addEventListener('keydown', page);
    await press('ArrowRight', 'ArrowDown', ' ', 'MediaPlayPause');
    expect(page).not.toHaveBeenCalled();
});

/** As core.js does when the server says that something changed */
const changeElsewhere = async change => {
    Object.assign(window.appConfig, change);
    window.dispatchEvent(new window.CustomEvent('settingsUpdated', { detail: {} }));
    await flush();
};

test('a change somewhere else shows in the open menu, and somebody stays where they were', async () => {
    await into('Look', 'Design');
    await goTo('Number of posters');
    const { wallartMode } = window.appConfig;
    await changeElsewhere({ wallartMode: { ...wallartMode, density: 'low' } });
    expect(label(at())).toBe('Number of posters');
    expect(value(at())).not.toBe('Normal');
    // A setting that does nothing now goes, and comes back
    expect(rows().map(label)).toContain('Position of the large poster');
    await changeElsewhere({ wallartMode: { ...wallartMode, layoutVariant: 'classic' } });
    expect(rows().map(label)).not.toContain('Position of the large poster');
    expect(label(at())).toBe('Number of posters');
    expect(sent).toEqual([]);
});

test('what was just chosen here stays when something else changes', async () => {
    await into('Look', 'Design');
    await goTo('Number of posters');
    await press('ArrowRight', 'ArrowRight');
    await changeElsewhere({ clockWidget: true });
    expect(value(at())).toBe('Packed');
});

test('a server with other settings than before: the menu has those, and closes when it is turned off', async () => {
    await into('Look', 'Design');
    answer.body.keys = KEYS.filter(key => key !== 'wallartMode.density');
    await changeElsewhere({ clockWidget: true });
    expect(rows().map(label)).not.toContain('Number of posters');
    await changeElsewhere({ screenMenu: { enabled: false } });
    expect(menu.isOpen()).toBe(false);
});

test('after an update of the server the page starts again first', async () => {
    menu.hide();
    await jest.advanceTimersByTimeAsync(500);
    answer.body.version = '9.9.9';
    window.PosterramaCore.followVersionNow = jest.fn(() => true);
    menu.show();
    await flush();
    expect(window.PosterramaCore.followVersionNow).toHaveBeenCalledWith('9.9.9');
});

test('goes away by itself', async () => {
    await jest.advanceTimersByTimeAsync(60 * 1000);
    await press('ArrowDown');
    await jest.advanceTimersByTimeAsync(60 * 1000);
    expect(menu.isOpen()).toBe(true);
    await jest.advanceTimersByTimeAsync(31 * 1000);
    expect(menu.isOpen()).toBe(false);
    expect(document.querySelector('.tvm-menu')).toBeNull();
});

test.each([
    [401, /not in the list of screens/],
    [403, /The owner/],
])('answer %i: says why there is nothing to choose', async (status, why) => {
    menu.hide();
    await jest.advanceTimersByTimeAsync(500);
    answer = { status, body: {} };
    menu.show();
    await flush();
    await flush();
    expect(text(document.querySelector('.tvm-note'))).toMatch(why);
    expect(document.querySelector('.tvm-mode')).toBeNull();
});

describe('turning the picture', () => {
    let turn;
    const openAgain = async place => {
        menu.hide();
        await jest.advanceTimersByTimeAsync(500);
        menu.show(place);
        await flush();
        await flush();
    };
    beforeEach(() => {
        const at = { now: 0, trial: null };
        turn = window.PosterramaTurn = {
            get now() {
                return at.now;
            },
            chosen: () => at.trial,
            tryOut: jest.fn(() => true),
            ask: jest.fn(time => (at.trial.until = Date.now() + time)),
            confirm: jest.fn(() => (at.trial = null)),
            undo: jest.fn(() => (at.trial = null)),
            try: to => Object.assign(at, { now: to, trial: { turn: to, until: 1 } }),
        };
        window.PosterramaCore.handOverTurn = jest.fn();
    });

    test('is right below the modes, and has four drawings, two by two', async () => {
        await openAgain();
        await press('ArrowDown');
        expect([label(at()), value(at())]).toEqual(['Turn the picture', 'Not turned']);
        await press('Enter');
        expect(rows().map(label)).toEqual([
            'Not turned',
            'Quarter turn right',
            'Upside down',
            'Quarter turn left',
        ]);
        expect(document.querySelectorAll('.tvm-turn svg')).toHaveLength(4);
        expect(label(at())).toBe('Not turned');
        await press('ArrowUp', 'ArrowLeft');
        expect(label(at())).toBe('Not turned');
        await press('ArrowRight', 'ArrowRight');
        expect(label(at())).toBe('Quarter turn right');
        await press('ArrowDown', 'ArrowDown');
        expect(label(at())).toBe('Quarter turn left');
        await press('Enter');
        expect(turn.tryOut).toHaveBeenCalledWith(270);
        // Only after a yes
        expect(sent).toEqual([]);
    });

    test('there is one place for it in the menu', async () => {
        await openAgain();
        await into('This screen', 'Orientation');
        expect(rows().map(label)).toEqual(['Screen orientation']);
    });

    test.each([401, 500])('is there too when the server says %i', async status => {
        answer = { status, body: {} };
        await openAgain();
        await into('Turn the picture');
        expect(title()).toBe('Turn the picture');
        await press('Escape');
        expect(title()).toBe('This screen');
    });

    test('asks whether it is right, and a yes keeps it', async () => {
        turn.try(90);
        await openAgain({ topic: 'turn', at: 1 });
        expect(title()).toBe('Is this right?');
        expect(turn.ask).toHaveBeenCalledWith(15000);
        const left = () =>
            Number(/(\d+) second/.exec(text(document.querySelector('.tvm-note')))[1]);
        const before = left();
        await jest.advanceTimersByTimeAsync(5000);
        expect(before - left()).toBe(5);
        expect(label(at())).toBe('Yes, keep it like this');
        await press('Enter');
        expect(turn.confirm).toHaveBeenCalled();
        expect(window.PosterramaCore.handOverTurn).toHaveBeenCalled();
        expect(turn.undo).not.toHaveBeenCalled();
        expect(menu.isOpen()).toBe(false);
    });

    test.each([
        ['No', ['ArrowDown', 'Enter']],
        ['Back', ['Escape']],
        ['the menu button', ['m']],
    ])('%s turns it back', async (_, keys) => {
        turn.try(90);
        await openAgain({ topic: 'turn', at: 1 });
        await press(...keys);
        expect(turn.undo).toHaveBeenCalledTimes(1);
        expect(turn.confirm).not.toHaveBeenCalled();
    });
});

test('forgetting everything asks once more', async () => {
    menu.hide();
    await jest.advanceTimersByTimeAsync(500);
    answer.body = { ...answer.body, own: true };
    menu.show();
    await flush();
    await flush();
    await goTo('Look like the other screens');
    await press('Enter');
    expect(sent).toEqual([]);
    await press('ArrowUp', 'ArrowDown');
    expect(label(at())).toBe('Look like the other screens');
    await press('Enter');
    expect(sent).toEqual([]);
    await press('Enter');
    await jest.advanceTimersByTimeAsync(600);
    expect(sent).toEqual([{ reset: true }]);
    // To the posters at once, not to the start page
    expect(window.PosterramaCore.navigateToMode.mock.calls).toEqual([['cinema']]);
});
