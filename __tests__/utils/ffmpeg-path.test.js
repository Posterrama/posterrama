const path = require('path');
const pkg = require('../../package.json');
const lock = require('../../package-lock.json').packages;

const pathWith = own => {
    jest.resetModules();
    jest.doMock('ffmpeg-static', own, { virtual: true });
    return require('../../utils/ffmpeg-path').ffmpegPath();
};
afterEach(() => jest.dontMock('ffmpeg-static'));

test('the ffmpeg that came with the packages', () => {
    expect(pathWith(() => __filename)).toBe(__filename);
});

test.each([
    ['its download failed', () => path.join(__dirname, 'not-here')],
    ['it is not made for this machine', () => null],
    [
        'the package is not there',
        () => {
            throw new Error('Cannot find module');
        },
    ],
])('that of the machine when %s', (_, own) => {
    expect(pathWith(own)).toBe('ffmpeg');
});

test('an update does not take it away, and an installation does not stop on it', () => {
    // Without packages for development, an update leaves out only those
    expect(pkg.optionalDependencies).toHaveProperty('ffmpeg-static');
    expect(lock[''].optionalDependencies).toEqual(pkg.optionalDependencies);
    expect(lock['node_modules/ffmpeg-static'].optional).toBe(true);
    expect(lock['node_modules/ffmpeg-static'].dev).toBeUndefined();
});
