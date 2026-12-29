/** Posterrama says on the network where it is, so that the app on a TV finds it */
const { EventEmitter } = require('events');
const announce = require('../../lib/announce');

const logger = { debug: jest.fn() };
const HOME = { en0: [{ family: 'IPv4', internal: false, address: '192.168.1.20' }] };
const names = announce.namesFor({ hostname: 'den', port: 4000 });

/** A question as a TV sends it */
function question(name, type = 12) {
    const head = Buffer.alloc(12);
    head.writeUInt16BE(1, 4);
    return Buffer.concat([head, announce.writeName(name.split('.')), Buffer.from([0, type, 0, 1])]);
}

/** The records of an answer */
function readAnswer(message) {
    const records = [];
    let at = 12;
    for (let left = message.readUInt16BE(6); left > 0; left--) {
        const { name, after } = announce.readName(message, at);
        const length = message.readUInt16BE(after + 8);
        records.push({
            name,
            type: message.readUInt16BE(after),
            seconds: message.readUInt32BE(after + 4),
            data: message.subarray(after + 10, after + 10 + length),
        });
        at = after + 10 + length;
    }
    expect(at).toBe(message.length);
    return records;
}

/** Sockets that keep what is sent */
function fakeNetwork({ failBind = false } = {}) {
    const sockets = [];
    const createSocket = () => {
        const socket = Object.assign(new EventEmitter(), {
            sent: [],
            closed: false,
            bind: (_port, done) =>
                failBind ? socket.emit('error', new Error('EADDRINUSE')) : done(),
            addMembership: jest.fn(),
            setMulticastInterface: jest.fn(),
            setMulticastTTL: jest.fn(),
            send: (message, _port, _group, done) => {
                socket.sent.push(message);
                done(null);
            },
            close: () => (socket.closed = true),
        });
        sockets.push(socket);
        return socket;
    };
    return { sockets, createSocket };
}

let announcer;
function begin(network, options = {}) {
    announcer = announce.createAnnouncer({
        isOn: () => true,
        port: 4000,
        version: '5.0.0',
        logger,
        hostname: 'den',
        getInterfaces: () => HOME,
        createSocket: network.createSocket,
        ...options,
    });
    return announcer.start();
}

beforeEach(() => {
    jest.useFakeTimers();
    logger.debug.mockClear();
});
afterEach(async () => {
    await announcer?.stop();
    announcer = null;
    jest.useRealTimers();
});

test('the answer holds the name, the port and the address', () => {
    const answer = announce.writeAnswer({
        names,
        port: 4000,
        version: '5.0.0',
        address: '192.168.1.20',
    });
    const [services, pointer, server, text, address] = readAnswer(answer);
    expect(services.name).toBe('_services._dns-sd._udp.local');
    expect(pointer.name).toBe('_posterrama._tcp.local');
    expect(announce.readName(pointer.data, 0).name).toBe(
        'posterrama on den._posterrama._tcp.local'
    );
    expect(server.data.readUInt16BE(4)).toBe(4000);
    expect(announce.readName(server.data, 6).name).toBe('posterrama-den.local');
    expect(text.data.toString('utf8', 1)).toBe('version=5.0.0');
    expect([address.name, ...address.data]).toEqual(['posterrama-den.local', 192, 168, 1, 20]);
});

test('names fit, also of a computer with a very long or strange name', () => {
    for (const hostname of ['é'.repeat(200), '…', '', 'Den of the house.local']) {
        const made = announce.namesFor({ hostname, port: 4100 });
        expect(Buffer.byteLength(made.instance[0])).toBeLessThanOrEqual(63);
        expect(made.instance[0]).toMatch(/^Posterrama on .* \(4100\)$/);
        expect(made.host[0]).toMatch(/^posterrama(-[a-z0-9]+)*$/);
        expect(() => announce.writeName(made.host)).not.toThrow();
    }
});

test('it answers who looks for Posterrama, and nobody else', async () => {
    const network = fakeNetwork();
    await begin(network);
    const [socket] = network.sockets;
    expect(socket.addMembership).toHaveBeenCalledWith('224.0.0.251', '192.168.1.20');
    jest.advanceTimersByTime(5000);
    expect(socket.sent).toHaveLength(1); // Says hello once

    socket.emit('message', question('_ipp._tcp.local'));
    socket.emit('message', question('_posterrama._tcp.local', 1));
    jest.advanceTimersByTime(5000);
    expect(socket.sent).toHaveLength(1);

    socket.emit('message', question('_posterrama._tcp.local'));
    jest.advanceTimersByTime(5000);
    socket.emit('message', question('Posterrama on den._posterrama._tcp.local', 33));
    jest.advanceTimersByTime(5000);
    socket.emit('message', question('posterrama-den.local', 1));
    jest.advanceTimersByTime(5000);
    expect(socket.sent).toHaveLength(4);
});

test('many questions give one answer a second', async () => {
    const network = fakeNetwork();
    await begin(network);
    for (let i = 0; i < 100; i++) {
        network.sockets[0].emit('message', question('_posterrama._tcp.local'));
        jest.advanceTimersByTime(20);
    }
    expect(network.sockets[0].sent.length).toBeLessThanOrEqual(3);
});

test('a message that makes no sense does nothing', async () => {
    const network = fakeNetwork();
    await begin(network);
    jest.advanceTimersByTime(5000);
    const loop = question('_posterrama._tcp.local');
    loop.writeUInt16BE(0xc00c, 12); // A name that points at itself
    const answer = question('_posterrama._tcp.local');
    answer.writeUInt16BE(0x8400, 2);
    const cut = question('_posterrama._tcp.local').subarray(0, 20);
    for (const message of [loop, answer, cut, Buffer.alloc(0), Buffer.alloc(9000, 0xff)])
        expect(() => network.sockets[0].emit('message', message)).not.toThrow();
    jest.advanceTimersByTime(5000);
    expect(network.sockets[0].sent).toHaveLength(1);
});

test('the setting works at once, in both directions', async () => {
    const network = fakeNetwork();
    let on = false;
    await begin(network, { isOn: () => on });
    expect(network.sockets).toHaveLength(0);
    on = true;
    await jest.advanceTimersByTimeAsync(20000);
    expect(network.sockets).toHaveLength(1);
    on = false;
    await jest.advanceTimersByTimeAsync(20000);
    const [socket] = network.sockets;
    expect(socket.closed).toBe(true);
    // The last thing it says is that it is gone
    expect(readAnswer(socket.sent.at(-1)).every(one => one.seconds === 0)).toBe(true);
});

test('it follows the computer to another network', async () => {
    const network = fakeNetwork();
    let interfaces = HOME;
    await begin(network, { getInterfaces: () => interfaces });
    interfaces = { en0: [{ family: 'IPv4', internal: false, address: '10.0.0.5' }] };
    await jest.advanceTimersByTimeAsync(20000);
    expect(network.sockets.map(one => one.closed)).toEqual([true, false]);
    expect(readAnswer(network.sockets[1].sent[0]).at(-1).data).toEqual(Buffer.from([10, 0, 0, 5]));
});

test('where it is not possible, the server just goes on', async () => {
    const network = fakeNetwork({ failBind: true });
    await expect(begin(network)).resolves.toBeUndefined();
    await jest.advanceTimersByTimeAsync(60000);
    expect(logger.debug).toHaveBeenCalledTimes(1);
    const getInterfaces = () => {
        throw new Error('not allowed');
    };
    await expect(begin(fakeNetwork(), { getInterfaces })).resolves.toBeUndefined();
});
