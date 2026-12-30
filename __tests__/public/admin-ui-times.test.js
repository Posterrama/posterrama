/**
 * On and off times in the admin: for all screens, a profile and one screen, and what a screen says.
 */
const Ajv = require('ajv');
const schema = require('../../config.schema.json');
const { openAdmin, closeAdmin, serve, flush } = require('../../test-support/admin-page');

const valid = new Ajv({ strict: false }).compile({
    definitions: schema.definitions,
    ...schema.properties.displaySchedule,
});
const daily = { enabled: true, on: '08:00', off: '23:00', days: {} };

let load;
let node;
let given;
const form = (value, options) => {
    given = [];
    node = load('times').timesInput(value, next => given.push(next), options);
    document.body.append(node);
};
const press = text =>
    [...node.querySelectorAll('.seg button')].find(one => one.textContent === text).click();
const pressed = () => node.querySelector('.seg [aria-pressed="true"]').textContent;
const choose = async (label, text) => {
    node.querySelector(`[role="combobox"][aria-label="${label}"]`).click();
    await flush();
    const open = [...document.querySelectorAll('[role="listbox"]')].find(
        one => one.getAttribute('aria-label') === label && one.querySelector('[role="option"]')
    );
    [...open.querySelectorAll('[role="option"]')].find(one => one.textContent === text).click();
    await flush();
};
const last = () => {
    expect(valid(given.at(-1))).toBe(true);
    return given.at(-1);
};

beforeEach(() => {
    jest.resetModules();
    load = openAdmin();
});
afterEach(closeAdmin);

test('times appear when they are wanted, and stay remembered when switched off', async () => {
    form({ enabled: false, on: '08:00', off: '23:00', days: {} });
    expect(pressed()).toBe('Always on');
    expect(node.querySelector('.period')).toBeNull();
    press('On and off by the clock');
    expect(last()).toEqual(daily);
    await choose('On from: hour', '09');
    await choose('Off at: hour', '01');
    await choose('Off at: minutes', '30');
    expect(last()).toEqual({ ...daily, on: '09:00', off: '01:30' });
    expect(node.textContent).toContain('Off at 01:30 the next day.');
    press('Always on');
    expect(last()).toEqual({ enabled: false, on: '09:00', off: '01:30', days: {} });
    press('On and off by the clock');
    expect(last()).toEqual({ ...daily, on: '09:00', off: '01:30' });
});

test('the same time for on and off is explained', async () => {
    form(daily);
    await choose('Off at: hour', '08');
    expect(last().off).toBe('08:00');
    expect(node.textContent).toContain('on day and night');
});

test('days can have other times, be off, and be like the others again', async () => {
    form(daily);
    expect(node.textContent).not.toContain('Friday');
    node.querySelector('[role="switch"]').click();
    expect(node.textContent).toContain('Friday');
    await choose('Friday', 'Other times');
    expect(last().days).toEqual({ fri: { on: '08:00', off: '23:00' } });
    await choose('Friday, off at: hour', '02');
    await choose('Sunday', 'Off all day');
    expect(last()).toEqual({
        ...daily,
        days: { fri: { on: '08:00', off: '02:00' }, sun: { allDayOff: true } },
    });
    await choose('Friday', 'Off all day');
    expect(last().days.fri).toEqual({ allDayOff: true });
    await choose('Friday', 'As usual');
    expect(last().days).toEqual({ sun: { allDayOff: true } });
    node.querySelector('[role="switch"]').click();
    expect(last()).toEqual(daily);
});

test('a screen or profile follows the others until it gets times of its own', () => {
    form(null, { like: 'As all screens', usual: { ...daily, days: { sun: { on: '10:00' } } } });
    expect(pressed()).toBe('As all screens');
    expect(node.textContent).toContain('On from 08:00 to 23:00, other times on Sunday');
    press('Own times');
    expect(last()).toEqual({ ...daily, days: { sun: { on: '10:00' } } });
    press('Always on');
    expect(last().enabled).toBe(false);
    press('As all screens');
    expect(given.at(-1)).toBeNull();
});

test('undo shows the stored times again', () => {
    form(daily);
    press('Always on');
    node.set(daily);
    expect(pressed()).toBe('On and off by the clock');
});

