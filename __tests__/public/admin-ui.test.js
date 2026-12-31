/**
 * The admin interface: every setting has a place, and the shared parts do what the pages rely on.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const PUBLIC = path.join(__dirname, '../../public');
const schema = JSON.parse(fs.readFileSync(path.join(PUBLIC, '../config.schema.json'), 'utf8'));

const NAMES = [
    'window',
    'document',
    'location',
    'localStorage',
    'Node',
    'FormData',
    'Blob',
    'getComputedStyle',
];
const before = Object.fromEntries(NAMES.map(name => [name, global[name]]));
let ui, api, form, look, system, sources, search, notices, tools, page;

beforeAll(() => {
    const dom = new JSDOM('<!DOCTYPE html><body><main id="main"></main></body>', {
        url: 'http://localhost/admin',
        pretendToBeVisual: true,
    });
    const { window } = dom;
    window.matchMedia = () => ({ matches: false, addEventListener() {} });
    // jsdom has no modal dialogs
    window.HTMLDialogElement.prototype.showModal = function () {
        this.setAttribute('open', '');
    };
    window.HTMLDialogElement.prototype.close = function () {
        this.removeAttribute('open');
        this.dispatchEvent(new window.Event('close'));
    };
    for (const name of NAMES) if (window[name]) global[name] = window[name];
    global.window = window;
    const load = name => require(`../../public/admin-ui/${name}.js`);
    ui = load('ui');
    api = load('api');
    form = load('form');
    look = load('look-settings');
    system = load('system-settings');
    sources = load('sources');
    search = load('search');
    notices = load('notices');
    tools = load('screen-tools');
    page = load('system');
});
afterAll(() => {
    for (const name of NAMES) {
        if (before[name] === undefined) delete global[name];
        else global[name] = before[name];
    }
});
afterEach(() => {
    delete global.fetch;
    document.body.innerHTML = '';
    localStorage.clear();
});

/** What the server answers, by address */
const server = answers => {
    global.fetch = jest.fn(async (url, options) => {
        const answer = Object.entries(answers).find(([start]) => String(url).startsWith(start));
        const { status = 200, body = {} } = answer ? answer[1] : { status: 404, body: {} };
        return { ok: status < 400, status, text: async () => JSON.stringify(body), options };
    });
    return global.fetch;
};
const flush = () => new Promise(resolve => setTimeout(resolve, 5));

