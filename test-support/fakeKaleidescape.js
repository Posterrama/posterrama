/**
 * A tiny Kaleidescape with made-up films, that answers as the maker's manual says. Not tried next to
 * a real one.
 *
 * It fails on everything that would operate a player: `forbidden` has to stay empty.
 */
const http = require('http');
const net = require('net');
const sharp = require('sharp');

// The only commands that Posterrama may send. All of them only ask, except the second: that one is
// about our own connection.
const ALLOWED = [/^GET_[A-Z_]+$/, /^SET_SUPPORTED_PROTOCOL$/];
const MOST_LINES = 20;

const FILMS = {
    lantern: {
        Title: 'The Paper Lantern: Return/Again',
        Year: '2019',
        Rating: 'PG-13',
        Running_time: '100',
        Genres: 'Mystery\rDrama',
        Directors: 'Émile Example',
        Aspect_ratio: '2.40',
        Synopsis: 'A lamp: lost,\nfound \\ lost.',
    },
    umbrellas: { Title: 'Nine Umbrellas', Year: '2021', Running_time: '90' },
};

/** As a player writes it, with its own code instead of ours: a mistake does not cancel itself out */
const write = text => {
    let out = '';
    for (const one of String(text)) {
        const code = one.charCodeAt(0);
        if (one === '\n') out += '\\n';
        else if (one === '\r') out += '\\r';
        else if (one === '\t') out += '\\t';
        else if ('\\/:'.includes(one)) out += `\\${one}`;
        else if (code > 126) out += `\\d${String(code).padStart(3, '0')}`;
        else out += one;
    }
    return out;
};
const line = (sequence, status, ...fields) => {
    const start = `01/${sequence}/${status}:${fields.map(one => `${write(one)}:`).join('')}/`;
    let sum = 0;
    for (const one of start) sum += one.charCodeAt(0);
    return `${start}${String(sum % 100).padStart(2, '0')}\r\n`;
};

/**
 * Change what it does through the fields of the answer; `tell` sends what a player sends by itself.
 */
