/**
 * Screens that went offline by themselves: how they look, and how they are chosen.
 */
const { openAdmin, closeAdmin, serve, flush } = require('../../test-support/admin-page');

const root = () => document.getElementById('main');
let view;
const open = async (devices, media = []) => {
    const load = openAdmin();
    serve({
        '/api/devices': { body: devices },
        '/api/profiles': { body: [] },
        '/get-media': { body: media },
        '/api/': { body: {} },
        '/get-config': { body: {} },
    });
    view = await load('screens').show(root(), { go() {}, title() {}, badge() {} }, []);
    await flush();
};
const menu = async label => {
    root().querySelector('.head [aria-label="More"]').click();
    await flush();
    [...document.querySelectorAll('.menu button')].find(one => one.textContent === label).click();
    await flush();
};
const screen = (id, more) => ({
    id,
    name: id,
    status: 'online',
    lastSeenAt: new Date().toISOString(),
    ...more,
});
beforeEach(() => jest.resetModules());
afterEach(() => {
    view?.leave();
    closeAdmin();
});

test('an offline screen says since when, is counted apart and can be chosen', async () => {
    const lastSeenAt = new Date(Date.now() - 25 * 60000).toISOString();
    await open([screen('Hall'), screen('Attic', { status: 'offline', lastSeenAt })]);
    expect(root().querySelector('h1').textContent).toBe('One screen on, one offline');
    expect(root().querySelector('.screen.away').textContent).toContain(
        'Offline, last seen 25 minutes ago'
    );
    await menu('All that are offline');
    expect(root().querySelector('.control h2').textContent).toBe('Attic');
    expect(root().querySelector('.control p').textContent).toContain('Last seen 25 minutes ago');
});

test('a person and a film that are gone are said to be gone', async () => {
    await open([]);
    serve({
        '/api/admin/config': { body: { config: {}, env: {} } },
        '/api/plex/users': { body: { users: [{ username: 'ada' }] } },
        '/api/admin/media/details': { body: { details: null } },
    });
    const { own } = require('../../public/admin-ui/screen-tools.js');
    own([
        screen('Hall', {
            plexUsername: 'bo',
            settingsOverride: { cinema: { pinnedMediaKey: 'plex-Den-7' } },
        }),
    ]);
    await flush();
    const text = document.querySelector('dialog').textContent;
    expect(text).toContain('bo (not found any more)');
    expect(text).toContain('A title that is not found now');
});

test('without offline screens it says so and leaves what was chosen', async () => {
    await open([screen('Hall'), screen('Attic')]);
    const before = root().querySelector('.control h2').textContent;
    await menu('All that are offline');
    expect(root().querySelector('.control').hidden).toBe(false);
    expect(root().querySelector('.control h2').textContent).toBe(before);
    expect(document.querySelector('.toasts').textContent).toContain('No screen is offline');
});

describe('a new installation', () => {
    const wall = () => root().querySelector('.wall').textContent;
    const film = { title: 'Orbit Nine', posterUrl: '/image?path=1' };

    test('starts with the posters, as a screen has nothing to show yet', async () => {
        await open([]);
        expect(wall()).toContain('First, your posters');
        expect(root().textContent).not.toContain('Everything is fine');
    });

    test('then comes the first screen, also while the library is being read', async () => {
        await open([], [film]);
        expect(wall()).toContain('Hang up your first screen');
        view.leave();
        closeAdmin();
        jest.resetModules();
        await open([], { status: 'building' });
        expect(wall()).toContain('Hang up your first screen');
        expect(root().textContent).toContain('Reading your library');
        expect(root().textContent).not.toContain('still empty');
    });

    test('screens without posters are not fine', async () => {
        await open([screen('Hall')]);
        expect(root().textContent).toContain('There are no posters to show yet');
        expect(root().textContent).not.toContain('Everything is fine');
    });
});