describe('settings', () => {
    const leaves = (node, start = '') =>
        Object.entries(node.properties || {}).flatMap(([name, one]) =>
            one.properties ? leaves(one, `${start}${name}.`) : [[start + name, one]]
        );
    const known = new Map(leaves(schema));
    const all = () => [
        ...look.allLookFields().map(one => one.field),
        ...system.allSystemFields().map(one => one.field),
    ];
    const ids = options =>
        options.flatMap(one => (one.options ? one.options.map(([id]) => id) : [one[0]]));

    test('every field is a real setting, with values the server accepts', () => {
        const wrong = [];
        for (const field of all().filter(one => one.key)) {
            // One field can also be about a whole group, such as the on and off times
            const rule = known.get(field.key) || schema.properties[field.key];
            if (!rule) {
                wrong.push(`${field.key} does not exist`);
                continue;
            }
            if (rule.enum && Array.isArray(field.options) && field.type !== 'multi')
                for (const id of ids(field.options))
                    if (id !== null && !rule.enum.includes(id)) wrong.push(`${field.key}: ${id}`);
            // A field that shows another unit translates it itself
            if (field.min !== undefined && !field.read) {
                if (rule.minimum > field.min) wrong.push(`${field.key} from ${field.min}`);
                if (rule.maximum < field.max) wrong.push(`${field.key} to ${field.max}`);
            }
        }
        expect(wrong).toEqual([]);
    });

    test('every setting has a place in the admin', () => {
        const code = fs
            .readdirSync(path.join(PUBLIC, 'admin-ui'))
            .map(name => fs.readFileSync(path.join(PUBLIC, 'admin-ui', name), 'utf8'))
            .join('\n');
        // Fine tuning that is only meant for config.json; it never had a place in the admin
        const FILE_ONLY = [
            'syncAlignMaxDelayMs', // Does nothing any more
            'wallartMode.parallaxDepth.smoothScroll', // Does nothing any more
            'cinema.promotional.showWatchProviders', // Does nothing any more
            'wallartMode.layoutSettings.filmCards.accentColor', // Does nothing any more
            'wallartMode.musicMode.artistCards.accentColor', // Does nothing any more
            'effectPauseTime',
            'burnInPrevention.pixelShift.amount',
            'burnInPrevention.pixelShift.intervalMs',
            'burnInPrevention.elementCycling.intervalMs',
            'burnInPrevention.elementCycling.fadeMs',
            'burnInPrevention.screenRefresh.intervalMs',
            'burnInPrevention.screenRefresh.durationMs',
            'filmNight.evening.madeAt',
            'filmNight.evening.begun',
            'mqtt.broker.tls',
            'mqtt.broker.passwordEnvVar',
            'mqtt.discovery.prefix',
            'mqtt.topicPrefix',
            'mqtt.publishInterval',
            'mqtt.externalUrl',
            'wallartMode.parallaxDepth.perspective', // A slider that did next to nothing
            // No longer used, only still allowed in older settings
            'cinema.header.typography.decoration',
            'rootRoute.defaultMode',
        ];
        const have = new Set(all().map(field => field.key));
        const missing = [...known.keys()].filter(key => {
            const last = key.split('.').pop();
            return (
                !have.has(key) &&
                !code.includes(key) &&
                !code.includes(`'${last}'`) &&
                !new RegExp(`[.\\s{]${last}\\b`).test(code)
            );
        });
        expect(missing.filter(key => !FILE_ONLY.includes(key))).toEqual([]);
    });

    test('a field without a stored value shows what the product does by itself', () => {
        const wrong = look
            .allLookFields()
            .map(one => one.field)
            .filter(field => field.key && !field.read && field.def !== undefined)
            .filter(field => {
                const { default: own } = known.get(field.key);
                return own !== undefined && JSON.stringify(own) !== JSON.stringify(field.def);
            })
            .map(field => field.key);
        expect(wrong).toEqual([]);
    });

    test('artist cards do not offer a rating or an order, which they do not use', () => {
        const shown = style => {
            const values = {
                'wallartMode.musicMode.displayStyle': style,
                'wallartMode.musicMode.sortMode': 'weighted-random',
            };
            return look
                .allLookFields()
                .map(one => one.field)
                .filter(({ key }) => /musicMode\.(minRating|sort)/.test(key))
                .filter(({ when }) => !when || when(key => values[key])).length;
        };
        expect(shown('covers-only')).toBe(5);
        expect(shown('artist-cards')).toBe(0);
    });

    test('ready-made looks only use known settings and values', () => {
        const wrong = [];
        for (const one of Object.values(look.LOOKS).flat())
            for (const [key, value] of Object.entries(one.set)) {
                const rule = known.get(key);
                if (!rule) wrong.push(`${one.label}: ${key}`);
                else if (rule.enum && !rule.enum.includes(value))
                    wrong.push(`${one.label}: ${key} ${value}`);
            }
        expect(wrong).toEqual([]);
    });

    test('names and keys are not used twice on one page', () => {
        for (const [mode, topics] of Object.entries(look.TOPICS)) {
            const keys = topics.flatMap(topic => topic.fields.map(field => field.key));
            const named = keys.filter(Boolean);
            expect([mode, named.length]).toEqual([mode, new Set(named).size]);
        }
    });
});

