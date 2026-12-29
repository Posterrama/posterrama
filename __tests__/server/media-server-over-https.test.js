/** An address with https:// is used with https, whatever its port */
const fs = require('fs');
const net = require('net');
const { createAppFolder, startServer } = require('../../test-support/runningServer');

let dir, server, listener, port;
let firstByte;

beforeAll(async () => {
    // Only looks at how the visitor starts: https begins with byte 22, http with a letter
    listener = net.createServer(socket => {
        socket.on('error', () => {});
        socket.once('data', data => {
            firstByte = data[0];
            socket.destroy();
        });
    });
    await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
    port = listener.address().port;
    dir = createAppFolder({ config: { mediaServers: [] } });
    server = await startServer(dir);
}, 60000);
afterAll(async () => {
    await server?.stop('SIGKILL');
    await new Promise(resolve => listener.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
});

test.each([
    ['test-plex', { token: 'made-up-token-1' }],
    ['plex-libraries', { token: 'made-up-token-1' }],
    ['test-jellyfin', { apiKey: 'made-up-key-1' }],
    ['jellyfin-libraries', { apiKey: 'made-up-key-1' }],
])('%s', async (route, secret) => {
    const uses = async hostname => {
        firstByte = undefined;
        await server.admin(`/api/admin/${route}`, {
            method: 'POST',
            body: { hostname, port, ...secret },
        });
        return firstByte === 22 ? 'https' : `http (${firstByte})`;
    };
    expect(await uses(' https://127.0.0.1')).toBe('https');
    for (const address of ['http://127.0.0.1', '127.0.0.1'])
        expect(await uses(address)).toMatch(/^http \(\d/);
});
