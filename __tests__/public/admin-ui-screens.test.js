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
    expect(text).toContain('bo (not found in Plex any more)');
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