describe('a page with settings', () => {
    const list = [
        { key: 'a.name', label: 'Name', type: 'text', def: '' },
        { key: 'a.on', label: 'On', type: 'toggle', def: false },
        { key: 'a.key', label: 'Key', type: 'secret' },
        { key: 'port', label: 'Port', type: 'toggle', def: false },
    ];
    const make = (more = {}) => {
        const save = jest.fn(async () => {});
        const made = form.settingsForm({
            list,
            stored: { a: { name: 'Den' } },
            save,
            secrets: { 'a.key': true },
            restarts: ['port'],
            ...more,
        });
        document.body.append(made.node, made.bar);
        return { ...made, save };
    };
    const send = bar => [...bar.querySelectorAll('button')].pop();

    test('saves only what changed and then is clean', async () => {
        const { bar, change, dirty, save } = make();
        expect(bar.hidden).toBe(true);
        change('a.on', true);
        expect(dirty()).toBe(true);
        expect(bar.hidden).toBe(false);
        send(bar).click();
        await flush();
        expect(save).toHaveBeenCalledWith(
            expect.objectContaining({ a: expect.objectContaining({ name: 'Den', on: true }) }),
            ['a.on']
        );
        expect(dirty()).toBe(false);
        expect(bar.hidden).toBe(true);
    });

    test('undo brings back what was stored', () => {
        const { bar, change, value } = make();
        change('a.name', 'Attic');
        bar.querySelector('button').click();
        expect(value('a.name')).toBe('Den');
        expect(bar.hidden).toBe(true);
    });

    test('says when a change needs a restart', () => {
        const { bar, change } = make();
        change('a.on', true);
        expect(send(bar).textContent).toBe('Save');
        change('port', true);
        expect(send(bar).textContent).toBe('Save and restart');
    });

    test('a stored secret is never shown and an empty field does not touch it', async () => {
        const { node, change, bar, save } = make();
        const input = node.querySelector('input[type=password]');
        expect(input.value).toBe('');
        expect(input.placeholder).toMatch(/^Saved/);
        change('a.on', true);
        send(bar).click();
        await flush();
        expect(save.mock.calls[0][1]).not.toContain('a.key');
        expect(save.mock.calls[0][0].a.key).toBeUndefined();
    });

    test('a typed secret is sent once and then forgotten by the page', async () => {
        const { node, bar, save, dirty } = make();
        const input = node.querySelector('input[type=password]');
        input.value = 'typed-in';
        input.dispatchEvent(new window.Event('input', { bubbles: true }));
        input.blur();
        send(bar).click();
        await flush();
        expect(save.mock.calls[0][0].a.key).toBe('typed-in');
        expect(dirty()).toBe(false);
        expect(input.value).toBe('');
    });
});

