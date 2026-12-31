/** The hint to the displays that something else is playing */
const { createLookAgain } = require('../../lib/look-again');

const film = { playerId: 'kaleidescape:one', ratingKey: 'a', posterUrl: '/p', state: 'playing' };
let send, changed;
const sent = () => {
    jest.runAllTimers();
    const { length } = send.mock.calls;
    send.mockClear();
    return length;
};
beforeEach(() => {
    jest.useFakeTimers();
    changed = createLookAgain((send = jest.fn()));
});
afterEach(() => jest.useRealTimers());

test('for another film, another poster, a pause and the end; once for what comes together', () => {
    changed('players', []);
    expect(sent()).toBe(0);
    changed('players', [{ ...film, posterUrl: null }]);
    changed('players', [film]);
    expect(sent()).toBe(1);
    changed('players', [{ ...film, state: 'paused' }]);
    expect(sent()).toBe(1);
    changed('players', []);
    expect(sent()).toBe(1);
});

test('not for the time, and without saying what it is', () => {
    changed('players', [film]);
    jest.runAllTimers();
    expect(send).toHaveBeenCalledWith({ kind: 'now-playing' });
    send.mockClear();
    changed('players', [{ ...film, viewOffset: 5000 }]);
    changed('plex', []);
    expect(sent()).toBe(0);
});
