/** Finds a port for the server. */
const net = require('net');

const probe = action =>
    new Promise(resolve => {
        const done = answer => {
            clearTimeout(limit);
            resolve(answer);
        };
        const limit = setTimeout(() => done(false), 1000);
        action(done);
    });

/** Something answers: a program that only listens on this computer itself does not get in the way of listen() */
const answersOn = (port, host) =>
    probe(done => {
        const socket = net.connect({ port, host });
        const finish = result => {
            socket.destroy();
            done(result);
        };
        socket.once('connect', () => finish(true));
        socket.once('error', () => finish(false));
    });

// A browser takes ::1 for localhost when something answers there
const answers = async port =>
    (await Promise.all(['127.0.0.1', '::1'].map(host => answersOn(port, host)))).includes(true);

/** Without an address, the same as the server itself */
const canListen = port =>
    probe(done => {
        const server = net.createServer();
        server.once('error', () => done(false));
        server.listen(port, () => server.close(() => done(true)));
    });

const isFree = async port => !(await answers(port)) && (await canListen(port));

const anyPort = () =>
    new Promise((resolve, reject) => {
        const server = net.createServer();
        server.once('error', reject);
        server.listen(0, () => {
            const { port } = /** @type {import('net').AddressInfo} */ (server.address());
            server.close(() => resolve(port));
        });
    });

/**
 * The wanted port, or else one that is easy to remember: 4010, 4020 and so on
 * @param {number} wanted
 * @param {(port: number) => Promise<boolean>} [free]
 */
async function findPort(wanted, free = isFree) {
    for (let port = wanted; port <= Math.min(wanted + 100, 65535); port += 10)
        if (await free(port)) return port;
    return anyPort();
}

/**
 * What to say about the port, or null when it is the one that somebody expects
 * @param {Object} now
 * @param {number} now.port - In use by Posterrama
 * @param {number} now.wanted - In its settings
 * @param {number} now.taken - The one that another program had, or 0
 * @param {boolean} now.wasAway - Last time it was on another port than its settings say
 */
function portNews({ port, wanted, taken, wasAway }) {
    if (taken && port !== wanted)
        return `Port ${taken} is in use by another program on this computer. Posterrama goes back to it at a next start when it is free.`;
    if (taken)
        return `Port ${taken} is in use by another program on this computer, so Posterrama uses this one from now on.`;
    return wasAway ? 'That is the port of your settings again.' : null;
}

module.exports = { findPort, isFree, portNews };