async function startFakeKaleidescape(given = {}) {
    const player = {
        isOn: true,
        /** A player of now leaves the line open in standby; older ones hang up */
        hangsUpInStandby: false,
        /** Does not play films, such as a movie server */
        isServer: false,
        title: FILMS.lantern.Title,
        handle: '26-0.0-S_c44f01',
        /** What belongs to a handle @type {Object<string, any>} */
        films: { '26-0.0-S_c44f01': FILMS.lantern, '26-0.0-S_c44f02': FILMS.umbrellas },
        mode: 2,
        length: 6000,
        position: 1800,
        colour: '03',
        /** Commands that this version does not know @type {string[]} */
        unknown: [],
        /** Commands that get no answer @type {string[]} */
        mute: [],
        /** Commands that fail, with the status that they give @type {Object<string, string>} */
        failing: {},
        isDead: false,
        refuses: false,
        /** Cuts what it sends in pieces of this size */
        pieces: 0,
        hasCover: true,
        coverType: 'image/jpeg',
        asked: /** @type {string[]} */ ([]),
        forbidden: /** @type {string[]} */ ([]),
        covers: /** @type {string[]} */ ([]),
        ...given,
    };
    const sockets = new Set();
    const send = async (socket, text) => {
        const bytes = Buffer.from(text, 'latin1');
        if (!player.pieces) return void socket.write(bytes);
        for (let at = 0; at < bytes.length; at += player.pieces) {
            socket.write(bytes.subarray(at, at + player.pieces));
            await new Promise(done => setImmediate(done));
        }
    };

    const web = http.createServer(async (req, res) => {
        player.covers.push(String(req.url));
        if (!player.hasCover) return void res.writeHead(404).end();
        res.setHeader('content-type', player.coverType);
        const background = { r: 40, g: 80, b: 140 };
        res.end(
            await sharp({ create: { width: 400, height: 600, channels: 3, background } })
                .jpeg()
                .toBuffer()
        );
    });
    await new Promise(done => web.listen(0, '127.0.0.1', () => done(undefined)));
    const { port: webPort } = /** @type {any} */ (web.address());
    const coverOf = (handle, size) =>
        `http://127.0.0.1:${webPort}/panelcoverart/${size}/${handle.replace(/\W/g, '')}.jpg`;

    const status = () => [
        String(player.mode),
        '1',
        '01',
        String(player.length).padStart(5, '0'),
        String(player.position).padStart(5, '0'),
        '003',
        '00500',
        '00100',
    ];
    const plays = () => player.mode > 0;

    /** @returns {string} Everything that comes back for one command */
    function answer(sequence, name, fields) {
        const ok = (...given) => line(sequence, '000', ...given);
        const no = code => line(sequence, code);
        if (player.unknown.includes(name)) return no('010');
        if (player.failing[name]) return no(player.failing[name]);
        if (name === 'GET_DEVICE_POWER_STATE')
            return ok('DEVICE_POWER_STATE', player.isOn ? '1' : '0', player.isOn ? '1' : '0');
        if (!player.isOn) return no('020');
        switch (name) {
            case 'SET_SUPPORTED_PROTOCOL':
                return ok();
            case 'GET_TIME':
                return ok('TIME', '12', '30', '15');
            case 'GET_DEVICE_TYPE_NAME':
                return ok('DEVICE_TYPE_NAME', player.isServer ? 'Terra' : 'Strato');
            case 'GET_FRIENDLY_NAME':
                return ok('FRIENDLY_NAME', 'Film room');
            default:
        }
        if (player.isServer) return no('010');
        switch (name) {
            case 'GET_PLAY_STATUS':
                return ok('PLAY_STATUS', ...status());
            case 'GET_PLAYING_TITLE_NAME':
                return ok('TITLE_NAME', plays() ? player.title : '');
            case 'GET_HIGHLIGHTED_SELECTION':
                return ok('HIGHLIGHTED_SELECTION', player.handle);
            case 'GET_CONTENT_COLOR':
                return ok('CONTENT_COLOR', player.colour, '30', '24', '00', '00');
            case 'GET_CONTENT_DETAILS': {
                const [handle] = fields;
                const film = player.films[handle];
                if (!film) return no('017');
                const details = Object.entries({
                    Content_handle: handle,
                    ...film,
                    Cover_URL: coverOf(handle, 'small'),
                    HiRes_cover_URL: coverOf(handle, 'large'),
                    ...film.covers,
                });
                return [
                    ok('CONTENT_DETAILS_OVERVIEW', String(details.length), handle, 'movies'),
                    ...details.map(([key, value], index) =>
                        ok('CONTENT_DETAILS', String(index + 1), key, value)
                    ),
                ].join('');
            }
            default:
                return no('010');
        }
    }

    const listener = net.createServer(socket => {
        if (player.refuses || sockets.size >= MOST_LINES) return void socket.destroy();
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
        socket.on('error', () => {});
        let waiting = '';
        socket.on('data', chunk => {
            waiting += chunk.toString('latin1');
            const commands = waiting.split(/[\r\n]+/);
            waiting = commands.pop() ?? '';
            for (const command of commands) {
                const [, sequence, body = ''] = /^01\/(\d)\/(.*:)$/.exec(command) || [];
                const [name, ...fields] = body
                    .split(':')
                    .slice(0, -1)
                    .map(one => one.replace(/\\(.)/g, '$1'));
                if (!name || !ALLOWED.some(one => one.test(name))) player.forbidden.push(command);
                player.asked.push([name, ...fields].join(' ').trim());
                if (player.isDead || player.mute.includes(name)) continue;
                void send(socket, answer(sequence, name, fields));
            }
        });
    });
    await new Promise(done => listener.listen(0, '127.0.0.1', () => done(undefined)));
    const { port } = /** @type {any} */ (listener.address());

    const tell = (...fields) => {
        // Another device of the system can have another number
        const text = line('!', '000', ...fields);
        for (const socket of sockets) void send(socket, text);
    };
    return Object.assign(player, {
        FILMS,
        settings: { id: 'one', type: 'kaleidescape', enabled: true, hostname: '127.0.0.1', port },
        coverOf,
        tell,
        /** Exactly this text, for what a player only does now and then */
        tellRaw: text => {
            for (const socket of sockets) socket.write(Buffer.from(text, 'latin1'));
        },
        tellStatus: () => tell('PLAY_STATUS', ...status()),
        lines: () => sockets.size,
        /** Another film, as a player tells about it */
        start: (title, handle = player.handle) => {
            Object.assign(player, { title, handle, mode: 2, position: 0 });
            tell('TITLE_NAME', title);
            tell('PLAY_STATUS', ...status());
        },
        end: () => {
            Object.assign(player, { mode: 0, length: 0, position: 0 });
            tell('PLAY_STATUS', ...status());
            tell('TITLE_NAME', '');
        },
        power: isOn => {
            Object.assign(player, { isOn, ...(!isOn && { mode: 0 }) });
            tell('DEVICE_POWER_STATE', isOn ? '1' : '0', isOn ? '1' : '0');
            if (!isOn && player.hangsUpInStandby) for (const socket of sockets) socket.end();
        },
        hangUp: () => {
            for (const socket of sockets) socket.destroy();
        },
        stop: async () => {
            for (const socket of sockets) socket.destroy();
            web.closeAllConnections();
            await Promise.all([
                new Promise(done => listener.close(done)),
                new Promise(done => web.close(done)),
            ]);
        },
    });
}

module.exports = { startFakeKaleidescape, FILMS };
