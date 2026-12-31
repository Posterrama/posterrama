/**
 * What a screen tells about itself: anybody at home can add a screen, and the owner looks at it.
 */
const { readReport } = require('../../lib/screen-report');
const of = status => readReport({ status }).status;

test('what a real screen sends is kept as it is', () => {
    const status = {
        screen: { w: 1080, h: 1920, dpr: 2 },
        mode: 'cinema',
        paused: false,
        mediaId: 'plex-Home-12',
        pinned: true,
        pinMediaId: 'plex-Home-12',
        poweredOff: false,
        offUntil: 1798700000000,
        inFront: 'Film night',
        apart: { shows: 'abc', takes: null, stays: true },
        title: 'The Glass Harbour',
        year: 2024,
        rating: 7.4,
        posterUrl: '/image?server=Home&path=%2Flibrary%2Fmetadata%2F1%2Fthumb%2F2',
        backgroundUrl: '/local-posterpack?zip=complete%2Fa.zip&entry=background',
        thumbnailUrl: '/local-media/posters/a%20b.jpg',
        runtime: 7200000,
        genres: ['Drama', 'Mystery'],
        overview: 'A harbour.',
        tagline: null,
        contentRating: 'PG-13',
    };
    const report = readReport({
        deviceId: 'x',
        secret: 'y',
        userAgent: 'TV',
        hardwareId: 'hw',
        status,
    });
    expect(report).toEqual({
        status,
        clientInfo: { userAgent: 'TV', screen: status.screen, mode: 'cinema' },
        hardwareId: 'hw',
    });
});

test('the way of earlier versions: size and mode beside the status', () => {
    const screen = { w: 800, h: 480, dpr: 1 };
    expect(readReport({ screen, mode: 'wallart' })).toEqual({
        status: null,
        clientInfo: { screen, mode: 'wallart' },
    });
});

test('null takes something back, what was not said stays away', () => {
    expect(of({ title: null, pinMediaId: '', posterUrl: null })).toEqual({
        title: null,
        pinMediaId: '',
        posterUrl: null,
    });
});

test.each([
    '/admin/logout',
    '/api/admin/config',
    '//elsewhere.example/a.jpg',
    '/\\elsewhere.example/a.jpg',
    '/local-media/../admin/logout',
    '/local-media/%2e%2e/admin/logout',
    '/local-media/..\\admin',
    '/image',
    'image?path=/a',
    'https://elsewhere.example/a.jpg',
    'http://192.168.1.1/reboot',
    'javascript:alert(1)',
    'data:image/svg+xml,<svg/>',
    ' /admin/logout',
    '/image?a=' + 'x'.repeat(5000),
    { toString: () => '/image?' },
    ['/image?'],
    7,
    true,
])('%s is no picture', posterUrl => {
    expect(of({ posterUrl, backgroundUrl: posterUrl, thumbnailUrl: posterUrl })).toEqual({
        posterUrl: null,
        backgroundUrl: null,
        thumbnailUrl: null,
    });
});

test('nothing else than what is known, and nothing without end', () => {
    const long = 'x'.repeat(100000);
    const status = of({
        title: long,
        overview: long,
        inFront: long,
        mediaId: long,
        genres: Array(5000).fill(long),
        apart: { shows: long, more: long },
        screen: { w: 1, h: 2, dpr: long, more: long },
        something: long,
        ['__proto__']: { polluted: true },
    });
    expect(JSON.stringify(status).length).toBeLessThan(5000);
    expect(status.something).toBeUndefined();
    expect(status.screen).toEqual({ w: 1, h: 2 });
    expect({}.polluted).toBeUndefined();
});

test.each([
    [{ title: { a: 1 } }],
    [{ mode: 'admin' }],
    [{ mode: { toString: 1 } }],
    [{ paused: 'yes' }],
    [{ screen: 'big' }],
    [{ screen: { w: 'a', h: 1 } }],
    [{ year: NaN }],
    [{ apart: 'x' }],
])('of another kind: %j', status => expect(of(status)).toEqual({}));

test.each([[[]], ['text'], [7], [true]])('status %j', status => expect(of(status)).toBeNull());

test('who it is, only as text', () => {
    expect(readReport({ userAgent: { a: 1 }, hardwareId: ['x'], status: {} })).toEqual({
        status: {},
        clientInfo: {},
    });
    expect(readReport({ userAgent: 'x'.repeat(9999) }).clientInfo.userAgent).toHaveLength(400);
});