describe('controls of our own', () => {
    let own;
    const press = (node, key) =>
        node.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true }));
    beforeAll(() => {
        // jsdom has no popovers
        const { prototype } = window.HTMLElement;
        const matches = window.Element.prototype.matches;
        window.Element.prototype.matches = function (what) {
            return what === ':popover-open' ? !!this.isOpen : matches.call(this, what);
        };
        const turn = open =>
            function () {
                this.isOpen = open;
                for (const type of ['beforetoggle', 'toggle']) {
                    const event = new window.Event(type);
                    event.newState = open ? 'open' : 'closed';
                    this.dispatchEvent(event);
                }
            };
        prototype.showPopover = turn(true);
        prototype.hidePopover = turn(false);
        prototype.scrollIntoView = () => {};
        own = require('../../public/admin-ui/controls.js');
    });

    test('no page leaves a control to the browser', () => {
        const dir = path.join(PUBLIC, 'admin-ui');
        for (const file of fs.readdirSync(dir).filter(name => name.endsWith('.js'))) {
            const text = fs.readFileSync(path.join(dir, file), 'utf8');
            expect([file, /h\(\s*'(select|datalist|progress|meter)'/.test(text)]).toEqual([
                file,
                false,
            ]);
            expect([file, /h\('input', \{[^}]*type: '(color|time|date)'/.test(text)]).toEqual([
                file,
                false,
            ]);
        }
    });

    test('a list is operated with the keys and tells only a real change', () => {
        const pick = jest.fn();
        const node = own.select(
            [
                ['a', 'Apple'],
                ['b', 'Pear'],
                ['c', 'Plum'],
            ],
            'b',
            pick
        );
        document.body.append(node);
        expect(node.textContent).toBe('Pear');
        press(node, 'ArrowDown');
        expect(node.getAttribute('aria-expanded')).toBe('true');
        press(node, 'Enter');
        expect(pick).not.toHaveBeenCalled();
        press(node, 'p');
        press(node, 'l');
        press(node, 'Enter');
        expect(pick).toHaveBeenCalledWith('c');
        expect(node.textContent).toBe('Plum');
        expect(document.querySelector('.list')).toBeNull();
    });

    test('a long list can be searched, and a stored value that is not offered stays', () => {
        const pick = jest.fn();
        const zones = Array.from({ length: 40 }, (_, i) => [`Zone/Town_${i}`, `Zone/Town_${i}`]);
        const node = own.select(zones, 'Old/Place', pick);
        document.body.append(node);
        expect(node.textContent).toBe('Old/Place');
        press(node, 'Enter');
        const search = document.querySelector('.list input');
        search.value = 'town 31';
        search.dispatchEvent(new window.Event('input'));
        expect(document.querySelectorAll('[role=option]')).toHaveLength(1);
        press(search, 'Enter');
        expect(pick).toHaveBeenCalledWith('Zone/Town_31');
    });

    test('colours survive the way there and back', () => {
        for (const hex of ['#ffffff', '#000000', '#e8432a', '#2fb8ad', '#808080', '#1d9bdb'])
            expect(own.toHex(...own.fromHex(hex))).toBe(hex);
    });

    test('a colour can be typed, short or long, and nonsense changes nothing', () => {
        const pick = jest.fn();
        const node = own.colour('#ffc95c', pick, 'Frame');
        document.body.append(node);
        expect(node.querySelector('[value="#ffc95c"]').getAttribute('aria-pressed')).toBe('true');
        node.querySelector('.own-colour').click();
        const input = document.querySelector('.picker .mono');
        const type = text => {
            input.value = text;
            input.dispatchEvent(new window.Event('input'));
            input.dispatchEvent(new window.Event('change'));
        };
        type('zzz');
        expect(pick).not.toHaveBeenCalled();
        expect(input.value).toBe('#ffc95c');
        type('#0af');
        expect(pick).toHaveBeenLastCalledWith('#00aaff');
    });

    test('hours and minutes make one time', () => {
        const pick = jest.fn();
        const node = own.time('02:07', pick, 'At');
        document.body.append(node);
        const [hours, minutes] = node.querySelectorAll('.select');
        expect([hours.textContent, minutes.textContent]).toEqual(['02', '07']);
        press(hours, '1');
        press(hours, '4');
        press(hours, 'Enter');
        expect(pick).toHaveBeenCalledWith('14:07');
    });

    test('says what is wrong in its own words', () => {
        const input = document.createElement('input');
        Object.assign(input, { type: 'number', min: 2, max: 9, required: true });
        const words = value => {
            input.value = value;
            return ui.problemWith(input);
        };
        expect([words(''), words('1'), words('10'), words('5')]).toEqual([
            'Fill this in',
            'At least 2',
            'At most 9',
            '',
        ]);
        // Only somebody who types can make these, so not here
        const wrong = (state, more) => ui.problemWith({ validity: state, ...more });
        expect(wrong({ tooShort: true }, { minLength: 8 })).toBe('At least 8 characters');
        expect(wrong({ patternMismatch: true }, { title: 'Six digits' })).toBe('Six digits');
    });
});

