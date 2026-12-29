/**
 * Lets apps in the house find this Posterrama without typing an address. It answers the question
 * "who is a Posterrama here?" the way printers and speakers do (mDNS, RFC 6762 and 6763), and only
 * on the own network. Where that is not possible, as in most containers, nothing happens.
 */

const dgram = require('dgram');
const os = require('os');

const GROUP = '224.0.0.251';
const PORT = 5353;
const SERVICE = '_posterrama._tcp.local';
const ALL_SERVICES = '_services._dns-sd._udp.local';
const TYPE = { A: 1, PTR: 12, TXT: 16, SRV: 33, ANY: 255 };
// How long others may remember the answer, in seconds
const REMEMBER = 120;
// Names have to fit in 63 bytes
const LABEL_MAX = 63;

const cut = (text, max) => {
    let short = text;
    while (Buffer.byteLength(short) > max) short = [...short].slice(0, -1).join('');
    return short;
};

/** A name as mDNS writes it: every part with its length in front. The first part may hold dots. */
function writeName(labels) {
    const parts = labels.map(label => {
        const bytes = Buffer.from(label);
        return Buffer.concat([Buffer.from([bytes.length]), bytes]);
    });
    return Buffer.concat([...parts, Buffer.from([0])]);
}

/** Reads a name, and where the text after it starts. Throws on a message that makes no sense. */
function readName(message, start) {
    const labels = [];
    let at = start;
    let after = 0;
    for (let steps = 0; steps < 128; steps++) {
        const length = message.readUInt8(at);
        if (length === 0) return { name: labels.join('.').toLowerCase(), after: after || at + 1 };
        if (length >= 0xc0) {
            // The rest of the name is somewhere else in the message
            after = after || at + 2;
            at = message.readUInt16BE(at) & 0x3fff;
        } else {
            if (length > LABEL_MAX || at + 1 + length > message.length) break;
            labels.push(message.toString('utf8', at + 1, at + 1 + length));
            at += 1 + length;
        }
    }
    throw new Error('Not a name');
}

/** What is asked in a message; nothing for an answer or for something that is not mDNS */
function readQuestions(message) {
    try {
        const isAnswer = (message.readUInt16BE(2) & 0x8000) !== 0;
        if (isAnswer) return [];
        const questions = [];
        let at = 12;
        for (let left = Math.min(message.readUInt16BE(4), 50); left > 0; left--) {
            const { name, after } = readName(message, at);
            questions.push({ name, type: message.readUInt16BE(after) });
            at = after + 4;
        }
        return questions;
    } catch (_) {
        return [];
    }
}

function record(name, type, seconds, data) {
    const fixed = Buffer.alloc(10);
    fixed.writeUInt16BE(type, 0);
    fixed.writeUInt16BE(1, 2); // Internet
    fixed.writeUInt32BE(seconds, 4);
    fixed.writeUInt16BE(data.length, 8);
    return Buffer.concat([writeName(name), fixed, data]);
}

/** The names under which this Posterrama is known. The port keeps two on one computer apart. */
function namesFor({ hostname, port }) {
    const computer = hostname.replace(/\.(local|lan|home)$/i, '') || 'this computer';
    const suffix = Number(port) === 4000 ? '' : ` (${port})`;
    const title = cut(`Posterrama on ${computer}`, LABEL_MAX - suffix.length) + suffix;
    const plain = computer.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const host = `posterrama-${plain}`.slice(0, LABEL_MAX).replace(/-+$/, '');
    return { instance: [title, ...SERVICE.split('.')], host: [host, 'local'] };
}

/** The message that says where Posterrama is. With zero seconds it says that it is gone. */
function writeAnswer({ names, port, version, address, seconds = REMEMBER }) {
    const { instance, host } = names;
    const target = Buffer.concat([Buffer.alloc(6), writeName(host)]);
    target.writeUInt16BE(Number(port), 4);
    const about = Buffer.from(`version=${version}`);
    const records = [
        record(ALL_SERVICES.split('.'), TYPE.PTR, seconds, writeName(SERVICE.split('.'))),
        record(SERVICE.split('.'), TYPE.PTR, seconds, writeName(instance)),
        record(instance, TYPE.SRV, seconds, target),
        record(instance, TYPE.TXT, seconds, Buffer.concat([Buffer.from([about.length]), about])),
        record(host, TYPE.A, seconds, Buffer.from(address.split('.').map(Number))),
    ];
    const head = Buffer.alloc(12);
    head.writeUInt16BE(0x8400, 2); // An answer, from the one who knows
    head.writeUInt16BE(records.length, 6);
    return Buffer.concat([head, ...records]);
}

