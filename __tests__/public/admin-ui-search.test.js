/**
 * Choosing a setting in Search opens its page and shows it, also when it is hidden there because
 * another setting is off.
 */
const { openAdmin, closeAdmin, serve, flush } = require('../../test-support/admin-page');

let search, system, api, ui, view;
const app = {
    title() {},
    badge() {},
    async go(path) {
        const [, ...rest] = path.split('/');
        if (view) return view.open(rest);
        view = await system.show(document.getElementById('main'), app, rest);
    },
};
const start = async config => {
    view = undefined;
    document.body.innerHTML = '<main id="main"></main>';
    serve({ '/api/admin/config': { body: { config, env: {} } }, '/': { body: {} } });
    await api.loadSettings(true);
};
const choose = async (query, label) => {
    void search.openSearch(app);
    await flush();
    const input = document.querySelector('dialog input');
    input.value = query;
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    [...document.querySelectorAll('[role=option]')]
        .find(one => one.querySelector('b').textContent === label)
        .click();
};
const found = () => document.querySelector('.found')?.dataset.key;
const said = () => [...document.querySelectorAll('.toast .what')].map(one => one.textContent);

beforeAll(() => {
    const load = openAdmin();
    search = load('search');
    system = load('system');
    api = load('api');
    ui = load('ui');
});
afterAll(closeAdmin);

test('a setting that is on its page is marked', async () => {
    await start({ siteServer: { enabled: true, port: 4001 } });
    await choose('port of the public', 'Port of the public page');
    await flush(300);
    expect(found()).toBe('siteServer.port');
    expect(said()).toEqual([]);
});

test('a hidden one leads to the switch that shows it, and says so', async () => {
    await start({ siteServer: { enabled: false } });
    await choose('port of the public', 'Port of the public page');
    await flush(900);
    expect(found()).toBe('siteServer.enabled');
    expect(said()).toEqual([
        expect.stringMatching(/^Turn “.+” on first to see “Port of the public page”$/),
    ]);
});

test('nothing is said while a question about leaving is open, nor when the answer is to stay', async () => {
    await start({ siteServer: { enabled: false } });
    window.history.replaceState(null, '', '#library/plex');
    const { go } = app;
    app.go = async path => {
        window.history.replaceState(null, '', `#${path}`);
        if (await ui.confirm({ title: 'Leave without saving?', text: 'Sure?' })) return;
        window.history.replaceState(null, '', '#library/plex');
    };
    try {
        await choose('port of the public', 'Port of the public page');
        await flush(1700);
        expect(document.querySelector('dialog h2').textContent).toBe('Leave without saving?');
        document.querySelector('dialog [autofocus]').click();
        await flush(1700);
        expect(said()).toEqual([]);
        expect(location.hash).toBe('#library/plex');
    } finally {
        app.go = go;
    }
});

test('a title with a percent sign can be opened', async () => {
    await start({});
    serve({
        '/api/admin/config': { body: { config: {}, env: {} } },
        '/get-media': { body: [{ title: '100% Wolf', year: 2020 }] },
        '/': { body: {} },
    });
    const { go } = app;
    app.go = jest.fn();
    try {
        await choose('wolf', '100% Wolf');
        const [path] = app.go.mock.calls[0];
        expect(decodeURIComponent(path)).toBe('library/titles/100% Wolf');
    } finally {
        app.go = go;
    }
});

describe('what hides a setting', () => {
    const { allLookFields, setLiving } = require('../../public/admin-ui/look-settings.js');
    // Also what is only there on a server that can make posters move
    beforeAll(() => setLiving(true));
    afterAll(() => setLiving(false));
    const list = allLookFields().map(({ mode, topic, field }) => ({
        field,
        topic,
        key: field.key,
        label: field.label,
        path: `look/${topic.id}/${mode}`,
    }));
    const why = (key, config) => {
        const { item, off } =
            search.blocker(
                list,
                list.find(one => one.key === key),
                config
            ) || {};
        return [item?.key, off];
    };

    test('is found for a whole topic, a choice and a switch', () => {
        const music = { wallartMode: { musicMode: { enabled: true } } };
        const onTheWall = ['wallartMode.musicMode.enabled', undefined];
        expect(why('wallartMode.musicMode.sortMode', {})).toEqual(onTheWall);
        expect(why('wallartMode.animationType', music)).toEqual(onTheWall);
        expect(why('cinema.nowPlaying.intermission', {})).toEqual([
            'cinema.nowPlaying.enabled',
            true,
        ]);
        expect(
            why('cinema.background.solidColor', { cinema: { background: { mode: 'blurred' } } })
        ).toEqual(['cinema.background.mode', undefined]);
    });

    test('is found for every setting that is hidden at first', () => {
        const { getPath } = require('../../public/admin-ui/fields.js');
        const value = key => {
            const field = list.find(one => one.key === key)?.field;
            const stored = getPath({}, key) ?? field?.def;
            return field?.read ? field.read(stored) : stored;
        };
        const hidden = list.filter(({ field, topic }) =>
            [topic, field].some(one => one.when && !one.when(value))
        );
        expect(hidden.length).toBeGreaterThan(20);
        expect(hidden.filter(one => !search.blocker(list, one, {})).map(one => one.key)).toEqual(
            []
        );
    });
});
