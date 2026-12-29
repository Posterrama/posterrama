/** The public page passes files on from the main server; a visitor who leaves must not keep them open */
const http = require('http');
const path = require('path');
jest.mock('../../utils/logger', () => ({
    info: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
}));
const logger = require('../../utils/logger');
const { startSiteServer } = require('../../lib/site-server');
const { freePort } = require('../../test-support/runningServer');

let main, site;
afterEach(async () => {
    for (const server of [main, site]) {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
});

test('the request to the main server ends with the visitor', async () => {
    let ended;
    const upstreamEnded = new Promise(resolve => (ended = resolve));
    main = http.createServer((req, res) => {
        res.on('close', () => ended(res.writableFinished));
        // A film: more than fits in the buffers on the way
        const send = () => {
            while (!res.destroyed && res.write(Buffer.alloc(65536)));
            res.once('drain', send);
        };
        send();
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

    await new Promise((resolve, reject) => {
        const visitor = http.get(
            { host: '127.0.0.1', port, path: '/local-media/trailer.mp4', agent: false },
            answer => answer.once('data', () => resolve(visitor.destroy()))
        );
        visitor.on('error', reject);
    });

    expect(await upstreamEnded).toBe(false);
    expect(logger.error).not.toHaveBeenCalled();
}, 10000);