describe('screens by place', () => {
    const house = [
        screen('Hall', { location: 'Downstairs' }),
        screen('Kitchen', { location: 'downstairs ' }),
        screen('Bedroom', { location: 'Attic', status: 'offline' }),
        screen('Tablet'),
    ];
    const places = () =>
        [...root().querySelectorAll('.place')].map(one => [
            one.querySelector('h2').textContent,
            ...[...one.querySelectorAll('.screen b')].map(name => name.textContent),
        ]);
    afterEach(() => localStorage.clear());

    test('a few screens hang beside each other, until somebody asks for it', async () => {
        await open(house);
        expect(places()).toEqual([]);
        await menu('Group by place');
        expect(places()).toEqual([
            ['Attic', 'Bedroom'],
            ['Downstairs', 'Hall', 'Kitchen'],
            ['Without a place', 'Tablet'],
        ]);
        expect(root().querySelector('.place header').textContent).toContain('one offline');
        await menu('Not by place');
        expect(places()).toEqual([]);
        expect(root().querySelectorAll('.wall > .screen')).toHaveLength(4);
    });

    test('many screens hang by place by themselves, and a choice is remembered', async () => {
        const many = Array.from({ length: 9 }, (_, i) =>
            screen(`Screen ${i + 1}`, { location: i % 2 ? 'Bar' : 'Hall' })
        );
        await open(many);
        expect(places().map(([name, ...screens]) => [name, screens.length])).toEqual([
            ['Bar', 4],
            ['Hall', 5],
        ]);
        await menu('Not by place');
        expect(places()).toEqual([]);
        expect(localStorage.getItem('posterrama-screens-by-place')).toBe('no');
    });

    test('all screens of a place are chosen at once', async () => {
        await open(house);
        await menu('Group by place');
        root().querySelector('[aria-label="Choose all screens: Downstairs"]').click();
        await flush();
        expect(root().querySelector('.control h2').textContent).toBe('2 screens');
        expect(root().querySelector('.control p').textContent).toContain('Hall, Kitchen');
        // Nothing to choose at once with a single screen
        expect(root().querySelector('[aria-label="Choose all screens: Attic"]').hidden).toBe(true);
    });

    test('a search leaves out the places without a result', async () => {
        await open(house);
        await menu('Group by place');
        const search = root().querySelector('[aria-label="Search a screen"]');
        search.value = 'hall';
        search.dispatchEvent(new Event('input'));
        await flush();
        expect(places()).toEqual([['Downstairs', 'Hall']]);
    });

    test('is not offered when all screens are in one place', async () => {
        await open([screen('Hall', { location: 'Home' }), screen('Bar')]);
        root().querySelector('.head [aria-label="More"]').click();
        await flush();
        expect(document.querySelector('.menu').textContent).not.toContain('by place');
    });
});

describe('a screen whose last picture is gone', () => {
    const image = path => `/image?server=Den&path=${path}`;
    const frame = () => root().querySelector('.screen .pic');
    const fail = async selector => {
        frame().querySelector(selector).dispatchEvent(new Event('error'));
        await flush();
    };
    const away = { status: 'offline', lastSeenAt: '2026-01-02T10:00:00.000Z' };
    const shows = (mode, more) => ({ clientInfo: { mode }, currentState: { mode, ...more } });

    test('is a dark screen that says it is offline, not a broken picture', async () => {
        await open([
            screen('Bedroom', { ...away, ...shows('cinema', { posterUrl: image('/a') }) }),
        ]);
        // The server says so, instead of sending another picture
        expect(frame().querySelector('img').getAttribute('src')).toContain('&fallback=none');
        await fail('img');
        expect(frame().querySelector('img')).toBeNull();
        expect(frame().classList).toContain('off');
        expect(frame().textContent).toBe('Offline');
    });

    test('shows the poster when only the background is gone', async () => {
        const urls = { posterUrl: image('/a'), backgroundUrl: image('/b') };
        await open([screen('Bedroom', { ...away, ...shows('screensaver', urls) })]);
        await fail('.back');
        expect(frame().querySelector('.back').getAttribute('src')).toContain('path=/a');
        await fail('.front');
        expect(frame().querySelectorAll('img')).toHaveLength(1);
        await fail('.back');
        expect(frame().textContent).toBe('Offline');
    });

    test('a screen that is on only shows a sign', async () => {
        await open([screen('Hall', shows('cinema', { posterUrl: '/local-posterpack?entry=x' }))]);
        await fail('img');
        expect(frame().querySelector('img')).toBeNull();
        expect(frame().querySelector('.icon')).not.toBeNull();
        expect(frame().textContent).toBe('');
    });
});

