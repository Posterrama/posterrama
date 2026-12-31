/**
 * The trailer that Plex has with a title, for the cinema display. It passes through this server, so
 * that a display does not need the token of Plex.
 */

const express = require('express');
const fetch = require('node-fetch');
const {
    authHeaders,
    insecureAgent,
    resolveServerBase,
    MAX_REDIRECTS,
} = require('./helpers/image-origin');

const ANSWER_WITHIN_MS = 15 * 1000;
const REMEMBER_MS = 10 * 60 * 1000;
const REMEMBER_MAX = 200;
// A file in the library, or one of the trailers that Plex finds on the internet
const VIDEO_PATH = /^\/(library\/parts|services)\/[^\\]+$/;

/**
 * @param {Object} deps
 * @param {any} deps.config - Application configuration
 * @param {any} deps.logger
 * @param {(server: any) => Promise<any>} deps.getPlexClient
 * @returns {express.Router}
 */
module.exports = function createTrailerRouter({ config, logger, getPlexClient }) {
    const router = express.Router();
    // A browser asks for a video in parts; the place of the file is looked up once
    const places = new Map();

    /** Path of the video on Plex, or null when the title has no trailer */
    async function findVideo(server, ratingKey) {
        const id = `${server.name}-${ratingKey}`;
        const known = places.get(id);
        if (known && known.until > Date.now()) return known.path;

        const plex = await getPlexClient(server);
        const read = async key => (await plex.query(key))?.MediaContainer?.Metadata?.[0];
        const extraKey = String((await read(`/library/metadata/${ratingKey}`))?.primaryExtraKey);
        const extra = /^\/library\/metadata\/\d+$/.test(extraKey) ? await read(extraKey) : null;
        const isTrailer = extra && (!extra.subtype || extra.subtype === 'trailer');
        // The best one up to 1080p: more is not visible in this size
        const [best] = (isTrailer && Array.isArray(extra.Media) ? extra.Media : [])
            .map(media => ({ height: Number(media?.height) || 0, key: media?.Part?.[0]?.key }))
            .filter(({ key }) => VIDEO_PATH.test(String(key)))
            .sort(
                (a, b) => Number(a.height > 1080) - Number(b.height > 1080) || b.height - a.height
            );

        const path = best?.key || null;
        places.delete(id);
        if (places.size >= REMEMBER_MAX) places.delete(places.keys().next().value);
        places.set(id, { path, until: Date.now() + REMEMBER_MS });
        return path;
    }

    /** Ask for the video. The token stays with Plex when that sends us on to another address. */
    async function openVideo(server, path, { range, signal }) {
        const base = resolveServerBase(server);
        if (!base) throw new Error('Invalid address of the server');
        const start = new URL(base.basePath + path, base.origin);
        let url = start;
        for (let hop = 0; ; hop++) {
            const isPlex = url.origin === start.origin;
            const response = await fetch(url.href, {
                headers: { ...(range && { Range: range }), ...(isPlex && authHeaders(server)) },
                redirect: 'manual',
                compress: false,
                signal,
                ...(isPlex && base.insecure && url.protocol === 'https:'
                    ? { agent: insecureAgent }
                    : {}),
            });
            if (![301, 302, 303, 307, 308].includes(response.status)) return response;
            response.body?.destroy?.();
            url = new URL(response.headers.get('location') || '', url);
            if (hop >= MAX_REDIRECTS || (url.origin !== start.origin && url.protocol !== 'https:'))
                throw new Error('Sent elsewhere');
        }
    }

    /**
     * @swagger
     * /trailer:
     *   get:
     *     tags: [Media]
     *     summary: Trailer of a title in Plex
     *     description: Sends the trailer that Plex has with a title, as a video. Parts of it can be asked for with a Range header. Items of /get-media with a trailer have this address in trailerUrl.
     *     parameters:
     *       - name: key
     *         in: query
     *         required: true
     *         schema:
     *           type: string
     *         description: Key of the item, such as plex-MyServer-12345
     *     responses:
     *       200:
     *         description: The video
     *         content:
     *           video/mp4:
     *             schema:
     *               type: string
     *               format: binary
     *       206:
     *         description: The part of the video that was asked for
     *       404:
     *         description: This title has no trailer, or Plex cannot give it
     */
    router.get('/trailer', async (req, res) => {
        const controller = new AbortController();
        res.on('close', () => controller.abort());
        const none = () => (res.headersSent ? res.destroy() : res.status(404).end());
        try {
            const [, name, ratingKey] = /^plex-(.+)-(\d+)$/.exec(String(req.query.key || '')) || [];
            const server = (config.mediaServers || []).find(
                one => one?.type === 'plex' && one.enabled && one.name === name
            );
            const path = server && (await findVideo(server, ratingKey));
            if (!path) return none();

            const timer = setTimeout(() => controller.abort(), ANSWER_WITHIN_MS);
            const { range } = req.headers;
            const response = await openVideo(server, path, {
                range: /^bytes=\d*-\d*$/.test(range || '') ? range : undefined,
                signal: controller.signal,
            }).finally(() => clearTimeout(timer));
            const sent = response.headers.get('content-type') || '';
            const type = /octet-stream/i.test(sent) ? 'video/mp4' : sent;
            if (![200, 206].includes(response.status) || !/^video\//i.test(type)) {
                response.body?.destroy?.();
                logger.debug('[Trailer] Plex did not give a video', {
                    status: response.status,
                    type,
                });
                return none();
            }

            res.status(response.status);
            res.setHeader('Content-Type', type);
            for (const header of ['content-length', 'content-range']) {
                const value = response.headers.get(header);
                if (value) res.setHeader(header, value);
            }
            res.setHeader('Accept-Ranges', 'bytes');
            // Large, and a browser that keeps parts of it can wait for itself
            res.setHeader('Cache-Control', 'no-store');
            response.body.on('error', none);
            response.body.pipe(res);
        } catch (error) {
            // Also when the display went on to another title
            if (!controller.signal.aborted)
                logger.debug('[Trailer] Could not get a trailer from Plex', {
                    error: error?.message,
                });
            none();
        }
    });

    return router;
};
