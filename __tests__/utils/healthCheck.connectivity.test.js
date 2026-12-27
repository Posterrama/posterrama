/**
 * Plex/Jellyfin connectivity checks: result cache after a config change, https and base path.
 */
const fs = require('fs');

describe('healthCheck connectivity', () => {
    const nodeEnv = process.env.NODE_ENV;
    let health;
    let mediaServers;
    let requests;

    const fakeRequest = protocol => (options, onResponse) => {
        requests.push({ protocol, ...options });
        setImmediate(() => onResponse({ statusCode: 200 }));
        return { on: () => {}, end: () => {}, destroy: () => {} };
    };

    beforeEach(() => {
        jest.resetModules();
        jest.doMock('../../utils/logger', () => ({
            error: jest.fn(),
            info: jest.fn(),
            warn: jest.fn(),
            debug: jest.fn(),
        }));
        jest.doMock('../../utils/deviceStore', () => ({ getAll: async () => [] }));
        jest.doMock('../../server', () => ({})); // use the plain HTTP check
        process.env.NODE_ENV = 'development'; // the result cache is off in tests
        health = require('../../utils/healthCheck');
        requests = [];
        jest.spyOn(require('http'), 'request').mockImplementation(fakeRequest('http'));
        jest.spyOn(require('https'), 'request').mockImplementation(fakeRequest('https'));
        const readFile = fs.promises.readFile;
        jest.spyOn(fs.promises, 'readFile').mockImplementation(async (file, ...rest) =>
            String(file).endsWith('config.json')
                ? JSON.stringify({ mediaServers })
                : readFile(file, ...rest)
        );
    });

    afterEach(() => {
        process.env.NODE_ENV = nodeEnv;
        jest.dontMock('../../server');
        jest.dontMock('../../utils/deviceStore');
        jest.dontMock('../../utils/logger');
    });

    test('a changed or disabled Plex server does not keep its old result', async () => {
        const server = { type: 'plex', name: 'P', enabled: true, hostname: 'plex.test' };
        mediaServers = [server];
        expect((await health.checkPlexConnectivity()).details.servers).toHaveLength(1);
        await health.checkPlexConnectivity();
        expect(requests).toHaveLength(1); // cached

        mediaServers = [{ ...server, port: 32401 }];
        await health.checkPlexConnectivity();
        expect(requests).toHaveLength(2);

        mediaServers = [{ ...server, enabled: false }];
        expect((await health.checkPlexConnectivity()).details.servers).toEqual([]);
    });

    test.each([
        [{ hostname: 'jf.test', port: 8920 }, 'https', 'jf.test', '/'],
        [{ hostname: 'jf.test' }, 'http', 'jf.test', '/'],
        [{ hostname: 'https://jf.test/media', port: 9000 }, 'https', 'jf.test', '/media'],
    ])('Jellyfin %j is checked over %s', async (server, protocol, hostname, path) => {
        mediaServers = [{ type: 'jellyfin', name: 'J', enabled: true, ...server }];
        const result = await health.checkJellyfinConnectivity();
        expect(result.status).toBe('ok');
        expect(requests).toEqual([expect.objectContaining({ protocol, hostname, path })]);
    });
});