test('the picture of one screen can be turned, and follow Look again', async () => {
    await open([]);
    const asked = serve({
        '/api/admin/config': { body: { config: {}, env: {} } },
        '/api/plex/users': { body: { users: [] } },
        '/api/devices': { body: {} },
    });
    const { own, ownSettings } = require('../../public/admin-ui/screen-tools.js');
    const choose = async (one, text) => {
        own([one]);
        await flush();
        const dialog = document.querySelector('dialog');
        const list = [...dialog.querySelectorAll('.select')][1];
        list.click();
        await flush();
        [...document.querySelectorAll('[role=option]')]
            .find(option => option.textContent === text)
            .click();
        dialog.querySelector('button.go').click();
        await flush();
        document.querySelectorAll('dialog').forEach(node => node.remove());
        return asked.filter(([method]) => method === 'PATCH').at(-1)[2].settingsOverride;
    };
    expect(await choose(screen('Hall'), 'Quarter turn left')).toEqual({ displayRotation: 270 });

    const turned = screen('Hall', { settingsOverride: { displayRotation: 270 } });
    expect(ownSettings(turned)).toEqual(['turned its own way']);
    expect(await choose(turned, 'Not turned')).toEqual({ displayRotation: 0 });
    expect(await choose(turned, 'As under Look')).toEqual({});
});

describe('settings for one screen or several', () => {
    const tools = () => require('../../public/admin-ui/screen-tools.js');
    const viewer = (id, username, more) =>
        screen(id, {
            plexUsername: username,
            settingsOverride: {
                cinema: { nowPlaying: { priority: 'user', filterUser: username, ...more } },
            },
        });
    let asked;
    const openOwn = async (screens, users = [{ username: 'ada' }, { username: 'bo' }]) => {
        await open([]);
        const mediaServers = ['plex', 'jellyfin'].map(type => ({ type, enabled: true }));
        asked = serve({
            '/api/admin/config': { body: { config: { mediaServers }, env: {} } },
            '/api/plex/users': { body: { users } },
            '/api/players': { body: { players: [{ id: 'plex:hall', name: 'Hall TV' }] } },
            '/api/devices': { body: {} },
        });
        tools().own(screens);
        await flush();
    };
    const dialog = () => document.querySelector('dialog');
    const lists = () => [...dialog().querySelectorAll('.select')];
    const choose = async (index, text) => {
        lists()[index].click();
        await flush();
        [...document.querySelectorAll('[role=option]')]
            .find(option => option.textContent === text)
            .click();
        await flush();
    };
    const save = async () => {
        dialog().querySelector('button.go').click();
        await flush();
        return asked.filter(([method]) => method === 'PATCH').map(([, , body]) => body);
    };

    test('what nobody changes stays as it is on each of them', async () => {
        await openOwn([viewer('Hall', 'ada'), viewer('Attic', 'bo', { sourcePreference: 'plex' })]);
        expect(dialog().textContent.match(/Different now/g)).toHaveLength(2);
        await choose(1, 'Quarter turn left');
        const [hall, attic] = await save();
        expect(hall).not.toHaveProperty('plexUsername');
        expect(hall.settingsOverride).toEqual({
            displayRotation: 270,
            cinema: { nowPlaying: { priority: 'user', filterUser: 'ada' } },
        });
        expect(attic.settingsOverride.cinema.nowPlaying).toEqual({
            priority: 'user',
            filterUser: 'bo',
            sourcePreference: 'plex',
        });
    });

    test('a person who is chosen goes to all, and shows that the choice above changed', async () => {
        await openOwn([viewer('Hall', 'ada'), screen('Attic')]);
        const before = lists()[2].textContent;
        await choose(3, 'bo');
        expect(lists()[2].textContent).not.toBe(before);
        const sent = await save();
        expect(sent.map(one => one.plexUsername)).toEqual(['bo', 'bo']);
        expect(sent.map(one => one.settingsOverride.cinema.nowPlaying)).toEqual([
            { priority: 'user', filterUser: 'bo' },
            { priority: 'user', filterUser: 'bo' },
        ]);
    });

    test('a name that was typed and taken away again changes nobody', async () => {
        await openOwn([viewer('Hall', 'ada'), viewer('Attic', 'bo')], []);
        const input = dialog().querySelector('input[placeholder="Different now"]');
        for (const value of ['cy', '']) {
            input.value = value;
            input.dispatchEvent(new window.Event('input'));
        }
        const sent = await save();
        expect(sent.map(one => one.settingsOverride.cinema.nowPlaying.filterUser)).toEqual([
            'ada',
            'bo',
        ]);
        expect(sent[0]).not.toHaveProperty('plexUsername');
    });

    test('following one person needs a person on every screen', async () => {
        await openOwn([viewer('Hall', 'ada')]);
        await choose(3, 'Everyone');
        expect(await save()).toEqual([]);
        expect(dialog().textContent).toContain('person');
    });

    test('one screen follows the player in its own room, or all of them', async () => {
        const hall = players =>
            screen(
                'Hall',
                players && { settingsOverride: { cinema: { nowPlaying: { players } } } }
            );
        const room = { id: 'plex:hall', name: 'Hall TV' };
        const send = async (one, text) => {
            await openOwn([one]);
            const list = lists().find(node => node.parentElement.textContent.startsWith('Players'));
            await choose(lists().indexOf(list), text);
            return save();
        };
        // Nothing chosen says so instead of showing nothing
        expect(await send(hall(), 'Only these')).toEqual([]);
        expect(dialog().textContent).toContain('Choose a player first');
        dialog()?.remove();
        const [kept] = await send(hall([room]), 'Only these');
        expect(kept.settingsOverride.cinema.nowPlaying.players).toEqual([room]);
        dialog()?.remove();
        const [all] = await send(hall([room]), 'All players');
        expect(all.settingsOverride.cinema.nowPlaying.players).toEqual([]);
        dialog()?.remove();
        const [again] = await send(hall([room]), 'As under Look');
        expect(again.settingsOverride).toEqual({});
        expect(tools().ownSettings(hall([room]))).toEqual(['its own players']);
    });

    test('screens with other players stay different until somebody chooses', async () => {
        const one = (id, players, takeTurns) =>
            screen(id, {
                settingsOverride: { cinema: { nowPlaying: { players, takeTurns } } },
            });
        await openOwn([
            one('Hall', [{ id: 'plex:a', name: 'A' }], true),
            one('Attic', [{ id: 'plex:b', name: 'B' }], false),
        ]);
        expect((await save()).map(({ settingsOverride: own }) => own.cinema.nowPlaying)).toEqual([
            { players: [{ id: 'plex:a', name: 'A' }], takeTurns: true },
            { players: [{ id: 'plex:b', name: 'B' }], takeTurns: false },
        ]);
    });

    test('resetting also removes the person', async () => {
        await open([]);
        asked = serve({ '/api/devices': { body: {} } });
        tools().clearOwn([viewer('Hall', 'ada')]);
        await flush();
        const [sent] = await save();
        expect(sent).toEqual({ settingsOverride: {}, plexUsername: null });
    });

    test('a screen with only a person of its own can be reset', async () => {
        await open([screen('Hall', { plexUsername: 'ada' })]);
        root().querySelector('.control [aria-label="More"]').click();
        await flush();
        expect(document.querySelector('.menu').textContent).toContain('Same as the other screens');
    });
});

