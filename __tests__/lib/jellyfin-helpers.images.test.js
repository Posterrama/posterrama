/**
 * Image URLs of Jellyfin items must not expose the server address or API key, and the client
 * must honour https and per-server certificate settings.
 */
const mockTestConnection = jest.fn();
jest.mock('../../utils/jellyfin-http-client', () => {
    const { JellyfinHttpClient, ...rest } = jest.requireActual('../../utils/jellyfin-http-client');
    class TestClient extends JellyfinHttpClient {
        testConnection() {
            return mockTestConnection(this);
        }
    }
    return { ...rest, JellyfinHttpClient: TestClient };
});

const helpers = require('../../lib/jellyfin-helpers');

const API_KEY = 'very-secret-api-key';
const server = {
    name: 'Living & dining',
    hostname: 'media.example.test',
    port: 8096,
    apiKey: API_KEY,
};
const imageOf = url => {
    const parsed = new URL(url, 'http://posterrama');
    return {
        pathname: parsed.pathname,
        server: parsed.searchParams.get('server'),
        path: parsed.searchParams.get('path'),
        params: [...parsed.searchParams.keys()],
    };
};

test.each([
    [97, 'fresh'],
    [60, 'fresh'],
    [59, 'rotten'],
])('a critic score of %i is %s, and never called certified', async (CriticRating, icon) => {
    const film = { Id: 'abc', Name: 'Film', Type: 'Movie', ImageTags: { Primary: 'p1' } };
    const { rottenTomatoes } = await helpers.processJellyfinItem(
        { ...film, CriticRating },
        server,
        await helpers.createJellyfinClient(server)
    );
    expect(rottenTomatoes).toMatchObject({ score: CriticRating, icon });
    expect(rottenTomatoes.certified).toBeUndefined();
});

describe('Jellyfin image URLs', () => {
    const item = {
        Id: 'abc',
        Name: 'Film',
        Type: 'Movie',
        ImageTags: { Primary: 'p1', Logo: 'l1', Art: 'a1' },
        BackdropImageTags: ['b0', 'b1'],
        People: [{ Name: 'Actor', Type: 'Actor', Id: 'person', PrimaryImageTag: 'p' }],
    };

    beforeEach(() => {
        helpers.invalidateJellyfinClient();
        mockTestConnection.mockReset().mockResolvedValue({});
    });

    test('go through the proxy by server name, without key or address', async () => {
        const client = await helpers.getJellyfinClient(server);
        const processed = await helpers.processJellyfinItem(item, server, client);

        const json = JSON.stringify(processed);
        expect(json).not.toContain(API_KEY);
        expect(json).not.toContain('api_key');
        expect(json).not.toContain(server.hostname);
        expect(processed).not.toHaveProperty('originalData');

        expect(imageOf(processed.posterUrl)).toEqual({
            pathname: '/image',
            server: server.name,
            path: '/Items/abc/Images/Primary?tag=p1',
            params: ['server', 'path'],
        });
        expect(imageOf(processed.cast[0].thumbUrl).path).toBe('/Items/person/Images/Primary?tag=p');
    });

    test('every fanart image is a different backdrop', async () => {
        const client = await helpers.getJellyfinClient(server);
        const processed = await helpers.processJellyfinItem(item, server, client);

        expect(processed.fanart.map(url => imageOf(url).path)).toEqual([
            '/Items/abc/Images/Backdrop?tag=b0',
            '/Items/abc/Images/Backdrop/1?tag=b1',
        ]);
    });

    test('include a base path that was detected, but not one the proxy knows from the config', async () => {
        mockTestConnection
            .mockRejectedValueOnce(new Error('Request failed with status code 404'))
            .mockResolvedValue({});
        const detected = await helpers.getJellyfinClient(server);
        const url = helpers.jellyfinImageUrl(server, detected, 'abc', 'Primary');
        expect(imageOf(url).path).toBe('/jellyfin/Items/abc/Images/Primary');

        const configuredServer = { ...server, name: 'B', hostname: 'media.example.test/media' };
        const configured = await helpers.getJellyfinClient(configuredServer);
        expect(configured.baseUrl).toBe('http://media.example.test:8096/media');
        expect(
            imageOf(helpers.jellyfinImageUrl(configuredServer, configured, 'abc', 'Primary')).path
        ).toBe('/Items/abc/Images/Primary');
    });
});

describe('Jellyfin connection', () => {
    beforeEach(() => {
        helpers.invalidateJellyfinClient();
        mockTestConnection.mockReset().mockResolvedValue({});
    });

    test.each([
        ['https://media.test', 9443, 'https://media.test:9443'],
        ['media.test', 9443, 'http://media.test:9443'],
        ['media.test', 8920, 'https://media.test:8920'],
        ['http://media.test', 443, 'https://media.test:443'],
    ])('%s on port %i uses %s', async (hostname, port, baseUrl) => {
        const client = await helpers.getJellyfinClient({ ...server, hostname, port });
        expect(client.baseUrl).toBe(baseUrl);
    });

    test('insecureHttps of the server is honoured', async () => {
        const strict = await helpers.getJellyfinClient(server);
        const relaxed = await helpers.getJellyfinClient({ ...server, insecureHttps: true });
        expect([strict.insecure, relaxed.insecure]).toEqual([false, true]);
    });
});
