/**
 * A tiny Kodi and a tiny Home Assistant with made-up films and music, that answer like the real
 * ones as far as Posterrama asks something. Not tried next to a real one.
 */
const http = require('http');
const sharp = require('sharp');

const KODI = { username: 'lamp', password: 'made-up-kodi-password' };
const TOKEN = 'made-up-home-assistant-token';

const picture = (width, height, background) =>
    sharp({ create: { width, height, channels: 3, background } })
        .jpeg()
        .toBuffer();

async function listen(handler) {
    const listener = http.createServer((req, res) => {
        const parts = [];
        req.on('data', part => parts.push(part));
        req.on('end', () => handler(req, res, Buffer.concat(parts).toString()));
    });
    await new Promise(resolve => listener.listen(0, '127.0.0.1', () => resolve(undefined)));
    const { port } = /** @type {import('net').AddressInfo} */ (listener.address());
    return {
        port,
        stop: () =>
            new Promise(resolve => {
                listener.close(resolve);
                listener.closeAllConnections();
            }),
    };
}

const FILM = {
    id: 7,
    type: 'movie',
    label: 'The Paper Lantern',
    title: 'The Paper Lantern',
    year: 2019,
    genre: ['Mystery'],
    runtime: 6000,
    art: {
        poster: 'image://smb%3a%2f%2fanna%3asecret%40attic%2flantern%2fposter.jpg/',
        fanart: 'image://smb%3a%2f%2fanna%3asecret%40attic%2flantern%2ffanart.jpg/',
    },
};

/**
 * Change `playing` (null for nothing), `time` and `speed` while it runs. `asked` has every address
 * and method that was asked for.
 */
async function startFakeKodi({ playing = FILM, player = 'video' } = /** @type {any} */ ({})) {
    const kodi = {
        ...KODI,
        playing,
        player,
        speed: 1,
        time: { hours: 0, minutes: 30, seconds: 0, milliseconds: 0 },
        totaltime: { hours: 1, minutes: 40, seconds: 0, milliseconds: 0 },
        /** Fields that this Kodi does not know */
        unknown: /** @type {string[]} */ ([]),
        asked: /** @type {string[]} */ ([]),
    };
    const answer = ({ method, params }) => {
        kodi.asked.push(method);
        if (method === 'Application.GetProperties')
            return { name: 'Kodi', version: { major: 21, minor: 1 } };
        if (method === 'Player.GetActivePlayers')
            return kodi.playing ? [{ playerid: 1, playertype: 'internal', type: kodi.player }] : [];
        if (method === 'Player.GetProperties')
            return { time: kodi.time, totaltime: kodi.totaltime, speed: kodi.speed };
        if (params.properties.some(one => kodi.unknown.includes(one))) return undefined;
        return { item: kodi.playing };
    };
    const { port, stop } = await listen(async (req, res, body) => {
        const login = Buffer.from(`${KODI.username}:${KODI.password}`).toString('base64');
        if (req.headers.authorization !== `Basic ${login}`) {
            res.statusCode = 401;
            return res.end();
        }
        if (req.url === '/jsonrpc') {
            res.setHeader('content-type', 'application/json');
            return res.end(
                JSON.stringify(
                    JSON.parse(body).map(one => {
                        const result = answer(one);
                        return result === undefined
                            ? { id: one.id, jsonrpc: '2.0', error: { code: -32602 } }
                            : { id: one.id, jsonrpc: '2.0', result };
                    })
                )
            );
        }
        kodi.asked.push(req.url);
        if (!req.url.startsWith('/image/image%3A%2F%2F')) {
            res.statusCode = 404;
            return res.end();
        }
        res.setHeader('content-type', 'image/jpeg');
        res.end(
            await (kodi.player === 'audio'
                ? picture(500, 500, { r: 30, g: 120, b: 160 })
                : picture(400, 600, { r: 200, g: 120, b: 30 }))
        );
    });
    return Object.assign(kodi, {
        settings: { enabled: true, hostname: '127.0.0.1', port, username: KODI.username },
        stop,
    });
}

/** The state of one player, as Home Assistant tells it */
const state = (id, name, value, attributes = {}) => ({
    entity_id: `media_player.${id}`,
    state: value,
    attributes: {
        friendly_name: name,
        ...attributes,
        ...(value !== 'off' && {
            entity_picture: `/api/media_player_proxy/media_player.${id}?token=made-up-picture-key&cache=${id}1`,
        }),
    },
});

/** Change `states` while it runs */
async function startFakeHomeAssistant({ states } = /** @type {any} */ ({})) {
    const home = {
        token: TOKEN,
        states: states || [
            state('film_room', 'Film room', 'playing', {
                media_content_type: 'movie',
                media_title: 'Nine Umbrellas (2021)',
                media_duration: 6000,
                media_position: 1200,
                media_position_updated_at: new Date().toISOString(),
            }),
            state('kitchen', 'Kitchen', 'playing', {
                media_content_type: 'music',
                media_title: 'Slow Rain',
                media_artist: 'The Paper Boats',
                media_album_name: 'Harbour',
                media_duration: 240,
                media_position: 60,
                media_position_updated_at: new Date().toISOString(),
            }),
            state('bedroom', 'Bedroom', 'off'),
            { entity_id: 'light.hall', state: 'on', attributes: { friendly_name: 'Hall' } },
        ],
        /** Home Assistant often tells about a picture that it cannot get */
        hasPictures: true,
        asked: /** @type {string[]} */ ([]),
    };
    const { port, stop } = await listen(async (req, res) => {
        home.asked.push(req.url);
        if (req.headers.authorization !== `Bearer ${TOKEN}`) {
            res.statusCode = 401;
            return res.end();
        }
        const [, image] = /^\/api\/media_player_proxy\/media_player\.(\w+)/.exec(req.url) || [];
        if (image && !home.hasPictures) {
            res.statusCode = 500;
            return res.end();
        }
        if (image) {
            res.setHeader('content-type', 'image/jpeg');
            return res.end(await picture(480, 480, { r: 90, g: 60, b: 150 }));
        }
        res.setHeader('content-type', 'application/json');
        if (req.url === '/api/states') return res.end(JSON.stringify(home.states));
        const one = home.states.find(({ entity_id: id }) => req.url === `/api/states/${id}`);
        if (!one) res.statusCode = 404;
        res.end(JSON.stringify(one || { message: 'Entity not found.' }));
    });
    return Object.assign(home, {
        settings: { enabled: true, url: `http://127.0.0.1:${port}`, entities: [] },
        stop,
    });
}

module.exports = { startFakeKodi, startFakeHomeAssistant, state, FILM };