describe('doubles', () => {
    const looks = {
        name: 'TV',
        hardwareId: 'hw',
        clientInfo: { userAgent: 'TV', screen: { w: 1920, h: 1080 } },
    };
    const tv = (id, more) => ({ id, ...looks, lastAddress: '10.0.0.5', ...more });
    const isDouble = (one, other) =>
        require('../../public/admin-ui/screen-tools.js').twins(one, [one, other]).length === 1;

    test('two TVs of one model are not doubles', async () => {
        await open([]);
        expect(isDouble(tv('a'), tv('b', { lastAddress: '10.0.0.6' }))).toBe(false);
        expect(isDouble(tv('a', { wsConnected: true }), tv('b', { wsConnected: true }))).toBe(
            false
        );
    });

    test('one that lost its identity is, and so is the same browser anywhere', async () => {
        await open([]);
        expect(isDouble(tv('a', { wsConnected: true }), tv('b'))).toBe(true);
        expect(isDouble(tv('a'), tv('b', { lastAddress: undefined }))).toBe(true);
        const [one, other] = [tv('a', { installId: 'i' }), tv('b', { installId: 'i' })];
        expect(isDouble(one, { ...other, lastAddress: '10.0.0.9' })).toBe(true);
    });

    test('merging proposes no screen that is on, and tells which one is left', async () => {
        await open([]);
        const asked = serve({ '/api/devices': { body: { ok: true, deviceId: 'b' } } });
        const { merge } = require('../../public/admin-ui/screen-tools.js');
        const all = [
            tv('a', { wsConnected: true, installId: 'i' }),
            tv('b', { wsConnected: true, installId: 'i' }),
            tv('c'),
        ];
        const done = merge(all[0], all);
        await flush();
        const boxes = [...document.querySelectorAll('dialog input')];
        expect(boxes.map(box => [box.checked, box.disabled])).toEqual([
            [false, true],
            [true, false],
        ]);
        document.querySelector('dialog button.go').click();
        expect(await done).toBe('b');
        expect(asked.find(([method]) => method === 'POST')[2]).toEqual({ sourceIds: ['c'] });
    });
});

