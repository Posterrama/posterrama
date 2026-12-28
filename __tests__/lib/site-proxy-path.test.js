const { mainAppAddress } = require('../../lib/site-proxy-path');

const address = path => mainAppAddress(path, 'http://localhost:4000');

test.each([
    ['/get-config', '/get-config'],
    ['/get-media?source=plex&x=../..', '/get-media?source=plex&x=../..'],
    [
        '/image?url=http%3A%2F%2Fmade-up.test%2F..%2Fa',
        '/image?url=http%3A%2F%2Fmade-up.test%2F..%2Fa',
    ],
    ['/local-media/movies/a%20b...%20%231%3F.jpg', '/local-media/movies/a%20b...%20%231%3F.jpg'],
    ['/local-media/100%25.jpg', '/local-media/100%25.jpg'],
    ['/local-media/..hidden/x..jpg', '/local-media/..hidden/x..jpg'],
    ['//made-up.test/get-config', '//made-up.test/get-config'],
])('%s is passed on as it is', (path, expected) => {
    expect(address(path)).toBe(`http://localhost:4000${expected}`);
});

test.each([
    '/a/..',
    '/a/../b',
    '/a/.',
    '/a/%2e%2e/b',
    '/a/.%2E%2fb',
    '/a%2f..%2fb',
    '/a/..%5cb',
    '/a/%252e%252e%252fb',
    '/a/%2525252525252e',
    '/a/%zz',
    'http://made-up.test/get-config',
])('%s is refused', path => {
    expect(address(path)).toBeNull();
});
