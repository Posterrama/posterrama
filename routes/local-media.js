/**
 * Loose local media files: images and videos that were placed or uploaded directly in the posters,
 * backgrounds and motion folders (posterpack ZIPs go through /local-posterpack).
 */

const path = require('path');
const fs = require('fs');
const express = require('express');
const { mediaFileLimiter } = require('../middleware/rateLimiter');
const logger = require('../utils/logger');
const { smallPicture, sizeOf } = require('../lib/small-pictures');

const fsp = fs.promises;

// SVG is left out on purpose: it can contain scripts
const TYPES = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    gif: 'image/gif',
    avif: 'image/avif',
    bmp: 'image/bmp',
    mp4: 'video/mp4',
    m4v: 'video/mp4',
    webm: 'video/webm',
    mov: 'video/quicktime',
    mkv: 'video/x-matroska',
    avi: 'video/x-msvideo',
};

// Of these there can be a smaller copy, unless the file is enormous
const SMALLER = new Set(['jpg', 'jpeg', 'png', 'webp', 'avif']);
const MAX_PICTURE_BYTES = 100 * 1024 * 1024;

const FOLDERS = ['posters', 'backgrounds', 'motion'];

/**
 * Split a decoded URL path into file system segments
 * @param {string} requested - Path below /local-media/, decoded once by Express
 * @returns {string[]|null} Segments, or null when the path is not allowed
 */
function parseSegments(requested) {
    if (requested.includes('\0') || requested.includes('\\')) return null;
    const segments = requested.split('/');
    // Also covers '..' and other dotfiles
    if (segments.some(segment => !segment || segment.startsWith('.'))) return null;
    if (segments.length < 2 || !FOLDERS.includes(segments[0])) return null;
    return segments;
}

/**
 * @param {Object} deps - Dependencies
 * @param {() => Object|null} deps.getSource - Returns the LocalDirectorySource, or null when disabled
 * @returns {express.Router} Router
 */
module.exports = function createLocalMediaRouter({ getSource }) {
    const router = express.Router();

    /**
     * @swagger
     * /local-media/{path}:
     *   get:
     *     summary: Serve local media files
     *     description: |
     *       Serves the images and videos in the posters, backgrounds and motion folders of the
     *       configured local directories. Other folders, other file types (including SVG) and hidden
     *       files are never served. Video supports range requests. With `width` a picture
     *       comes as a smaller copy; without it, the original file is returned.
     *       Files inside posterpack ZIPs are available through /local-posterpack.
     *     tags: ['Local Media']
     *     parameters:
     *       - name: path
     *         in: path
     *         required: true
     *         schema:
     *           type: string
     *         description: Relative path to media file (e.g., posters/Movie.jpg)
     *       - name: width
     *         in: query
     *         required: false
     *         schema:
     *           type: integer
     *           minimum: 1
     *           maximum: 4000
     *         description: Send a smaller copy of a picture, at least this wide
     *       - name: height
     *         in: query
     *         required: false
     *         schema:
     *           type: integer
     *           minimum: 1
     *           maximum: 4000
     *         description: The height that the smaller copy has to cover as well, together with `width`
     *     responses:
     *       200:
     *         description: Media file content
     *         content:
     *           image/jpeg:
     *             schema:
     *               type: string
     *               format: binary
     *           image/png:
     *             schema:
     *               type: string
     *               format: binary
     *           video/mp4:
     *             schema:
     *               type: string
     *               format: binary
     *       206:
     *         description: Requested range of the file
     *       404:
     *         description: Local directory support is off, or there is no such media file
     */
    router.get('/local-media/*', mediaFileLimiter, async (req, res, next) => {
        const notFound = () => res.status(404).type('text/plain').send('Media file not found');
        try {
            const source = getSource();
            if (!source) {
                return res
                    .status(404)
                    .type('text/plain')
                    .send('Local directory support not enabled');
            }

            const segments = parseSegments(String(req.params[0] || ''));
            if (!segments) return notFound();
            const extension = path
                .extname(segments[segments.length - 1])
                .slice(1)
                .toLowerCase();
            if (!Object.prototype.hasOwnProperty.call(TYPES, extension)) return notFound();

            for (const base of source.rootPaths) {
                const root = path.resolve(base);
                const file = path.join(root, ...segments);
                const stat = await fsp.stat(file).catch(() => null);
                if (!stat?.isFile()) continue;
                try {
                    // Refuses symlinks that lead outside the media folders
                    await source.resolveContainedPath(file);
                } catch (error) {
                    logger.warn('[Local Media] Refused a file outside the media folders', {
                        path: segments.join('/'),
                        error: error.message,
                    });
                    continue;
                }

                const size = SMALLER.has(extension) && sizeOf(req.query);
                const small =
                    size &&
                    stat.size < MAX_PICTURE_BYTES &&
                    (await smallPicture({
                        key: `${file}|${stat.mtimeMs}|${stat.size}`,
                        size,
                        open: async () => fs.createReadStream(file),
                    }));
                if (small) {
                    res.setHeader('Content-Type', small.type);
                    res.setHeader('X-Content-Type-Options', 'nosniff');
                    return res.sendFile(small.file, { maxAge: '1h' }, error => {
                        if (error && !res.headersSent) next(error);
                    });
                }

                res.setHeader('Content-Type', TYPES[extension]);
                res.setHeader('X-Content-Type-Options', 'nosniff');
                return res.sendFile(
                    segments.join('/'),
                    { root, dotfiles: 'deny', maxAge: '1h' },
                    error => {
                        if (!error || res.headersSent) return;
                        res.removeHeader('Content-Type');
                        const status = error['status'];
                        if (status && status < 500) return res.status(status).end();
                        next(error);
                    }
                );
            }
            return notFound();
        } catch (error) {
            return next(error);
        }
    });

    return router;
};