test('a screen that never connected does not say that it was seen', async () => {
    await open([screen('New', { status: 'offline', lastSeenAt: null })]);
    expect(root().querySelector('.control p').textContent).toContain('Not connected yet');
    expect(root().querySelector('.control p').textContent).not.toContain('Last seen');
});

test.each([20, 21])('a wall of posters with %i titles does not show one all over', async count => {
    const media = Array.from({ length: count }, (_, i) => ({
        title: `Film ${i}`,
        posterUrl: `/image?path=${i}`,
    }));
    await open([screen('Hall', { clientInfo: { mode: 'wallart' } })], media);
    const posters = [...root().querySelectorAll('.screen .pic img')].map(one => one.src);
    expect(posters.length).toBeGreaterThan(10);
    expect(new Set(posters).size).toBe(Math.min(count, posters.length));
});

describe('while the server is away', () => {
    const answers = isUp => {
        serve({ '/api/devices': { body: [screen('Hall')] }, '/api/': { body: {} } });
        if (!isUp) global.fetch = async () => Promise.reject(new TypeError('no server'));
    };
    const line = () => root().querySelector('.no-answer');

    test('the page says so after a second try, and stops saying it', async () => {
        await open([screen('Hall')]);
        answers(false);
        await view.open([]).catch(() => {});
        await view.open(['Hall']).catch(() => {});
        await view.open(['Hall']).catch(() => {});
        expect(line().hidden).toBe(false);
        expect(line().textContent).toContain('Posterrama does not answer');
        answers(true);
        await view.open(['Hall']);
        expect(line().hidden).toBe(true);
    });

    test('a command does not blame the screen', async () => {
        await open([]);
        answers(false);
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const { command } = require('../../public/admin-ui/screen-tools.js');
        await expect(command([screen('Hall')], 'playback.next')).rejects.toThrow(
            'Posterrama does not answer'
        );
        console.error.mockRestore();
    });
});

test('a screen that was just added is chosen, and scrolled to its buttons', async () => {
    await open([screen('Hall')]);
    serve({
        '/api/devices': { body: [screen('Hall'), screen('Fresh')] },
        '/api/profiles': { body: [] },
        '/api/': { body: {} },
    });
    await view.open(['Fresh']);
    expect(root().querySelector('.control h2').textContent).toBe('Fresh');
    const scrolled = [];
    window.HTMLElement.prototype.scrollIntoView = function () {
        scrolled.push(this.className);
    };
    root().querySelector('.screen').click();
    expect(scrolled).toEqual([expect.stringContaining('control')]);
});

test('screens with a profile can show the same or different posters', async () => {
    const load = openAdmin();
    const profile = { id: 'p1', name: 'Hall', settings: { showPoster: true } };
    let patched;
    serve({
        '/api/devices': { body: ['One', 'Two'].map(id => screen(id, { profileId: 'p1' })) },
        '/api/profiles/p1': sent => (patched = sent),
        '/api/profiles': { body: [profile, { id: 'p2', name: 'Attic', settings: {} }] },
        '/api/admin/config': { body: { config: { syncEnabled: 'different' }, env: {} } },
        '/api/': { body: {} },
        '/get-config': { body: {} },
    });
    view = await load('screens').show(root(), { go() {}, title() {}, badge() {} }, ['profiles']);
    await flush();
    const press = async (name, where) => {
        [...where.querySelectorAll('button')].find(one => one.textContent === name).click();
        await flush();
    };
    const rows = [...root().querySelectorAll('.rows > .row')];
    // Not for a profile without screens
    expect(rows.map(one => one.textContent.includes('Same or different posters'))).toEqual([
        true,
        false,
    ]);
    await press('Same or different posters', rows[0]);
    const dialog = document.querySelector('dialog[open]');
    expect(dialog.textContent).toContain('Now: always different');
    await press('The same together', dialog);
    dialog.querySelector('form').dispatchEvent(new window.Event('submit', { cancelable: true }));
    await flush();
    expect(patched).toEqual({ settings: { showPoster: true, syncEnabled: true } });
});

