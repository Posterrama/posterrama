/**
 * Screens that went offline by themselves: how they look, and how they are chosen.
 */
const { openAdmin, closeAdmin, serve, flush } = require('../../test-support/admin-page');

const root = () => document.getElementById('main');
let view;
const open = async devices => {
    const load = openAdmin();
    serve({
        '/api/devices': { body: devices },
        '/api/profiles': { body: [] },
        '/get-media': { body: [] },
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
