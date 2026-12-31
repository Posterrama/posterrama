/**
 * Heartbeat, commands and recovery of a display, in a simulated browser page
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const source = fs.readFileSync(path.join(__dirname, '../../public/device-mgmt.js'), 'utf8');

let win;

function createWindow(url = 'https://example.test/cinema') {
    const dom = new JSDOM('<!DOCTYPE html><body data-mode="cinema"></body>', {
        runScripts: 'outside-only',
        url,
    });
    const win = dom.window;
    win.console = { log() {}, warn() {}, error() {}, debug() {}, info() {} };
    ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'].forEach(name => {
        win[name] = (...args) => global[name](...args);
    });
    win.localStorage.setItem('posterrama.hardwareId', 'hw-1');
    return win;
}

async function startDevice({ identity = true, socket = class {}, waiting = [] } = {}) {
    win = createWindow();
    if (identity) {
        win.localStorage.setItem('posterrama.device.id', 'd1');
        win.localStorage.setItem('posterrama.device.secret', 's1');
    }
    const replies = {
        '/api/devices/check': { isRegistered: true, deviceId: 'd1' },
        '/api/devices/register': { deviceId: 'd1', secret: 's2' },
        // Each command is handed out once
        get '/api/devices/heartbeat'() {
            return { queuedCommands: waiting.splice(0) };
        },
    };
    win.fetch = jest.fn(async url => ({
        ok: true,
        status: 200,
        json: async () => replies[url] || {},
    }));
    win.WebSocket = socket;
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

describe('a refused heartbeat', () => {
    const refuse = (status, json) => {
        const normal = win.fetch;
        win.fetch = jest.fn(async (url, options) =>
            url === '/api/devices/heartbeat' ? { ok: false, status, json } : normal(url, options)
        );
    };
    const knowsItself = () => win.localStorage.getItem('posterrama.device.id') === 'd1';

    test('of Posterrama means that the screen was deleted', async () => {
        await startDevice();
        refuse(401, async () => ({ error: 'device_not_found' }));
        await win.PosterramaDevice.beat();
        expect(knowsItself()).toBe(false);
    });

    test('of a proxy in front of it does not', async () => {
        await startDevice();
        refuse(404, async () => {
            throw new SyntaxError('404 page not found');
        });
        await win.PosterramaDevice.beat();
        refuse(401, async () => ({ error: 'Unauthorized' }));
        await win.PosterramaDevice.beat();
        expect(knowsItself()).toBe(true);
    });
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

test('commands that waited while the screen was off are done, and loading the page comes last', async () => {
    const done = [];
    await startDevice({
        waiting: [
            { type: 'mode.navigate', payload: { mode: 'cinema' } },
            { type: 'playback.pin' },
            { type: 'mode.navigate', payload: { mode: 'wallart' } },
            { type: 'core.mgmt.reload' },
            { type: 'playback.pause' },
        ],
    });
    win.__posterramaPlayback = { pin: () => done.push('pin'), pause: () => done.push('pause') };
    win.PosterramaCore = { navigateToMode: mode => done.push(mode) };
    await jest.advanceTimersByTimeAsync(6000);
    expect(done).toEqual(['pin', 'pause', 'wallart']);
});

test('recovery sends no name that could replace the one of the device', async () => {
    await startDevice({ identity: false });
    expect(bodies('/api/devices/register')).toEqual([{ hardwareId: 'hw-1' }]);
});

test('the news that there are other titles, or that a film began, reaches the display', async () => {
    let socket;
    await startDevice({
        socket: class {
            constructor() {
                socket = this;
            }
            send() {}
        },
    });
    win.PosterramaCore = { refreshMediaSoon: jest.fn() };
    socket.onmessage({ data: JSON.stringify({ kind: 'media-updated', payload: {} }) });
    await jest.advanceTimersByTimeAsync(10);
    expect(win.PosterramaCore.refreshMediaSoon).toHaveBeenCalledTimes(1);
    const heard = jest.fn();
    win.addEventListener('posterrama:now-playing', heard);
    socket.onmessage({ data: JSON.stringify({ kind: 'now-playing' }) });
    await jest.advanceTimersByTimeAsync(10);
    expect(heard).toHaveBeenCalledTimes(1);
});

describe('starting', () => {
    const answers = (own = {}) =>
        jest.fn(async url => {
            const key = Object.keys(own).find(k => String(url).startsWith(k));
            const answer = key ? await own[key]() : {};
            return { ok: true, status: 200, json: async () => answer };
        });
    const card = () => win.document.getElementById('pr-welcome-overlay');
    const load = async (fetch, { url = 'https://example.test/cinema', starts = 1 } = {}) => {
        win = createWindow(url);
        win.fetch = fetch;
        win.eval(source);
        for (let i = 0; i < starts; i++) win.PosterramaDevice.init({});
        await jest.advanceTimersByTimeAsync(1000);
    };

    test('a pairing code is used once, however often the page starts it', async () => {
        const pair = jest.fn(() => new Promise(() => {}));
        await load(answers({ '/api/devices/pair': pair }), {
            url: 'https://example.test/cinema?pair=123456',
            starts: 2,
        });
        expect(pair).toHaveBeenCalledTimes(1);
    });

    test('a screen on the bypass list never shows the card, also when the answer is slow', async () => {
        const slow = () =>
            new Promise(resolve => setTimeout(() => resolve({ bypass: true }), 3000));
        await load(answers({ '/api/devices/bypass-check': slow }));
        expect(card()).toBeNull();
        await jest.advanceTimersByTimeAsync(5000);
        expect(card()).toBeNull();
        expect(win.PosterramaDevice.bypass).toBe(true);
        expect(win.fetch.mock.calls.map(([u]) => u.split('?')[0])).toEqual([
            '/api/devices/bypass-check',
        ]);
    });

    describe('a screen on the bypass list that gets a pairing code', () => {
        const bypass = { '/api/devices/bypass-check': () => ({ bypass: true }) };

        test('is connected, and stays so', async () => {
            const pair = jest.fn(() => ({ deviceId: 'd9', secret: 's9' }));
            await load(answers({ ...bypass, '/api/devices/pair': pair }), {
                url: 'https://example.test/cinema?pair=123456',
            });
            expect(pair).toHaveBeenCalledTimes(1);
            expect(win.localStorage.getItem('posterrama.device.id')).toBe('d9');
            const kept = { ...win.localStorage };
            win.close();

            win = createWindow();
            for (const [key, value] of Object.entries(kept)) win.localStorage.setItem(key, value);
            win.fetch = answers({
                ...bypass,
                '/api/devices/check': () => ({ isRegistered: true, deviceId: 'd9' }),
            });
            win.eval(source);
            win.PosterramaDevice.init({});
            await jest.advanceTimersByTimeAsync(7000);
            expect(win.PosterramaDevice.bypass).toBeUndefined();
            expect(bodies('/api/devices/heartbeat').length).toBeGreaterThan(0);
        });

        test('is connected with the card when somebody asks for that', async () => {
            await load(
                answers({
                    ...bypass,
                    '/api/devices/pair': () => ({ deviceId: 'd9', secret: 's9' }),
                })
            );
            expect(card()).toBeNull();
            const done = win.PosterramaDevice.showSetup();
            expect(card()).not.toBeNull();
            win.document.getElementById('pr-pair-code').value = '123 456';
            win.document.getElementById('pr-do-pair').click();
            await jest.advanceTimersByTimeAsync(1000);
            await done;
            expect(card()).toBeNull();
            expect(win.localStorage.getItem('posterrama.device.id')).toBe('d9');
            expect(win.localStorage.getItem('posterrama.device.chosen')).toBe('yes');
        });

        test('one that was in the list before its address was exempted is left alone', async () => {
            win = createWindow();
            win.localStorage.setItem('posterrama.device.id', 'd1');
            win.localStorage.setItem('posterrama.device.secret', 's1');
            win.fetch = answers(bypass);
            win.eval(source);
            win.PosterramaDevice.init({});
            await jest.advanceTimersByTimeAsync(7000);
            expect(win.PosterramaDevice.bypass).toBe(true);
        });
    });

    test('a new screen waits for the server before it shows the card', async () => {
        let up = false;
        const fetch = answers();
        await load(
            jest.fn((...args) => (up ? fetch(...args) : Promise.reject(new TypeError('no server'))))
        );
        await jest.advanceTimersByTimeAsync(60000);
        expect(card()).toBeNull();
        up = true;
        await jest.advanceTimersByTimeAsync(31000);
        expect(card()).not.toBeNull();
    });
});

describe('the button to connect a screen after all', () => {
    const button = () => win.document.getElementById('pr-setup-btn');
    const card = () => win.document.getElementById('pr-welcome-overlay');
    beforeEach(async () => {
        win = createWindow();
        win.localStorage.setItem('posterrama-skip-device-setup', 'true');
        win.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }));
        win.eval(source);
        win.PosterramaDevice.init({});
        await jest.advanceTimersByTimeAsync(3000);
    });

    test('comes back when the page takes it away', async () => {
        button().remove();
        await jest.advanceTimersByTimeAsync(10);
        expect(button()).not.toBeNull();
    });

    test.each([
        ['a click', () => button().click()],
        ['a call', () => win.PosterramaDevice.showSetup()],
    ])('makes room for the card after %s, and is back without a connection', async (_, open) => {
        open();
        await jest.advanceTimersByTimeAsync(2000);
        expect(card()).not.toBeNull();
        expect(button()).toBeNull();
        win.document.getElementById('pr-skip-setup').click();
        await jest.advanceTimersByTimeAsync(2000);
        expect(card()).toBeNull();
        expect(win.document.querySelectorAll('#pr-setup-btn')).toHaveLength(1);
    });
});

describe('live connection', () => {
    let sockets;
    const closeLast = () => {
        const ws = sockets[sockets.length - 1];
        ws.readyState = 3;
        ws.onclose({});
    };
    const start = async () => {
        sockets = [];
        await startDevice({
            socket: class {
                static CONNECTING = 0;
                static OPEN = 1;
                constructor() {
                    this.readyState = 0;
                    sockets.push(this);
                }
                close() {}
                send() {}
            },
        });
        expect(sockets).toHaveLength(1);
    };

    test('keeps trying after an outage of any length, at most every 36 seconds', async () => {
        await start();
        for (let i = 0; i < 60; i++) {
            const before = sockets.length;
            closeLast();
            await jest.advanceTimersByTimeAsync(36000);
            expect(sockets).toHaveLength(before + 1);
        }
    });

    test.each([
        ['the network returns', () => win.dispatchEvent(new win.Event('online'))],
        [
            'the page is shown again',
            () => win.document.dispatchEvent(new win.Event('visibilitychange')),
        ],
    ])('connects at once when %s', async (_, happen) => {
        await start();
        Object.defineProperty(win.document, 'visibilityState', { value: 'visible' });
        for (let i = 0; i < 12; i++) {
            closeLast();
            await jest.advanceTimersByTimeAsync(36000);
        }
        closeLast();
        const before = sockets.length;
        happen();
        expect(sockets).toHaveLength(before + 1);
        // And not a second time by the timer that was running
        await jest.advanceTimersByTimeAsync(36000);
        expect(sockets).toHaveLength(before + 1);
    });
});

describe('what the admin asks of a connected screen', () => {
    let sockets;
    const HOUR = 3600000;
    const start = async () => {
        sockets = [];
        await startDevice({
            socket: class {
                static CONNECTING = 0;
                static OPEN = 1;
                constructor() {
                    this.readyState = 1;
                    this.sent = [];
                    sockets.push(this);
                }
                close() {}
                send(text) {
                    this.sent.push(JSON.parse(text));
                }
            },
        });
        sockets[0].onopen?.({});
        await jest.advanceTimersByTimeAsync(7000);
    };
    const hear = message => sockets.at(-1).onmessage({ data: JSON.stringify(message) });
    const beats = () => bodies('/api/devices/heartbeat').length;
    const hide = isHidden =>
        Object.defineProperty(win.document, 'hidden', { value: isHidden, configurable: true });

    test.each(['prev', 'next', 'pause', 'resume'])('%s is reported at once', async name => {
        await start();
        win.__posterramaPlayback = { [name]: jest.fn() };
        const before = beats();
        hear({ kind: 'command', type: `playback.${name}` });
        await jest.advanceTimersByTimeAsync(400);
        expect(win.__posterramaPlayback[name]).toHaveBeenCalledTimes(1);
        expect(beats()).toBe(before + 1);
    });

    test('a reload soon after another one is done later, not dropped', async () => {
        await start();
        win.Date = Date; // With the time of the test
        const last = () => Number(win.localStorage.getItem('pr_last_reload_ts'));
        const now = Date.now();
        win.localStorage.setItem('pr_last_reload_ts', String(now - 3000));
        win.PosterramaDevice.debugHandle({ type: 'core.mgmt.reload' });
        await jest.advanceTimersByTimeAsync(4000);
        expect(last()).toBe(now - 3000);
        await jest.advanceTimersByTimeAsync(1500);
        expect(last()).toBeGreaterThan(now);
    });

    test('a tab nobody sees leaves the connection to the one that took over', async () => {
        await start();
        hide(true);
        sockets[0].readyState = 3;
        sockets[0].onclose({ code: 4001, reason: 'Replaced' });
        await jest.advanceTimersByTimeAsync(HOUR);
        expect(sockets).toHaveLength(1);
        hide(false);
        Object.defineProperty(win.document, 'visibilityState', { value: 'visible' });
        win.document.dispatchEvent(new win.Event('visibilitychange'));
        expect(sockets).toHaveLength(2);
    });

    test('two tabs that are both seen do not take over all the time', async () => {
        await start();
        hide(false);
        sockets[0].readyState = 3;
        sockets[0].onclose({ code: 4001, reason: 'Replaced' });
        await jest.advanceTimersByTimeAsync(20000);
        expect(sockets).toHaveLength(1);
        await jest.advanceTimersByTimeAsync(20000);
        expect(sockets).toHaveLength(2);
    });

    test('a screen that was removed asks at once whether it still belongs', async () => {
        await start();
        const before = beats();
        sockets[0].readyState = 3;
        sockets[0].onclose({ code: 1008, reason: 'Device removed' });
        await jest.advanceTimersByTimeAsync(100);
        expect(beats()).toBe(before + 1);
    });
});

test('the live log leaves out the colours of the console', async () => {
    await startDevice();
    win.__posterramaRemoteLogSink('info', ['%cHello%c there', 'color: red', 'color: blue', 5]);
    win.__posterramaRemoteLogSink('info', ['100% plain', 'color: red']);
    expect(win.__posterramaRemoteLogHistory.map(one => one.message)).toEqual([
        'Hello there 5',
        '100% plain color: red',
    ]);
});

test('a pairing code can be typed as the admin shows it, with a space', async () => {
    win = createWindow();
    const sent = [];
    win.fetch = jest.fn(async (url, options) => {
        if (url === '/api/devices/pair') sent.push(JSON.parse(options.body).code);
        return { ok: true, status: 200, json: async () => ({}) };
    });
    win.eval(source);
    win.PosterramaDevice.init({});
    await jest.advanceTimersByTimeAsync(3000);
    const field = win.document.getElementById('pr-pair-code');
    expect(field.maxLength).toBeGreaterThanOrEqual(7);
    field.value = '123 456';
    win.document.getElementById('pr-do-pair').click();
    await jest.advanceTimersByTimeAsync(100);
    expect(sent).toEqual(['123456']);
});