describe('a mode chosen with the buttons', () => {
    /** A server that keeps what it is sent, with screens that report `mode` whatever is asked */
    const start = async ({ patched = async () => {}, queued = false } = {}) => {
        const stored = [screen('Hall'), screen('Attic')].map(one => ({
            ...one,
            wsConnected: true,
            currentState: { mode: 'screensaver', title: 'A Film' },
            settingsOverride: {},
        }));
        await open(stored);
        const sent = [];
        global.fetch = async (url, { method = 'GET', body } = {}) => {
            const [, id, command] = /devices\/(\w+)(\/command)?/.exec(url) || [];
            const one = stored.find(device => device.id === id);
            let answer = String(url).startsWith('/api/devices') ? one || stored : {};
            if (method === 'PATCH') {
                await patched(JSON.parse(body));
                Object.assign(one, JSON.parse(body));
                sent.push(`${id} ${one.settingsOverride.mode}`);
            } else if (command) answer = queued ? { queued: true } : { ack: { status: 'ok' } };
            return { ok: true, status: 200, text: async () => JSON.stringify(answer) };
        };
        return { stored, sent };
    };
    /** Until so many were stored, however busy this machine is, and then a moment for one too many */
    const stores = async (sent, count) => {
        for (let i = 0; i < 300 && sent.length < count; i++) await flush(10);
        await flush(30);
    };
    const pick = mode => root().querySelector(`.control .seg [value=${mode}]`).click();
    const shown = () => root().querySelector('.control .seg [aria-pressed=true]').value;
    const tile = name =>
        [...root().querySelectorAll('.screen')]
            .find(one => one.querySelector('b').textContent === name)
            .click();

    test('stays chosen while the screen still tells the old one', async () => {
        await start();
        pick('cinema');
        expect(shown()).toBe('cinema');
        await view.open(['Attic']);
        expect(shown()).toBe('cinema');
    });

    test('the last choice is the one that is stored, also when the first takes long', async () => {
        let first = true;
        const { sent } = await start({
            patched: async () => {
                const ms = first ? 60 : 0;
                first = false;
                await flush(ms);
            },
        });
        pick('cinema');
        await flush(5);
        pick('wallart');
        pick('screensaver');
        await stores(sent, 2);
        expect(sent).toEqual(['Attic cinema', 'Attic screensaver']);
        expect(shown()).toBe('screensaver');
    });

    test('also when it is what the screen still shows', async () => {
        const { sent } = await start({ patched: () => flush(60) });
        pick('cinema');
        await flush(5);
        pick('screensaver');
        const later = Date.now() + 6000;
        const clock = jest.spyOn(Date, 'now').mockImplementation(() => later);
        await view.open(['Attic']);
        await stores(sent, 2);
        clock.mockRestore();
        expect(sent).toEqual(['Attic cinema', 'Attic screensaver']);
        expect(shown()).toBe('screensaver');
    });

    test('goes back when the server does not answer', async () => {
        await start();
        global.fetch = async () => Promise.reject(new TypeError('no server'));
        jest.spyOn(console, 'error').mockImplementation(() => {});
        pick('cinema');
        expect(shown()).toBe('cinema');
        await flush();
        console.error.mockRestore();
        expect(shown()).toBe('screensaver');
    });

    test('goes to the screen it was chosen for', async () => {
        const { sent } = await start({ patched: () => flush(40) });
        pick('cinema');
        tile('Hall');
        await flush(100);
        expect(sent).toEqual(['Attic cinema']);
        expect(shown()).toBe('screensaver');
    });

    test('a screen that is loading a page is not said to be away', async () => {
        jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
        try {
            await jest.advanceTimersByTimeAsync(0);
            const opening = start({ queued: true });
            await jest.advanceTimersByTimeAsync(20);
            const { stored } = await opening;
            const toasts = () =>
                [...document.querySelectorAll('.toast')].map(one => one.textContent).join();
            pick('cinema');
            await jest.advanceTimersByTimeAsync(4500);
            expect(toasts()).toBe('');
            for (const one of stored) one.wsConnected = false;
            pick('wallart');
            await jest.advanceTimersByTimeAsync(4500);
            expect(toasts()).toContain('Attic is not connected now and will do this later');
        } finally {
            jest.useRealTimers();
        }
    });
});

test('the buttons stay the same ones when a screen shows another poster', async () => {
    const hall = screen('Hall', { currentState: { mode: 'screensaver', title: 'One Film' } });
    await open([hall]);
    const next = root().querySelector('.control [data-key=next]');
    hall.currentState.title = 'Another Film';
    await view.open(['Hall']);
    expect(root().querySelector('.control p').textContent).toContain('Another Film');
    expect(root().querySelector('.control [data-key=next]')).toBe(next);
});