describe('dialogs and text', () => {
    test('a question starts on the safe answer and closing it means no', async () => {
        const answer = ui.confirm({ title: 'Remove?', text: '<b>x</b>', yes: 'Remove' });
        const node = document.querySelector('dialog');
        expect(document.activeElement.textContent).toBe('Cancel');
        expect(node.querySelector('p').textContent).toBe('<b>x</b>');
        node.close();
        expect(await answer).toBe(false);
        expect(document.querySelector('dialog')).toBeNull();
    });

    test('a dialog starts at its first control, and with choices at the chosen one', () => {
        const start = body => {
            void ui.dialog({
                title: 'Test',
                body: () => body,
                foot: () => ui.button('Done'),
            });
            const at = document.activeElement.textContent || document.activeElement.type;
            document.querySelector('dialog').close();
            return at;
        };
        const { h } = ui;
        const choice = (label, on) => h('button', { 'aria-pressed': String(on) }, label);
        expect(start([h('button', {}, 'A list'), h('input', { type: 'text' })])).toBe('A list');
        expect(start(h('div', {}, choice('Dark', false), choice('Light', true)))).toBe('Light');
        // Not a minus that is only for the mouse, and not what is hidden or for files
        expect(
            start([
                h('button', { tabindex: '-1' }, 'Less'),
                h('div', { hidden: true }, h('button', {}, 'Hidden')),
                h('input', { type: 'file' }),
                h('input', { type: 'number' }),
            ])
        ).toBe('number');
        expect(start(h('p', {}, 'Only words'))).toBe('Done');
    });

    test('a form stays open with the reason when sending fails', async () => {
        let times = 0;
        const answer = ui.formDialog({
            title: 'Name',
            content: () => ui.h('input', { name: 'n' }),
            submit: () => {
                if (!times++) throw new Error('This name is taken');
                return 'fine';
            },
        });
        const node = document.querySelector('dialog form');
        const go = () =>
            node.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
        go();
        await flush();
        expect(node.querySelector('[role=alert]').textContent).toBe('This name is taken');
        go();
        expect(await answer).toBe('fine');
    });

    test('text from outside never becomes HTML', () => {
        expect(ui.h('p', {}, '<img src=x>').children).toHaveLength(0);
        const notes = page.markdown(
            '## New\n- **Bold** <img src=x onerror=alert(1)>\n[a](javascript:alert(1)) [b](https://example.test)'
        );
        expect(notes.querySelector('img')).toBeNull();
        expect(notes.querySelector('b').textContent).toBe('Bold');
        expect([...notes.querySelectorAll('a')].map(a => a.getAttribute('href'))).toEqual([
            'https://example.test',
        ]);
    });

    test.each([
        ['says which commands to run in a container', true],
        ['has a button elsewhere', false],
    ])('the page with updates %s', async (_, container) => {
        const asked = server({
            '/api/admin/update/status': { body: { phase: 'idle', isUpdating: false } },
            '/api/admin/update-check': {
                body: {
                    currentVersion: '4.6.1',
                    latestVersion: '4.7.0',
                    hasUpdate: true,
                    container,
                },
            },
            '/api/admin/update/backups': { body: [] },
        });
        const root = document.createElement('main');
        await page.show(root, { go() {}, title() {}, version: '4.6.1' }, ['updates']);
        await flush();
        const text = root.textContent;
        expect(text).toContain('Version 4.7.0');
        const install = [...root.querySelectorAll('button')].find(one =>
            one.textContent.includes('Install')
        );
        expect(!!install).toBe(!container);
        expect(text.includes('docker compose pull\ndocker compose up -d')).toBe(container);
        // Going back to a copy is not possible in a container either
        expect(text.includes('Earlier versions')).toBe(!container);
        expect(asked.mock.calls.some(([url]) => url.includes('backups'))).toBe(!container);
    });

    test('copying works without the clipboard API', async () => {
        document.execCommand = jest.fn(() => true);
        await ui.copy('text');
        expect(document.execCommand).toHaveBeenCalledWith('copy');
        expect(document.querySelector('textarea')).toBeNull();
    });
});

describe('server', () => {
    test('an error carries the explanation of the server', async () => {
        server({ '/x': { status: 400, body: { error: 'Port is taken' } } });
        await expect(api.get('/x')).rejects.toMatchObject({
            message: 'Port is taken',
            status: 400,
        });
        server({ '/x': { status: 500, body: { error: 'update_failed' } } });
        await expect(api.get('/x')).rejects.toThrow('The change was not saved');
    });

    test('a server that is gone is said in plain words', async () => {
        global.fetch = jest.fn().mockRejectedValue(new TypeError('Failed to fetch'));
        await expect(api.get('/x')).rejects.toThrow('Posterrama does not answer');
    });
});