/** Whether a question is about this Posterrama */
function isForUs({ name, type }, names) {
    const asks = (...types) => type === TYPE.ANY || types.includes(type);
    if (name === SERVICE || name === ALL_SERVICES) return asks(TYPE.PTR);
    if (name === names.instance.join('.').toLowerCase()) return asks(TYPE.SRV, TYPE.TXT);
    return name === names.host.join('.') && asks(TYPE.A);
}

/** The addresses of this computer in the house, one for every network it is on */
function ownAddresses(interfaces) {
    return Object.values(interfaces)
        .flatMap(list => list || [])
        .filter(one => one.family === 'IPv4' && !one.internal)
        .map(one => one.address)
        .sort();
}

/**
 * @param {Object} options
 * @param {() => boolean} options.isOn - Asked again now and then, so the setting works at once
 * @param {number|string} options.port - Port of Posterrama
 * @param {string} options.version
 * @param {Object} options.logger
 * @param {string} [options.hostname]
 * @param {() => Object} [options.getInterfaces]
 * @param {(options: any) => any} [options.createSocket]
 * @param {number} [options.checkMs] - How often to look at the setting and the networks
 */
function createAnnouncer({
    isOn,
    port,
    version,
    logger,
    hostname = os.hostname(),
    getInterfaces = os.networkInterfaces,
    createSocket = dgram.createSocket,
    checkMs = 15000,
}) {
    const names = namesFor({ hostname, port });
    /** @type {{address: string, socket: any, lastAnswer: number, waiting: any}[]} */
    let lines = [];
    let active = '';
    let timer = null;
    let complained = false;

    const quiet = error => {
        // Once is enough: this is no problem for the posters
        if (!complained) logger.debug('[Announce] Not possible here', { error: error.message });
        complained = true;
    };

    function say(line, seconds = REMEMBER) {
        const message = writeAnswer({ names, port, version, address: line.address, seconds });
        return new Promise(resolve => {
            try {
                line.socket.send(message, PORT, GROUP, error => {
                    if (error) quiet(error);
                    resolve(undefined);
                });
            } catch (error) {
                quiet(error);
                resolve(undefined);
            }
        });
    }

    /** At most one answer a second, however many ask */
    function answer(line) {
        if (line.waiting) return;
        const wait = Math.max(20, line.lastAnswer + 1000 - Date.now());
        line.waiting = setTimeout(() => {
            line.waiting = null;
            line.lastAnswer = Date.now();
            void say(line);
        }, wait);
        line.waiting.unref?.();
    }

    function open(address) {
        const socket = createSocket({ type: 'udp4', reuseAddr: true });
        const line = { address, socket, lastAnswer: 0, waiting: null };
        const close = () => {
            clearTimeout(line.waiting);
            lines = lines.filter(one => one !== line);
            try {
                socket.close();
            } catch (_) {
                // it was closed already
            }
        };
        socket.on('error', error => {
            quiet(error);
            close();
        });
        socket.on('message', message => {
            if (readQuestions(message).some(question => isForUs(question, names))) answer(line);
        });
        socket.bind(PORT, () => {
            try {
                socket.addMembership(GROUP, address);
                socket.setMulticastInterface(address);
                socket.setMulticastTTL(255);
                answer(line);
            } catch (error) {
                quiet(error);
                close();
            }
        });
        socket.unref?.();
        lines.push(line);
    }

    async function closeAll() {
        const old = lines;
        lines = [];
        active = '';
        for (const line of old) clearTimeout(line.waiting);
        await Promise.all(old.map(line => say(line, 0)));
        for (const { socket } of old) {
            try {
                socket.close();
            } catch (_) {
                // it was closed already
            }
        }
    }

    /** Follows the setting, and a computer that comes on another network */
    async function check() {
        try {
            const addresses = isOn() ? ownAddresses(getInterfaces()) : [];
            const wanted = addresses.join(' ');
            if (wanted === active) return;
            await closeAll();
            active = wanted;
            addresses.forEach(open);
        } catch (error) {
            quiet(/** @type {Error} */ (error));
        }
    }

    return {
        start() {
            timer = setInterval(check, checkMs);
            timer.unref?.();
            return check();
        },
        stop() {
            clearInterval(timer);
            return closeAll();
        },
    };
}

module.exports = {
    createAnnouncer,
    isForUs,
    namesFor,
    ownAddresses,
    readName,
    readQuestions,
    writeAnswer,
    writeName,
};
