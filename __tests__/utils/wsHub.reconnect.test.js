/**
 * Regression tests with real sockets: reconnects and half-open connections.
 */
const http = require('http');
const { randomUUID } = require('crypto');
const WebSocket = require('ws');

jest.mock('../../utils/logger', () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
}));

describe('wsHub connections', () => {
    let hub;
    let server;
    let wss;
    let clients;
    let pingAll;
    const id = randomUUID();

    const connect = (options = {}) =>
        new Promise((resolve, reject) => {
            const { port } = server.address();
            const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/devices`, options);
            clients.push(ws);
            ws.on('error', reject);
            ws.on('open', () =>
                ws.send(JSON.stringify({ kind: 'hello', deviceId: id, secret: 's'.repeat(64) }))
            );
            ws.on('message', data => {
                if (JSON.parse(data).kind === 'hello-ack') resolve(ws);
            });
        });
    const closed = ws => new Promise(resolve => ws.once('close', resolve));
    const settle = () => new Promise(resolve => setTimeout(resolve, 50));

    beforeEach(async () => {
        clients = [];
        jest.resetModules();
        const intervalSpy = jest.spyOn(global, 'setInterval');
        hub = require('../../utils/wsHub');
        server = http.createServer();
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        intervalSpy.mockClear();
        wss = hub.init(server, { verifyDevice: async () => true });
        pingAll = intervalSpy.mock.calls.find(([, ms]) => ms === 30000)[0];
        intervalSpy.mockRestore();
    });
    afterEach(async () => {
        clients.forEach(ws => ws.terminate());
        await new Promise(resolve => wss.close(resolve));
        await new Promise(resolve => server.close(resolve));
    });

    test('a reconnected device stays reachable after the old socket closes', async () => {
        const first = await connect();
        const firstClosed = closed(first);
        const staleAck = hub.sendCommandAwait(id, { type: 'core.mgmt.reload', timeoutMs: 5000 });
        const rejected = expect(staleAck).rejects.toThrow('socket_closed');

        await connect();
        await firstClosed;
        await rejected;
        await settle();

        expect(hub.isConnected(id)).toBe(true);
        expect(hub.sendCommand(id, { type: 'playback.next', payload: {} })).toBe(true);
        expect(hub.getConnectionCount()).toBe(1);
    });

    test('the replaced connection hears why it was closed', async () => {
        const first = await connect();
        const code = new Promise(resolve => first.once('close', resolve));
        await connect();
        expect(await code).toBe(4001);
    });

    test('a line for the log is of the screen that sent it, whatever it says', async () => {
        const seen = [];
        global.__adminSSEBroadcast = (kind, data) => kind === 'device-log' && seen.push(data);
        try {
            const ws = await connect();
            const entries = [{ t: 1, level: 'info', message: 'hello' }];
            ws.send(JSON.stringify({ kind: 'client-log', deviceId: randomUUID(), entries }));
            await settle();
        } finally {
            delete global.__adminSSEBroadcast;
        }
        expect(seen).toEqual([expect.objectContaining({ deviceId: id, message: 'hello' })]);
    });

    test('closing the current socket disconnects the device', async () => {
        const ws = await connect();
        ws.close();
        await closed(ws);
        await settle();
        expect(hub.isConnected(id)).toBeFalsy();
    });

    test('sockets that answer pings stay connected, half-open ones are dropped', async () => {
        await connect();
        pingAll();
        await settle();
        pingAll();
        await settle();
        expect(hub.isConnected(id)).toBe(true);

        const silent = await connect({ autoPong: false });
        await settle();
        pingAll();
        await settle();
        const gone = closed(silent);
        pingAll();
        await gone;
        await settle();
        expect(hub.isConnected(id)).toBeFalsy();
    });

    test('logs the address added by the nearest proxy, not the client-supplied one', async () => {
        const logger = require('../../utils/logger');
        logger.debug.mockClear();
        await connect({ headers: { 'X-Forwarded-For': '6.6.6.6, 10.0.0.5' } });
        expect(logger.debug).toHaveBeenCalledWith('[WS] connection from', '10.0.0.5');
    });
});