describe('notices', () => {
    const line = (message, ago = 60000) => ({
        level: 'ERROR',
        message,
        timestamp: new Date(Date.now() - ago).toISOString(),
    });

    test('says what needs attention and leaves out noise', async () => {
        server({
            '/api/admin/source-status': {
                body: { plex: { enabled: true, configured: false }, romm: { enabled: false } },
            },
            '/api/devices': {
                body: [
                    {
                        id: 'a',
                        name: 'Hall',
                        status: 'offline',
                        lastSeenAt: new Date(Date.now() - 3600000).toISOString(),
                    },
                    { id: 'b', name: 'Den', status: 'offline', lastSeenAt: '2020-01-01T00:00:00Z' },
                ],
            },
            '/api/admin/logs': {
                body: {
                    logs: [
                        line('Request completed 404'),
                        line('Cannot read poster'),
                        line('Old one', 3 * 86400000),
                    ],
                },
            },
            '/api/admin/status': { body: {} },
            '/get-config': { body: {} },
        });
        const list = await notices.notices();
        expect(list.map(one => one.title)).toEqual([
            'Plex is on, but not set up yet',
            'Hall is offline',
            '1 error in the log today',
        ]);
        notices.dismiss(list[1].id);
        expect((await notices.notices()).map(one => one.title)).not.toContain('Hall is offline');
    });

    test('says in time that the next versions need a newer Node.js', async () => {
        server({
            '/api/admin/update-check': {
                body: { nodeUpgrade: { version: '22.13.0', needed: 24, installer: true } },
            },
        });
        // It asks about versions once per visit, so this is a visit of its own
        let visit;
        jest.isolateModules(() => (visit = require('../../public/admin-ui/notices.js')));
        const [one] = await visit.notices();
        expect(one).toMatchObject({ title: 'Node.js 24 is needed soon', open: 'system/updates' });
        expect(one.text).toContain('runs on Node.js 22.13.0 here');
    });

    test('a version that waits for a restart is told until it runs, or the notice is closed', async () => {
        const answer = restartNeeded =>
            server({
                '/api/admin/update/status': {
                    body: {
                        phase: 'completed',
                        message: 'Version 9.0.0 is installed. Restart Posterrama to use it.',
                        startTime: '2030-01-01T00:00:00.000Z',
                        ...(restartNeeded && { restartNeeded }),
                    },
                },
            });
        answer(true);
        const [one] = await notices.notices();
        expect(one.text).toBe('Version 9.0.0 is installed. Restart Posterrama to use it.');
        answer(false);
        expect(await notices.notices()).toHaveLength(0);
        answer(true);
        notices.dismiss(one.id);
        expect(await notices.notices()).toHaveLength(0);
    });

    test('settings that were restored are one notice, not also an error in the log', async () => {
        const damaged = line('[Config] config.json was damaged (Unexpected end). Restored …');
        const titles = async (configRecovery, ...more) => {
            server({
                '/api/admin/logs': { body: { logs: [damaged, ...more] } },
                '/api/admin/status': { body: { configRecovery } },
            });
            return (await notices.notices()).map(one => one.title);
        };
        const recovery = { recoveredAt: '2030-01-02', backupDate: '2030-01-01' };
        expect(await titles(recovery)).toEqual(['Your settings were restored']);
        expect(await titles(recovery, line('Cannot read poster'))).toContain(
            '1 error in the log today'
        );
        // After a restart only the log still knows
        expect(await titles(null)).toEqual(['1 error in the log today']);
    });

    test('names a source that does not answer, for as long as it lasts', async () => {
        const failing = (since, source = 'Attic server') => ({
            '/api/admin/source-status': { body: { plex: { enabled: true, configured: true } } },
            '/api/admin/refresh-media': {
                body: { lastRefresh: Date.now(), failures: [{ source, type: 'plex', since }] },
            },
        });
        server(failing(1000));
        const [one, ...others] = await notices.notices();
        expect(others).toEqual([]);
        expect(one).toMatchObject({
            kind: 'bad',
            title: 'Plex does not answer',
            open: 'library/plex',
        });
        expect(one.text).toContain('“Attic server” cannot be read.');

        // Another reading of the library is still the same failure
        notices.dismiss(one.id);
        expect(await notices.notices()).toHaveLength(0);
        server(failing(2000));
        expect(await notices.notices()).toHaveLength(1);
    });

    test('the right name for every source that does not answer', async () => {
        const failures = [
            { source: 'RomM', type: 'romm', since: 2000 },
            { source: 'Films on their way', type: 'radarr', since: 1000 },
            { source: 'the media sources', since: 1000 },
        ];
        server({
            '/api/admin/source-status': { body: { romm: { enabled: true, configured: true } } },
            '/api/admin/refresh-media': { body: { failures } },
        });
        const list = await notices.notices();
        expect(list.map(one => [one.id, one.title, one.open])).toEqual([
            ['source-romm-RomM-2000', 'RomM does not answer', 'library/romm'],
            ['source-radarr-Films on their way-1000', 'Radarr does not answer', 'library/coming'],
            ['source-undefined-the media sources-1000', 'The library cannot be read', 'library'],
        ]);
    });

    test('a full disk that was dismissed only comes back when it is worse, or full again', async () => {
        const disk = async (status, available) => {
            server({ '/api/admin/status': { body: { disk: { status, available } } } });
            return (await notices.notices()).map(one => one.id);
        };
        const [id] = await disk('warning', '4.2 GB available');
        notices.dismiss(id);
        expect(await disk('warning', '4.1 GB available')).toEqual([]);
        expect(await disk('error', '0.8 GB available')).toHaveLength(1);
        await disk('success', '80 GB available');
        expect(await disk('warning', '4.9 GB available')).toEqual([id]);
    });
});

