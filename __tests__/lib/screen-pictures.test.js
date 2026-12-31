const { createScreenPictures } = require('../../lib/screen-pictures');

const PICTURE = {
    w: 1920,
    h: 1080,
    turn: 0,
    html: '<html></html>',
    paint: ['', 'data:image/webp;base64,AA'],
};
const hub = isThere => ({ sendCommand: jest.fn(() => isThere) });

test('who asks gets the picture, and two who ask together make the screen do it once', async () => {
    const wire = hub(true);
    const pictures = createScreenPictures(wire);
    const both = [pictures.ask('a'), pictures.ask('a')];
    expect(wire.sendCommand).toHaveBeenCalledTimes(1);
    expect(wire.sendCommand).toHaveBeenCalledWith('a', {
        type: 'core.mgmt.picture',
        payload: { v: expect.stringMatching(/^\w+$/) },
    });
    expect(pictures.give('a', { ...PICTURE, more: 'x' })).toBe(true);
    const whole = { ...PICTURE, moves: [], films: [], worked: 0 };
    expect(await Promise.all(both)).toEqual([whole, whole]);
    // It is not kept
    expect(pictures.isAsked('a')).toBe(false);
    expect(pictures.give('a', PICTURE)).toBe(false);
});

test('a screen that is away or does not answer gives nothing', async () => {
    expect(await createScreenPictures(hub(false)).ask('a')).toBeNull();
    const pictures = createScreenPictures(hub(true), { wait: 5 });
    expect(await pictures.ask('a')).toBeNull();
    expect(pictures.isAsked('a')).toBe(false);
});

test.each([
    ['nothing', undefined],
    ['no text', { ...PICTURE, html: 1 }],
    ['a strange size', { ...PICTURE, w: -1 }],
    ['a strange turn', { ...PICTURE, turn: 9 }],
    ['an address instead of a picture', { ...PICTURE, paint: ['https://example.com/x.png'] }],
])('refuses %s, and goes on waiting', (_what, picture) => {
    const pictures = createScreenPictures(hub(true), { wait: 50 });
    pictures.ask('a');
    expect(pictures.give('a', picture)).toBe(false);
    expect(pictures.isAsked('a')).toBe(true);
});
