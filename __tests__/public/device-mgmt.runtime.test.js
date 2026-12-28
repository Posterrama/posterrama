/**
 * Heartbeat, commands and recovery of a display, in a simulated browser page
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const source = fs.readFileSync(path.join(__dirname, '../../public/device-mgmt.js'), 'utf8');

let win;

async function startDevice({ identity = true } = {}) {
    const dom = new JSDOM('<!DOCTYPE html><body data-mode="cinema"></body>', {
        runScripts: 'outside-only',
        url: 'https://example.test/cinema',
    });
    win = dom.window;
    win.console = { log() {}, warn() {}, error() {}, debug() {}, info() {} };
    ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'].forEach(name => {
        win[name] = (...args) => global[name](...args);
    });
    win.localStorage.setItem('posterrama.hardwareId', 'hw-1');
    if (identity) {
        win.localStorage.setItem('posterrama.device.id', 'd1');
        win.localStorage.setItem('posterrama.device.secret', 's1');
    }
    const replies = {
        '/api/devices/check': { isRegistered: true, deviceId: 'd1' },
        '/api/devices/register': { deviceId: 'd1', secret: 's2' },
        '/api/devices/heartbeat': { commandsQueued: [] },
    };
    win.fetch = jest.fn(async url => ({
        ok: true,
        status: 200,
        json: async () => replies[url] || {},
    }));
    win.WebSocket = class {
        constructor() {
            win.lastSocket = this;
        }
        send() {}
    };
    win.eval(source);
    win.PosterramaDevice.init({});
    await jest.advanceTimersByTimeAsync(1000);
}
const bodies = url =>
    win.fetch.mock.calls.filter(([u]) => u === url).map(([, o]) => JSON.parse(o.body));

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
    jest.useRealTimers();
    win.close();
});

test('a display without media still reports its mode', async () => {
    await startDevice();
    await jest.advanceTimersByTimeAsync(6000);
    const [{ status }] = bodies('/api/devices/heartbeat');
    expect(status.mode).toBe('cinema');
    expect(status.pinned).toBe(false);
    expect(status.title).toBeNull();
});

test('pin and unpin commands reach the display', async () => {
    await startDevice();
    win.__posterramaPlayback = { pin: jest.fn(), unpin: jest.fn() };
    await win.PosterramaDevice.debugHandle({ type: 'playback.pin' });
    expect(win.__posterramaPlayback.pin).toHaveBeenCalledTimes(1);
    expect(win.__posterramaPlayback.unpin).not.toHaveBeenCalled();
    await win.PosterramaDevice.debugHandle({ type: 'playback.unpin' });
    expect(win.__posterramaPlayback.unpin).toHaveBeenCalledTimes(1);
});

test('recovery sends no name that could replace the one of the device', async () => {
    await startDevice({ identity: false });
    expect(bodies('/api/devices/register')).toEqual([{ hardwareId: 'hw-1' }]);
});

test('the news that there are other titles reaches the display', async () => {
    await startDevice();
    win.PosterramaCore = { refreshMediaSoon: jest.fn() };
    win.lastSocket.onmessage({ data: JSON.stringify({ kind: 'media-updated', payload: {} }) });
    await jest.advanceTimersByTimeAsync(10);
    expect(win.PosterramaCore.refreshMediaSoon).toHaveBeenCalledTimes(1);
});
