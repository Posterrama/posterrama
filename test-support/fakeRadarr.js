/**
 * A tiny Radarr with made-up films that come out in the next weeks, and a poster for each.
 */
const http = require('http');
const sharp = require('sharp');

const COMING = ['The Clockmaker of Orrery', 'Nine Umbrellas'];

/**
 * Returns { settings, stop }: settings is comingSoon in the configuration. `about` has more of what
 * Radarr tells, for each title: { runtime, genres }.
 * @param {{titles?: string[], picture?: Function, about?: any[]}} [options]
 */
async function startFakeRadarr({ titles = COMING, picture, about = [] } = {}) {
    const listener = http.createServer(async (req, res) => {
        const { pathname } = new URL(String(req.url), 'http://radarr');
        const cover = /mediacover\/(\d+)\//i.exec(pathname);
        if (cover) {
            const at = Number(cover[1]) - 1;
            const plain = {
                create: {
                    width: 400,
                    height: 600,
                    channels: /** @type {3} */ (3),
                    background: { r: 200, g: 30, b: 60 + at * 60 },
                },
            };
            res.setHeader('content-type', 'image/jpeg');
            return res.end(
                await sharp(picture?.(at) || plain)
                    .jpeg()
                    .toBuffer()
            );
        }
        res.setHeader('content-type', 'application/json');
        if (!pathname.endsWith('/calendar'))
            return res.end(JSON.stringify({ appName: 'Radarr', version: '5.0' }));
        res.end(
            JSON.stringify(
                titles.map((title, at) => ({
                    id: at + 1,
                    tmdbId: 900000 + at,
                    title,
                    year: new Date().getFullYear(),
                    monitored: true,
                    hasFile: false,
                    ...about[at],
                    inCinemas: new Date(Date.now() + (at + 5) * 24 * 60 * 60 * 1000).toISOString(),
                    images: [{ coverType: 'poster', url: `/MediaCover/${at + 1}/poster.jpg` }],
                }))
            )
        );
    });
    await new Promise(resolve => listener.listen(0, '127.0.0.1', () => resolve(undefined)));
    const { port } = /** @type {import('net').AddressInfo} */ (listener.address());
    return {
        settings: {
            enabled: true,
            daysAhead: 60,
            maxItems: 20,
            sources: [
                {
                    type: 'radarr',
                    enabled: true,
                    url: `http://127.0.0.1:${port}`,
                    apiKey: 'made-up-key',
                },
            ],
        },
        stop: () => {
            listener.closeAllConnections();
            return new Promise(resolve => listener.close(resolve));
        },
    };
}

module.exports = { COMING, startFakeRadarr };
