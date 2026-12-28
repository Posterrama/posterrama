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
        '/api/admin/media/details': { status: 404 },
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
    expect(text).toContain('A title that is not in your library any more');
});

test('without offline screens it says so and leaves what was chosen', async () => {
    await open([screen('Hall'), screen('Attic')]);
    const before = root().querySelector('.control h2').textContent;
    await menu('All that are offline');
    expect(root().querySelector('.control').hidden).toBe(false);
    expect(root().querySelector('.control h2').textContent).toBe(before);
    expect(document.querySelector('.toasts').textContent).toContain('No screen is offline');
});
