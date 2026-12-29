/**
 * System, Home Assistant: what the page says after announcing the screens again.
 */
const { openAdmin, closeAdmin, serve, flush } = require('../../test-support/admin-page');

let leave;

const open = async (status, republish) => {
    const load = openAdmin();
    serve({
        '/api/admin/config': { body: { config: { mqtt: { enabled: true } }, env: {} } },
        '/api/admin/mqtt/status': { body: { enabled: true, connected: true, ...status } },
        '/api/admin/mqtt/republish': { body: republish },
        '/api/': { body: {} },
    });
    const app = { go() {}, title() {}, badge() {} };
    const view = await load('system').show(document.getElementById('main'), app, ['home']);
    leave = view?.leave;
    await flush(50);
};
const again = () =>
    [...document.querySelectorAll('button')].find(one => one.textContent.trim() === 'Send again');
const messages = () => [...document.querySelectorAll('.toast .what')].map(one => one.textContent);

beforeEach(() => jest.resetModules());
afterEach(() => {
    leave?.();
    closeAdmin();
});

test.each([
    [{ failCount: 0, totalDevices: 5 }, 'All screens are announced again'],
    [{ failCount: 2, totalDevices: 5 }, '2 of 5 screens could not be announced'],
])('%j is said in plain words', async (answer, text) => {
    await open(
        {},
        { success: true, message: 'MQTT discovery republished: 5 succeeded', ...answer }
    );
    again().click();
    await flush();
    expect(messages()).toEqual([text]);
});

describe('a dashboard', () => {
    const asked = [];
    const make = async names => {
        await open({});
        asked.length = 0;
        serve({
            '/api/devices': { body: names.map((name, i) => ({ id: `s${i + 1}`, name })) },
            '/api/admin/mqtt/generate-dashboard': sent => {
                asked.push(sent);
                return { success: true, yaml: `yaml ${asked.length}` };
            },
            '/api/': { body: {} },
        });
        [...document.querySelectorAll('button')]
            .find(one => one.textContent.trim() === 'Make a dashboard')
            .click();
        await flush(50);
    };
    const unfold = label => document.querySelector(`button[aria-label="${label}"]`).click();
    const options = () => [...document.querySelectorAll('[role=option]')];
    const choose = async (label, text) => {
        unfold(label);
        options()
            .find(one => one.textContent.trim() === text)
            .click();
        await flush(50);
    };

    test('is for all screens at first, and for one or as a plain list when asked', async () => {
        await make(['Hall', 'Kitchen']);
        await choose('Screen', 'Kitchen');
        await choose('What it looks like', 'A plain list with every control');
        expect(asked).toEqual([
            { deviceIds: ['s1', 's2'], style: 'posters' },
            { deviceIds: ['s2'], style: 'posters' },
            { deviceIds: ['s2'], style: 'controls' },
        ]);
        expect(document.querySelector('pre').textContent).toBe('yaml 3');
    });

    test('with one screen there is no choice for all screens', async () => {
        await make(['Hall']);
        expect(asked).toEqual([{ deviceIds: ['s1'], style: 'posters' }]);
        unfold('Screen');
        expect(options().map(one => one.textContent.trim())).toEqual(['Hall']);
    });
});

test('announcing again is not offered when screens do not appear by themselves', async () => {
    await open({ discovery: { enabled: false } });
    expect(document.body.textContent).toContain('Connected');
    expect(again()).toBeUndefined();
});
