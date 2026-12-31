const { Readable } = require('stream');
const {
    buildServerImageRequest,
    buildDirectImageRequest,
    fetchImage,
} = require('../../routes/helpers/image-origin');

const plex = {
    type: 'plex',
    name: 'P',
    hostname: '192.168.1.10',
    port: 32400,
    token: 'plex-secret',
};
const jellyfin = {
    type: 'jellyfin',
    name: 'J',
    hostname: 'https://media.example/jelly',
    port: 8920,
    token: 'jf-secret',
};
const servers = [plex, jellyfin];
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20)]);

const reply = (status, headers, body = JPEG) => ({
    status,
    ok: status >= 200 && status < 300,
    headers: { get: name => headers[name.toLowerCase()] ?? null },
    body: Readable.from([body]),
});

describe('image requests by server name', () => {
    test('send the credential in a header, never in the URL', () => {
        const request = buildServerImageRequest(plex, '/library/metadata/1/thumb/2');
        expect(request.url).toBe('http://192.168.1.10:32400/library/metadata/1/thumb/2');
        expect(request.headers).toEqual({ 'X-Plex-Token': 'plex-secret' });
    });

    test('keep https, a custom port and a base path', () => {
        const { url } = buildServerImageRequest(jellyfin, '/Items/abc/Images/Primary');
        expect(url).toMatch(/^https:\/\/media\.example:8920\/jelly\/Items\/abc\/Images\/Primary\?/);
        const again = buildServerImageRequest(jellyfin, '/jelly/Items/abc/Images/Primary');
        expect(again.url).toBe(url);
        // Jellyfin 12 and Emby each want their own header
        expect(again.headers).toEqual({
            Authorization: 'MediaBrowser Token="jf-secret"',
            'X-Emby-Token': 'jf-secret',
        });
    });

    test.each([
        '@evil.example/library/metadata/1/thumb',
        '//evil.example/library/metadata/1/thumb',
        '/\\evil.example/library/metadata/1/thumb',
        '/library/metadata/../../identity',
        '/library/sections/1/refresh',
        '/library/metadata/1/refresh',
        '/:/scrobble',
        // Plex carries out what the parameter "url" says, with the rights of the owner
        '/photo/:/transcode?width=1&height=1&url=%2Flibrary%2Fsections%2F1%2Frefresh',
        '/photo/:/transcode?width=1&height=1&url=%2F%3A%2Fscrobble%3Fkey%3D1',
        '/photo/:/transcode?url=http%3A%2F%2F127.0.0.1%3A32400%2Fidentity',
        '/photo/:/transcode?url=http%3A%2F%2Fevil.example%2Fa.jpg',
        '/photo/:/transcode?url=%2F%2Fevil.example%2Fa.jpg',
        '/photo/:/transcode?url=%2Flibrary%2Fmetadata%2F1%2Fthumb%2F2&URL=%2Fidentity',
        '/photo/:/transcode?url=%2Fphoto%2F%3A%2Ftranscode%3Furl%3D%252Fidentity',
        '/photo/:/transcode?url=%2Flibrary%2Fmetadata%2F..%2F..%2Fidentity',
        '/photo/:/transcode?url=file%3A%2F%2F%2Fetc%2Fpasswd',
        '/library/metadata/1/file?url=http%3A%2F%2F192.168.1.1%2F',
        '/library/metadata/1%2Frefresh',
        '/library/metadata/1%2F..%2F..%2Fsections%2F1%2Frefresh',
    ])('refuse %s', imagePath => {
        expect(() =>
            buildDirectImageRequest(`http://192.168.1.10:32400${imagePath}`, servers)
        ).toThrow(expect.objectContaining({ reason: 'blocked' }));
        expect(() => buildServerImageRequest(plex, imagePath)).toThrow(
            expect.objectContaining({ reason: 'blocked' })
        );
    });
});

test.each([
    '/library/metadata/1/thumb/2?X=1',
    '/library/metadata/1/file?url=upload%3A%2F%2Fposters%2Fabc',
    '/library/metadata/1/file?url=metadata%3A%2F%2Fposters%2Fabc',
    '/photo/:/transcode?width=200&height=300&url=%2Flibrary%2Fmetadata%2F1%2Fthumb%2F2',
    '/photo/:/transcode?width=200&url=https%3A%2F%2Fmetadata-static.plex.tv%2Fa.jpg',
    '/playlists/3/composite/4',
])('Plex picture %s', imagePath => {
    expect(buildServerImageRequest(plex, imagePath).url).toContain('192.168.1.10:32400/');
});

