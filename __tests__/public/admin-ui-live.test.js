/**
 * The live events of the admin: a page hears again what changes after Posterrama was away.
 */
const { openAdmin, closeAdmin } = require('../../test-support/admin-page');

let made, heard;
class Source {
    constructor() {
        this.handlers = {};
        this.readyState = 0;
        made.push(this);
    }
    addEventListener(name, handler) {
        this.handlers[name] = handler;
    }
    close() {
        this.readyState = 2;
    }
}
const last = () => made.at(-1);

beforeEach(() => {
    jest.resetModules();
    made = [];
    const load = openAdmin();
    window.EventSource = global.EventSource = /** @type {any} */ (Source);
    heard = jest.fn();
    jest.useFakeTimers();
    load('api').on('config-updated', heard);
    last().handlers.open();
});
afterEach(() => {
    jest.useRealTimers();
    delete global.EventSource;
    closeAdmin();
});

test('it connects again when a proxy answered while Posterrama restarted', () => {
    expect(heard).not.toHaveBeenCalled();
    // What a browser does after a 502
    last().readyState = 2;
    last().handlers.error();
    jest.advanceTimersByTime(6000);
    expect(made).toHaveLength(2);
    last().handlers.open();
    expect(heard).toHaveBeenCalledTimes(1);
    last().handlers['config-updated']({ data: '{"kind":"new"}' });
    expect(heard).toHaveBeenLastCalledWith({ kind: 'new' });
});

test('a browser that tries again by itself is left to it, and what was missed is asked', () => {
    last().handlers.error();
    jest.advanceTimersByTime(6000);
    expect(made).toHaveLength(1);
    last().handlers.open();
    expect(heard).toHaveBeenCalledTimes(1);
});