describe('the keyboard', () => {
    test('goes on in the page when what was pressed is drawn again', () => {
        const { h, fill, button } = ui;
        const main = h('main', { class: 'main', tabindex: '-1' });
        const box = h('div');
        main.append(box);
        document.body.append(main);
        const stays = button('Stays');
        const goes = button('Goes');
        fill(box, stays, goes);

        stays.focus();
        fill(box, stays);
        expect(document.activeElement).toBe(stays);

        fill(box, goes);
        expect(document.activeElement).toBe(main);

        // Elsewhere: that stays where it is
        const other = button('Other');
        document.body.append(other);
        other.focus();
        fill(box);
        expect(document.activeElement).toBe(other);
        main.remove();
        other.remove();
    });
});

describe('small rules', () => {
    test('release years', () => {
        expect(sources.yearProblem('1995, 2010 - 2020')).toBe('');
        expect(sources.tidyYears('1995,2010 - 2020')).toBe('1995, 2010-2020');
        for (const bad of ['95', '2020-2010', 'abc', '1800'])
            expect(sources.yearProblem(bad)).toMatch(/is not a year/);
    });

    test('the word that opens the welcome page', () => {
        const { field } = system
            .allSystemFields()
            .find(one => one.field.key === 'rootRoute.bypassParam');
        for (const good of ['landing', 'L', 'flag_1', 'Flag-2', `A${'a'.repeat(31)}`])
            expect(field.check(good)).toBe('');
        for (const bad of ['', '1start', '_bad', 'has space', 'has.dot', `A${'a'.repeat(32)}`])
            expect(field.check(bad)).not.toBe('');
    });

    test('addresses', () => {
        expect(system.isAddress('192.168.1.20')).toBe(true);
        // ::1 is in the list from the start, so it has to be possible to put it back
        for (const good of ['10.0.0.0/8', '::1', 'fe80::/10', '2001:db8::5', '::ffff:10.0.0.1'])
            expect([good, system.isAddress(good)]).toEqual([good, true]);
        for (const bad of [
            '192.168.1',
            '300.1.1.1',
            '192.168.01.2',
            'tv',
            'fe80::1%eth0',
            '2001:db8::/129',
            '1:2:3',
            '::1/',
            'http://[::1]',
        ])
            expect(system.isAddress(bad)).toBe(false);
    });

    test('a screen that stopped reporting is no longer online', () => {
        const lastSeenAt = new Date().toISOString();
        expect(tools.stateOf({ wsConnected: true })).toBe('live');
        expect(tools.stateOf({ lastSeenAt, status: 'online' })).toBe('online');
        expect(tools.stateOf({ lastSeenAt, status: 'offline' })).toBe('offline');
        expect(tools.stateOf({})).toBe('new');
        expect(tools.isOn({ lastSeenAt, status: 'offline' })).toBe(false);
    });

    test('says how many screens are on, off, offline and still to connect', () => {
        const now = new Date().toISOString();
        const on = { status: 'online', lastSeenAt: now };
        const off = { ...on, currentState: { poweredOff: true } };
        const gone = { ...off, status: 'offline' };
        expect(tools.summary([on, on, off, gone, {}])).toBe(
            'Two screens on, one off, one offline, one to connect'
        );
        expect(tools.summary([on, gone])).toBe('One screen on, one offline');
        expect(tools.summary([on, on])).toBe('All screens are on');
        expect(tools.summary([on])).toBe('Your screen is on');
        expect(tools.summary([gone])).toBe('No screens on, one offline');
        expect(tools.summary([])).toBe('Screens');
    });

    test('search puts a name that starts with the word first', () => {
        const list = [
            { label: 'Show the clock', text: 'show the clock' },
            { label: 'Clock size', text: 'clock size' },
            { label: 'Time zone', text: 'time zone for the clock' },
        ];
        expect(search.find(list, 'clock').map(one => one.label)).toEqual([
            'Clock size',
            'Show the clock',
            'Time zone',
        ]);
        expect(search.find(list, 'clock xyz')).toEqual([]);
    });
});