describe('image sizes', () => {
    const query = (server, imagePath, size) =>
        Object.fromEntries(
            new URL(buildServerImageRequest(server, imagePath, size).url).searchParams
        );

    test('Plex covers a 2:3 poster unless a height is given', () => {
        const image = '/library/metadata/1/thumb/2';
        expect(query(plex, image, { width: 240 })).toMatchObject({ width: '240', height: '360' });
        expect(query(plex, image, { width: 240, height: 240 })).toMatchObject({
            width: '240',
            height: '240',
        });
    });

    test('Jellyfin gets a width that covers the height of a 16:9 background', () => {
        const width = size => query(jellyfin, '/Items/abc/Images/Backdrop', size).maxWidth;
        expect(width({ width: 240 })).toBe('240');
        expect(width({ width: 240, height: 240 })).toBe('240');
        expect(width({ width: 1920, height: 1080 })).toBe('1920');
        expect(width({ width: 1080, height: 1920 })).toBe('3413');
    });
});

describe('direct image URLs', () => {
    test.each([
        'https://artworks.thetvdb.com/banners/a.jpg',
        'https://media.example:8920/jelly/Items/abc/Images/Primary',
        'http://192.168.1.10:32400/library/metadata/1/thumb/2',
    ])('allow %s', url => {
        expect(buildDirectImageRequest(url, servers).headers).toEqual({});
    });

    test.each([
        'http://127.0.0.1:4000/api/admin/config',
        'http://169.254.169.254/latest/meta-data',
        'http://192.168.1.10:8080/library/metadata/1/thumb/2',
        'http://192.168.1.10:32400/library/sections/1/refresh',
        'https://artworks.thetvdb.com.evil.example/a.jpg',
        'https://artworks.thetvdb.com:8443/a.jpg',
        'https://user:pass@artworks.thetvdb.com/a.jpg',
        // Asks for money as soon as a program earns anything, so nothing may be asked there
        'https://image.tmdb.org/t/p/original/a.jpg',
        'file:///etc/passwd',
    ])('refuse %s', url => {
        expect(() => buildDirectImageRequest(url, servers)).toThrow(
            expect.objectContaining({ reason: 'blocked' })
        );
    });
});

describe('fetching', () => {
    const start = () => buildServerImageRequest(plex, '/library/metadata/1/thumb/2');

    test('returns the image with the type of its content', async () => {
        const fetch = jest.fn().mockResolvedValue(reply(200, { 'content-type': 'text/html' }));
        const image = await fetchImage(start(), { servers, timeoutMs: 1000, fetch });
        expect(image.contentType).toBe('image/jpeg');
    });

    test.each([
        ['text/html', '<html><script>alert(1)</script></html>'],
        ['image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg"></svg>'],
    ])('refuses %s', async (type, body) => {
        const fetch = jest
            .fn()
            .mockResolvedValue(reply(200, { 'content-type': type }, Buffer.from(body)));
        await expect(
            fetchImage(start(), { servers, timeoutMs: 1000, fetch })
        ).rejects.toMatchObject({
            reason: 'invalidContent',
        });
    });

    test('does not follow a redirect to a place it may not reach', async () => {
        const fetch = jest
            .fn()
            .mockResolvedValue(reply(302, { location: 'http://169.254.169.254/x.jpg' }));
        await expect(
            fetchImage(start(), { servers, timeoutMs: 1000, fetch })
        ).rejects.toMatchObject({
            reason: 'blocked',
        });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    test('does not take the credential along to another host', async () => {
        const fetch = jest
            .fn()
            .mockResolvedValueOnce(
                reply(302, { location: 'https://metadata-static.plex.tv/a.jpg' })
            )
            .mockResolvedValueOnce(reply(200, { 'content-type': 'image/jpeg' }));
        await fetchImage(start(), { servers, timeoutMs: 1000, fetch });
        expect(fetch.mock.calls[1][1].headers).toEqual({});
    });

    test('refuses an image that was cut off', async () => {
        const fetch = jest
            .fn()
            .mockResolvedValue(
                reply(200, { 'content-type': 'image/jpeg', 'content-length': '999' })
            );
        await expect(fetchImage(start(), { servers, timeoutMs: 1000, fetch })).rejects.toThrow(
            /Incomplete image/
        );
    });
});
