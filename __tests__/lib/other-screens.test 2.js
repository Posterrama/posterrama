/** What screens that are always to show different posters hear about each other */
const { EventEmitter } = require('events');
const { createOtherScreens, FORGET_AFTER_MS } = require('../../lib/other-screens');
const { startSyncTicker } = require('../../lib/sync-ticker');
const wsHub = require('../../utils/wsHub');

const MINUTE = 60 * 1000;
let now, sent, stored, screens;
const store = { getAll: async () => stored, deviceEvents: new EventEmitter() };
const say = (id, shows, more) =>
    screens.report(store, id, { apart: { shows, takes: 'cinema:', stays: false }, ...more });

beforeEach(() => {
    jest.useFakeTimers();
    now = 1000 * MINUTE;
    sent = [];
    stored = [];
    screens = createOtherScreens({
        wsHub: { isConnected: () => true, sendToDevice: (id, message) => sent.push([id, message]) },
        clock: () => now,
    });
});
afterEach(() => jest.useRealTimers());

test('a screen hears what the others show, now and just before, but not who they are', async () => {
    await say('hall', 'a');
    now += 1000;
    const answer = await say('kitchen', 'b');
    expect(answer).toMatchObject({ now, shows: 'b', since: now });
    expect(answer.screens).toEqual([expect.objectContaining({ shows: 'a', since: now - 1000 })]);
    expect(answer.screens[0].id).not.toBe(answer.me);
    expect(JSON.stringify(answer)).not.toMatch(/hall|kitchen/);

    now += 1000;
    await say('hall', 'c');
    expect((await say('kitchen', 'b')).screens).toEqual([
        expect.objectContaining({ shows: 'c', was: 'a', since: now }),
    ]);
});

test('the others hear a change at once, and nothing when there is none', async () => {
    await say('hall', 'a');
    await say('kitchen', 'b');
    jest.runOnlyPendingTimers();
    expect(sent.map(([id]) => id)).toEqual(['hall', 'kitchen']);
    expect(sent[0][1].kind).toBe('other-screens');
    expect(sent[0][1].payload.screens[0].shows).toBe('b');
    await say('hall', 'a');
    jest.runOnlyPendingTimers();
    expect(sent).toHaveLength(2);
});

test('a screen out of reach keeps its titles for an hour; one that is off or removed does not', async () => {
    await say('hall', 'a');
    const others = async () => (await say('kitchen', 'b')).screens;
    now += 5 * MINUTE;
    expect(await others()).toEqual([expect.objectContaining({ shows: 'a', gone: true })]);
    now += FORGET_AFTER_MS;
    expect(await others()).toEqual([]);

    await say('hall', 'a');
    expect(await say('hall', 'a', { poweredOff: true })).toBeNull();
    expect(await others()).toEqual([]);
    await say('hall', 'a');
    store.deviceEvents.emit('device:deleted', { id: 'hall' });
    expect(await others()).toEqual([]);
});

test('after a restart it is known at once what was on the screens', async () => {
    const lastSeenAt = new Date(now - MINUTE).toISOString();
    const apart = { shows: 'a', takes: 'cinema:', stays: true };
    stored = [
        { id: 'hall', lastSeenAt, currentState: { apart } },
        { id: 'dark', lastSeenAt, currentState: { apart, poweredOff: true } },
        { id: 'wall', lastSeenAt, currentState: { apart: null } },
        { id: 'never', lastSeenAt: null, currentState: {} },
    ];
    const { screens: others } = await say('kitchen', 'b');
    expect(others).toEqual([expect.objectContaining({ shows: 'a', stays: true })]);
});

test('a screen without this setting hears nothing', async () => {
    expect(await screens.report(store, 'hall', { apart: null })).toBeNull();
    expect(await screens.report(store, 'hall', null)).toBeNull();
    jest.runOnlyPendingTimers();
    expect(sent).toEqual([]);
});

describe('the shared moment', () => {
    afterEach(() => {
        clearInterval(global.__posterramaSyncTicker);
        delete global.__posterramaSyncTicker;
        jest.restoreAllMocks();
    });
    test.each([
        [undefined, [], true],
        [true, [], true],
        [false, [], false],
        ['different', [], false],
        ['different', [{ settings: { syncEnabled: true } }], true],
        [false, [{ settings: {} }, {}], false],
    ])('general choice %p with profiles %j: told is %p', async (syncEnabled, profiles, told) => {
        const broadcast = jest.spyOn(wsHub, 'broadcast').mockImplementation(() => 0);
        startSyncTicker({
            config: { syncEnabled, transitionIntervalSeconds: 10 },
            profilesStore: { getAll: async () => profiles },
        });
        await jest.advanceTimersByTimeAsync(20000);
        expect(broadcast.mock.calls.length > 0).toBe(told);
    });
});
