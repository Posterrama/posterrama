/**
 * A tiny Zidoo with made-up films, that answers as is written about the real one. Not tried
 * next to a real one.
 *
 * It fails on everything that would operate a player: `forbidden` has to stay empty.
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

module.exports = { startFakeZidoo };
