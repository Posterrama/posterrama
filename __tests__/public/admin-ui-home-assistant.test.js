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

test('announcing again is not offered when screens do not appear by themselves', async () => {
    await open({ discovery: { enabled: false } });
    expect(document.body.textContent).toContain('Connected');
    expect(again()).toBeUndefined();
});
