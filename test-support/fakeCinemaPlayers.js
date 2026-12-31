/**
 * A tiny Zidoo and a tiny Dune HD with made-up films, that answer as is written about the real ones.
 * Not tried next to a real one. R_volution and Zappiti Neo speak like Dune HD.
 *
 * They fail on everything that would operate a player: `forbidden` has to stay empty.
 */
const http = require('http');
const sharp = require('sharp');

const picture = async res => {
    const background = { r: 120, g: 60, b: 40 };
    res.setHeader('content-type', 'image/jpeg');
    res.end(
        await sharp({ create: { width: 200, height: 300, channels: 3, background } })
            .jpeg()
            .toBuffer()
    );
};

/** @param {(url: URL, res: http.ServerResponse) => any} answer - False for what may not be asked */
async function listen(player, answer) {
    Object.assign(player, { asked: [], forbidden: [] });
    const listener = http.createServer((req, res) => {
        const url = new URL(String(req.url), 'http://player');
        player.asked.push(req.url);
        if (Object.keys(req.headers).some(one => /key|token|authorization|cookie/i.test(one)))
            player.forbidden.push('a login');
        if (player.isSilent) return;
        if (req.method === 'GET' && answer(url, res) !== false) return;
        player.forbidden.push(req.url);
        res.writeHead(404).end();
    });
    await new Promise(done => listener.listen(0, '127.0.0.1', () => done(undefined)));
    const { port } = /** @type {any} */ (listener.address());
    return Object.assign(player, {
        settings: { id: 'one', type: player.type, enabled: true, hostname: '127.0.0.1', port },
        stop: () =>
            new Promise(done => {
                listener.close(done);
                listener.closeAllConnections();
            }),
    });
}

/** Change `video` (null for nothing), `library` and `status` while it runs */
async function startFakeZidoo(given = {}) {
    const player = {
        type: 'zidoo',
        status: 200,
        video: {
            status: 1,
            title: 'Paper.Lantern.2019.2160p.mkv',
            path: '/storage/films & more/Paper.Lantern.2019.2160p.mkv',
            currentPosition: 1800000,
            duration: 6000000,
            width: 3840,
            height: 1600,
            output: '3840X2160P @ 23.976Hz YUV422 12Bits HDR10',
            audioInfo: ' DTS-HD MA 7.1 48.0KHz (1/5)',
        },
        /** What its own library knows, by path @type {Object<string, any>} */
        library: {
            '/storage/films & more/Paper.Lantern.2019.2160p.mkv': {
                movie: {
                    id: 21,
                    name: 'The Paper Lantern',
                    aggregation: { releaseDate: '2019-05-04' },
                },
            },
        },
        ...given,
    };
    return listen(player, (url, res) => {
        const say = body => {
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(body));
        };
        switch (url.pathname) {
            case '/ZidooControlCenter/getModel':
                return void say({
                    status: 200,
                    model: 'Z9X',
                    net_mac: 'made-up-number',
                    firmware: 'v6.0',
                });
            case '/ZidooVideoPlay/getPlayStatus':
                return void say(
                    player.video && player.status === 200
                        ? { status: 200, video: player.video, audio: {} }
                        : { status: player.status === 200 ? 806 : player.status }
                );
            case '/ZidooPoster/v2/getAggregationOfFile':
                return void say(
                    player.library[String(url.searchParams.get('path'))] || { status: 404 }
                );
            case '/ZidooPoster/v2/getPoster':
            case '/ZidooPoster/v2/getBackdrop':
                return void picture(res);
            default:
                return false;
        }
    });
}

const safe = text =>
    String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

/** Change `values` while it runs; null leaves one out, as an older version does */
async function startFakeDune({ type = 'dune', values = {} } = /** @type {any} */ ({})) {
    const player = {
        type,
        values: {
            command_status: 'ok',
            protocol_version: '5',
            product_name: 'Dune HD Pro Example',
            serial_number: 'made-up-number',
            player_state: 'file_playback',
            playback_speed: '256',
            playback_state: 'playing',
            playback_duration: '6000',
            playback_position: '1800',
            playback_url: 'storage_name://films/Paper Lantern & Co (2019)/film.2160p.mkv',
            playback_caption: 'Paper Lantern & Co (2019)',
            playback_picture: '/persistfs/covers/lantern.jpg',
            playback_video_width: '3840',
            playback_video_height: '2160',
            is_video: '1',
            ...values,
        },
    };
    return listen(player, (url, res) => {
        const [names, cmd] = [[...url.searchParams.keys()], url.searchParams.get('cmd')];
        if (url.pathname !== '/cgi-bin/do') return false;
        if (cmd === 'get_file' && names.length === 2) return void picture(res);
        if (cmd !== 'status' || names.length !== 1) return false;
        res.setHeader('content-type', 'text/xml');
        res.end(
            `<?xml version="1.0" ?>\n<command_result>\n${Object.entries(player.values)
                .filter(([, value]) => value !== null)
                .map(([name, value]) => `<param name="${name}" value="${safe(value)}"/>\n`)
                .join('')}</command_result>`
        );
    });
}

module.exports = { startFakeZidoo, startFakeDune };
