const { qualityFromSize } = require('../../utils/video-quality');

test.each([
    [720, 480, 'SD'],
    [1024, 576, 'SD'],
    [1280, 534, '720p'],
    [1280, 720, '720p'],
    [960, 720, '720p'],
    [1920, 800, '1080p'],
    [1920, 1080, '1080p'],
    [1440, 1080, '1080p'],
    [2560, 1440, '1080p'],
    [3840, 1600, '4K'],
    [3840, 2160, '4K'],
    [undefined, 1080, '1080p'],
    [undefined, undefined, null],
])('%s x %s is %s', (width, height, label) => {
    expect(qualityFromSize(width, height)).toBe(label);
});
