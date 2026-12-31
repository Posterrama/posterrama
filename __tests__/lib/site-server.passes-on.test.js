/** What the public page needs from the main server, and nothing of the admin */
const http = require('http');
const path = require('path');
jest.mock('../../utils/logger', () => ({
    info: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
}));
const { startSiteServer } = require('../../lib/site-server');
const { freePort } = require('../../test-support/runningServer');

let main, site, base;
const asked = [];
beforeAll(async () => {
    main = http.createServer((req, res) => {
        asked.push([req.url, req.headers.range]);
        res.end('from the main server');
    });
    await new Promise(resolve => main.listen(0, resolve));
    const port = await freePort();
    const runningServers = [];
    startSiteServer({
        config: { siteServer: { enabled: true, port } },
        port: main.address().port,
        publicDir: path.join(__dirname, '../../public'),
        isDebug: false,
        runningServers,
    });
    [site] = runningServers;
    if (!site.listening) await new Promise(resolve => site.once('listening', resolve));
    base = `http://127.0.0.1:${port}`;
});
afterAll(async () => {
    for (const server of [main, site]) {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
});

test.each([
    '/trailer?key=plex-Home-1',
    '/local-folderpack?dir=motion/One&entry=motion',
    '/local-posterpack?zip=a.zip&entry=trailer',
    '/api/qr?text=hello',
])('%s', async url => {
    const response = await fetch(base + url, { headers: { Range: 'bytes=0-99' } });
    expect(await response.text()).toBe('from the main server');
    expect(asked.pop()).toEqual([url, 'bytes=0-99']);
});

test.each(['/api/devices', '/api/admin/config', '/admin', '/metrics'])(
    '%s stays at home',
    async url => {
        const before = asked.length;
        await fetch(base + url, { redirect: 'manual' });
        expect(asked).toHaveLength(before);
    }
);
