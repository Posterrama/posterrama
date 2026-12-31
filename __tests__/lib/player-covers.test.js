/** Which addresses a Kaleidescape may name for a cover */
const { coverAddress } = require('../../lib/player-covers');
const { imageUrl } = require('../../lib/playing-images');
const { deviceServers } = require('../../lib/players');
const { buildServerImageRequest, fetchImage } = require('../../routes/helpers/image-origin');

const device = { id: 'one', type: 'kaleidescape', enabled: true, hostname: '192.168.1.40' };
const [player, other] = deviceServers({
    players: { devices: [device, { ...device, id: 'two', hostname: '192.168.1.41' }] },
});
const COVER = 'http://192.168.1.40/panelcoverart/1a2b/s_large/0123456789.jpg';
const pathOf = url => String(new URL(url, 'http://screen').searchParams.get('path'));

test.each([
    COVER,
    'http://192.168.1.40:8080/panelcoverart/a/b.jpg',
    // The server of the system, that keeps the films
    'http://192.168.1.50/panelcoverart/a/b.png',
    'http://10.0.0.7/panelcoverart/a/b.jpeg',
    'http://172.20.1.2/panelcoverart/a/b.jpg',
])('may: %s', address => expect(coverAddress(player, address)).toBe(address));

test.each([
    'https://192.168.1.40/panelcoverart/a/b.jpg',
    'http://192.168.1.50:8080/panelcoverart/a/b.jpg',
    'http://127.0.0.1/panelcoverart/a/b.jpg',
    'http://localhost/panelcoverart/a/b.jpg',
    'http://2130706433/panelcoverart/a/b.jpg',
    'http://169.254.169.254/panelcoverart/a/b.jpg',
    'http://172.32.0.1/panelcoverart/a/b.jpg',
    'http://93.184.216.34/panelcoverart/a/b.jpg',
    'http://films.example/panelcoverart/a/b.jpg',
    'http://[::1]/panelcoverart/a/b.jpg',
    'http://user:secret@192.168.1.40/panelcoverart/a/b.jpg',
    'http://192.168.1.40@films.example/panelcoverart/a/b.jpg',
    'http://192.168.1.40/admin.jpg',
    'http://192.168.1.40/panelcoverart/../admin.jpg',
    'http://192.168.1.40/panelcoverart/%2e%2e/admin.jpg',
    'http://192.168.1.40\\panelcoverart/a/b.jpg',
    'http://192.168.1.40/panelcoverart/a/b.jpg?run=1',
    'http://192.168.1.40/panelcoverart/a/b.jpg#x',
    'http://192.168.1.40/panelcoverart/a/b.svg',
    'http://192.168.1.40/panelcoverart/a',
    'file:///panelcoverart/a/b.jpg',
    '/panelcoverart/a/b.jpg',
    '',
    undefined,
    ['http://192.168.1.40/panelcoverart/a/b.jpg'],
])('may not: %s', address => expect(coverAddress(player, address)).toBeNull());

describe('through the image route', () => {
    test('a cover that the player named, without a login', () => {
        const path = pathOf(imageUrl(player, COVER));
        expect(path).not.toContain('192');
        expect(buildServerImageRequest(player, path)).toEqual({
            url: COVER,
            headers: {},
            insecure: false,
            stays: true,
        });
        // The number belongs to one player
        expect(() => buildServerImageRequest(other, path)).toThrow(
            expect.objectContaining({ reason: 'blocked' })
        );
    });

    test.each([
        COVER,
        '/panelcoverart/a/b.jpg',
        '/playing/0123456789abcdef0123456789abcdef',
        pathOf(imageUrl(player, 'http://192.168.1.1/admin')),
    ])('not %s', path => {
        expect(() => buildServerImageRequest(player, path)).toThrow(
            expect.objectContaining({ reason: 'blocked' })
        );
    });

    test('it does not go along to another address, and takes nothing but a picture', async () => {
        const request = buildServerImageRequest(player, pathOf(imageUrl(player, COVER)));
        const answer = (status, headers) => ({
            status,
            ok: status === 200,
            headers: { get: name => headers[name.toLowerCase()] ?? null },
            body: require('stream').Readable.from([Buffer.from('<html></html>')]),
        });
        const ask = given =>
            fetchImage(request, {
                servers: [player],
                timeoutMs: 1000,
                fetch: jest.fn().mockResolvedValue(given),
            });
        await expect(ask(answer(302, { location: COVER }))).rejects.toMatchObject({
            reason: 'httpError',
        });
        await expect(ask(answer(200, { 'content-type': 'text/html' }))).rejects.toMatchObject({
            reason: 'invalidContent',
        });
    });
});