test.each([
    ['2026-12-29T08:00', 'Off until 08:00'],
    ['2026-12-31T08:00', 'Off until Thursday 08:00'],
    [null, 'Off'],
    [undefined, 'Off'],
])('a screen that is off until %s says “%s”', (offUntil, text) => {
    const now = new Date('2026-12-28T23:30');
    expect(load('times').offInWords({ currentState: { poweredOff: true, offUntil } }, now)).toBe(
        text
    );
});

describe('on the page Screens', () => {
    const now = () => new Date().toISOString();
    const hall = more => ({
        id: 'hall',
        name: 'Hall',
        status: 'online',
        lastSeenAt: now(),
        settingsOverride: { clockFormat: '12h' },
        currentState: { poweredOff: true, offUntil: '2030-01-02T08:00' },
        ...more,
    });
    let asked;
    let view;
    const open = async (screen, { path = [], profiles = [] } = {}) => {
        asked = serve({
            '/api/devices': { body: [screen] },
            '/api/profiles': (_sent, method) => (method === 'GET' ? profiles : {}),
            '/api/admin/config': { body: { config: { displaySchedule: daily }, env: {} } },
            '/get-media': { body: [] },
            '/get-config': { body: {} },
            '/api/': { body: {} },
        });
        const root = document.getElementById('main');
        view = await load('screens').show(root, { go() {}, title() {}, badge() {} }, path);
        await flush();
        return root;
    };
    afterEach(() => view?.leave());
    const save = async () => {
        document.querySelector('dialog button[type=submit]').click();
        await flush();
    };
    const button = (box, text) =>
        [...box.querySelectorAll('button')].find(one => one.textContent === text);

    test('a dark screen says until when, and gets times of its own', async () => {
        const root = await open(hall());
        expect(root.querySelector('.screen').textContent).toMatch(/Off until \w+ 08:00/);
        root.querySelector('.control [aria-label="More"]').click();
        await flush();
        button(document.querySelector('.menu'), 'On and off times').click();
        await flush();
        node = document.querySelector('dialog .schedule');
        press('Own times');
        await save();
        const sent = asked.filter(([method]) => method === 'PATCH');
        expect(sent).toEqual([
            [
                'PATCH',
                '/api/devices/hall',
                { settingsOverride: { clockFormat: '12h', displaySchedule: daily } },
            ],
        ]);
        const own = { settingsOverride: { displaySchedule: daily } };
        expect(load('screen-tools').ownSettings(own)).toEqual(['own on and off times']);
    });

    test('a profile gives up its own times and keeps the rest', async () => {
        const settings = { cinemaMode: true, displaySchedule: daily };
        const root = await open(hall(), {
            path: ['profiles'],
            profiles: [{ id: 'kids', name: 'Kids', settings }],
        });
        button(root, 'On and off times').click();
        await flush();
        node = document.querySelector('dialog .schedule');
        expect(pressed()).toBe('Own times');
        press('As all screens');
        await save();
        expect(asked.filter(([method]) => method === 'PATCH')).toEqual([
            ['PATCH', '/api/profiles/kids', { settings: { cinemaMode: true } }],
        ]);
    });
});

test('the times and the posters of a profile leave its look as it is now', async () => {
    const tools = load('screen-tools');
    const seen = { id: 'p1', name: 'Film room', settings: { cinema: { header: 'old' } } };
    let now = { ...seen, settings: { cinema: { header: 'new' } } };
    serve({
        '/api/admin/config': { body: { config: {}, env: {} } },
        '/api/profiles': (sent, method) => {
            if (method === 'PATCH') now = { ...now, ...sent };
            return [now];
        },
    });
    const answer = async text => {
        await flush();
        const buttons = [...document.querySelectorAll('dialog[open] button')];
        buttons.find(one => one.textContent === text).click();
        await flush();
        buttons.find(one => one.textContent === 'Save').click();
        await flush();
    };
    void tools.profileTimes(seen);
    await answer('Own times');
    expect(now.settings).toEqual({
        cinema: { header: 'new' },
        displaySchedule: expect.objectContaining({ enabled: true }),
    });
    void tools.profileTogether(seen);
    await answer('Always different');
    expect(now.settings).toMatchObject({
        cinema: { header: 'new' },
        displaySchedule: { enabled: true },
        syncEnabled: 'different',
    });
});
