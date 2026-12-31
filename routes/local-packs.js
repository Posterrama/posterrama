/**
 * Pictures and videos out of the packs in the local library: folders with a moving poster, and
 * posterpacks (ZIP files)
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const { once } = require('events');
const { pipeline } = require('stream');
const { listZip, openZipEntry } = require('../utils/zip-reader');
const { smallPicture, sizeOf } = require('../lib/small-pictures');
const logger = require('../utils/logger');

const fsp = fs.promises;

// As large as an upload may be. A small zip can hold a "picture" of many GB.
const MAX_PICTURE_BYTES = 100 * 1024 * 1024;
const VIDEOS = ['mp4', 'mkv', 'avi', 'mov', 'webm', 'm4v'];
const PICTURES = ['jpg', 'jpeg', 'png', 'webp'];
const EXTENSIONS = {
    trailer: VIDEOS,
    motion: VIDEOS,
    theme: ['mp3', 'flac', 'wav', 'ogg', 'm4a', 'aac'],
};

/**
 * The file in a posterpack for this kind of picture, video or music: at the top or in a folder
 * @param {import('../utils/zip-reader').ZipEntry[]} entries
 * @param {string} entryKey
 */
function findEntry(entries, entryKey) {
    const name = entryKey === 'thumbnail' ? '(thumb|thumbnail)' : entryKey;
    for (const ext of EXTENSIONS[entryKey] || PICTURES) {
        const re = new RegExp(`(^|/)${name}\\.${ext}$`, 'i');
        const found = entries.find(e => re.test(e.entryName));
        if (found) return found;
    }
    return null;
}

/**
 * @param {Object} deps - Dependencies
 * @param {Object} deps.config - Config instance
 * @param {Object|null} deps.localDirectorySource - Source of the local library
 * @param {Function} deps.asyncHandler - Async error wrapper
 * @returns {express.Router} Router
 */
module.exports = function createLocalPacksRouter({ config, localDirectorySource, asyncHandler }) {
    const router = express.Router();

    /**
     * Stream assets from a folder-based local "pack" (used for motion posterpacks).
     *
     * Example:
     *   /local-folderpack?dir=motion/My%20Movie%20(2024)&entry=motion
     */
    router.get(
        '/local-folderpack',
        // @ts-ignore - Express router overload with asyncHandler
        asyncHandler(async (req, res) => {
            try {
                if (!config.localDirectory?.enabled || !localDirectorySource) {
                    return res.status(404).send('Local directory support not enabled');
                }

                const entryKey = String(req.query.entry || '').toLowerCase();
                let dirRel = String(req.query.dir || '').trim();
                try {
                    if (/%[0-9A-Fa-f]{2}/.test(dirRel)) dirRel = decodeURIComponent(dirRel);
                } catch (_) {
                    /* ignore */
                }

                if (!dirRel || !entryKey) return res.status(400).send('Missing parameters');

                // Security: prevent traversal and absolute paths
                if (
                    dirRel.includes('..') ||
                    dirRel.startsWith('/') ||
                    dirRel.startsWith('\\') ||
                    /^[a-zA-Z]:/.test(dirRel)
                ) {
                    return res.status(400).send('Invalid dir path');
                }

                // Restrict to motion/* packs only (cinema-only feature)
                const dirRelNorm = dirRel.replace(/\\/g, '/').replace(/^\/+/, '');
                if (!dirRelNorm.toLowerCase().startsWith('motion/')) {
                    return res.status(400).send('Invalid pack directory');
                }

                const allowed = new Set([
                    'motion',
                    'poster',
                    'thumbnail',
                    'background',
                    'metadata',
                ]);
                if (!allowed.has(entryKey)) return res.status(400).send('Invalid entry type');

                const bases = Array.isArray(localDirectorySource.rootPaths)
                    ? localDirectorySource.rootPaths
                    : [localDirectorySource.rootPath].filter(Boolean);

                // Resolve pack directory against configured bases
                let packDirFull = null;
                for (const base of bases) {
                    const full = path.resolve(base, dirRelNorm);
                    const withinBase =
                        full === base || (full + path.sep).startsWith(base + path.sep);
                    if (!withinBase) continue;
                    try {
                        const st = await fsp.stat(full);
                        if (st.isDirectory()) {
                            packDirFull = full;
                            break;
                        }
                    } catch (_) {
                        /* try next base */
                    }
                }

                if (!packDirFull) return res.status(404).send('Pack directory not found');

                const entries = await fsp
                    .readdir(packDirFull, { withFileTypes: true })
                    .catch(() => []);
                const fileNames = entries.filter(e => e.isFile()).map(e => e.name);

                const pickByPatterns = patterns => {
                    for (const re of patterns) {
                        const found = fileNames.find(n => re.test(n));
                        if (found) return found;
                    }
                    return null;
                };

                let filename = null;
                if (entryKey === 'metadata') {
                    filename = pickByPatterns([/^metadata\.json$/i]);
                } else if (entryKey === 'motion') {
                    filename = pickByPatterns([
                        /^(motion)\.(mp4|webm|m4v|mov|mkv|avi)$/i,
                        /^(poster)\.(mp4|webm|m4v|mov|mkv|avi)$/i,
                    ]);
                    if (!filename) {
                        filename = pickByPatterns([/\.(mp4|webm|m4v|mov|mkv|avi)$/i]);
                    }
                } else if (entryKey === 'background') {
                    filename = pickByPatterns([
                        /^(background|backdrop)\.(jpg|jpeg|png|webp)$/i,
                        /\.(jpg|jpeg|png|webp)$/i,
                    ]);
                } else {
                    // poster/thumbnail
                    filename = pickByPatterns([
                        /^(thumb|thumbnail)\.(jpg|jpeg|png|webp)$/i,
                        /^poster\.(jpg|jpeg|png|webp)$/i,
                        /\.(jpg|jpeg|png|webp)$/i,
                    ]);
                }

                if (!filename) return res.status(404).send('Entry not found in folder');

                const fileFull = path.join(packDirFull, filename);
                const st = await fsp.stat(fileFull).catch(() => null);
                if (!st?.isFile()) return res.status(404).send('Entry not found');

                const mime = require('mime-types');
                const ctype = mime.lookup(fileFull) || 'application/octet-stream';
                res.setHeader('Content-Type', ctype);
                res.setHeader('Cache-Control', 'public, max-age=86400');

                // Handles ranges, closes the file when a browser stops halfway, and reports a file
                // that cannot be read
                res.sendFile(fileFull, { dotfiles: 'allow' }, err => {
                    if (!err) return;
                    const { status, headers, message } = /** @type {any} */ (err);
                    if (status !== 416 && !res.destroyed) {
                        logger.warn('[Local Folderpack] Cannot send file', { error: message });
                    }
                    if (res.headersSent) return;
                    res.removeHeader('Cache-Control');
                    if (headers) res.set(headers);
                    res.sendStatus(status || 500);
                });
            } catch (err) {
                logger.error('[Local Folderpack] Failed to stream entry', {
                    error: err?.message || String(err),
                    stack: err?.stack,
                });
                return res.status(500).send('Internal server error');
            }
        })
    );

    /**
     * @swagger
     * /local-posterpack:
     *   get:
     *     summary: Stream assets from posterpack ZIP files
     *     description: |
     *       Streams poster, background, clearlogo, thumbnail, or banner directly from a posterpack ZIP
     *       without extraction. Used for serving local media from compressed archives.
     *     tags: ['Local Media']
     *     parameters:
     *       - name: zip
     *         in: query
     *         required: true
     *         schema:
     *           type: string
     *         description: Relative path to ZIP file (e.g., complete/manual/Movie (2024).zip)
     *         example: complete/manual/Movie (2024).zip
     *       - name: entry
     *         in: query
     *         required: true
     *         schema:
     *           type: string
     *           enum: [poster, background, clearlogo, thumbnail, banner, motion, trailer, theme]
     *         description: Type of asset to extract from ZIP
     *         example: poster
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
     *         description: Image content from ZIP
     *         content:
     *           image/jpeg:
     *             schema:
     *               type: string
     *               format: binary
     *           image/png:
     *             schema:
     *               type: string
     *               format: binary
     *       400:
     *         description: Missing parameters or invalid zip path/entry type
     *       404:
     *         description: Local directory support not enabled or file not found
     *       500:
     *         description: Error reading ZIP file
     */
    // Stream poster/background/clearlogo directly from a posterpack ZIP without extraction
    // Example: /local-posterpack?zip=complete/manual/Movie%20(2024).zip&entry=poster
    router.get(
        '/local-posterpack',
        // @ts-ignore - Express router overload with asyncHandler
        asyncHandler(async (req, res) => {
            try {
                if (!config.localDirectory?.enabled || !localDirectorySource) {
                    return res.status(404).send('Local directory support not enabled');
                }

                const entryKey = String(req.query.entry || '').toLowerCase();
                let zipRel = String(req.query.zip || '').trim();
                // Be robust to percent-encoded query values
                try {
                    if (/%[0-9A-Fa-f]{2}/.test(zipRel)) zipRel = decodeURIComponent(zipRel);
                } catch (_) {
                    /* ignore decode issues; use raw */
                }

                // Validate required parameters
                if (!zipRel || !entryKey) return res.status(400).send('Missing parameters');

                // Security: prevent path traversal attacks and absolute paths
                const hasTraversalSegment = p => {
                    const norm = String(p || '').replace(/\\/g, '/');
                    const parts = norm.split('/').filter(Boolean);
                    return parts.some(seg => seg === '..');
                };
                if (
                    hasTraversalSegment(zipRel) ||
                    zipRel.includes('\0') ||
                    zipRel.startsWith('/') ||
                    zipRel.startsWith('\\') ||
                    /^[a-zA-Z]:/.test(zipRel)
                ) {
                    return res.status(400).send('Invalid zip path');
                }

                // Allow only known entry types (including trailer and theme)
                const allowed = new Set([
                    'poster',
                    'background',
                    'clearlogo',
                    'thumbnail',
                    'banner',
                    'motion',
                    'trailer',
                    'theme',
                ]);
                if (!allowed.has(entryKey)) return res.status(400).send('Invalid entry type');

                const bases = Array.isArray(localDirectorySource.rootPaths)
                    ? localDirectorySource.rootPaths
                    : [localDirectorySource.rootPath].filter(Boolean);

                // Resolve the ZIP against configured bases
                let zipFull = null;
                for (const base of bases) {
                    const full = path.resolve(base, zipRel);
                    const withinBase =
                        full === base || (full + path.sep).startsWith(base + path.sep);
                    if (!withinBase) continue;
                    try {
                        const st = await fsp.stat(full);
                        if (st.isFile() && /\.zip$/i.test(full)) {
                            zipFull = full;
                            break;
                        }
                    } catch (_) {
                        /* try next base */
                    }
                }

                if (!zipFull) return res.status(404).send('ZIP not found');

                let entries;
                try {
                    entries = await listZip(zipFull);
                } catch (e) {
                    logger.error('[Local Posterpack] Corrupted or invalid ZIP file', {
                        zipPath: zipFull,
                        error: e.message,
                        stack: e.stack,
                    });
                    return res.status(500).send('Failed to open ZIP');
                }

                // Validate ZIP has entries
                if (entries.length === 0) {
                    logger.warn('[Local Posterpack] Empty ZIP file', { zipPath: zipFull });
                    return res.status(404).send('Entry not found in ZIP');
                }

                const target = findEntry(entries, entryKey);
                if (!target) return res.status(404).send('Entry not found in ZIP');
                const { size } = target;
                if (size === 0) {
                    logger.warn('[Local Posterpack] Empty entry data', {
                        zipPath: zipFull,
                        entry: target.entryName,
                    });
                    return res.status(404).send('Entry contains no data');
                }
                if (!EXTENSIONS[entryKey] && size > MAX_PICTURE_BYTES) {
                    logger.warn('[Local Posterpack] Picture is too large', {
                        zipPath: zipFull,
                        entry: target.entryName,
                        size,
                    });
                    return res.status(413).send('Picture is too large');
                }

                const small = !EXTENSIONS[entryKey] && sizeOf(req.query);
                if (small && req.method !== 'HEAD') {
                    const { mtimeMs } = await fsp.stat(zipFull);
                    const copy = await smallPicture({
                        key: `${zipFull}|${mtimeMs}|${target.entryName}|${size}`,
                        size: small,
                        open: () => openZipEntry(zipFull, target, {}),
                    });
                    if (copy) {
                        res.setHeader('Content-Type', copy.type);
                        res.setHeader('Cache-Control', 'public, max-age=86400');
                        return res.sendFile(copy.file, error => {
                            if (error && !res.headersSent) res.sendStatus(404);
                        });
                    }
                }

                // Support HTTP Range for video/audio entries (required for motion posters)
                let part = null;
                if (typeof req.headers.range === 'string' && EXTENSIONS[entryKey]) {
                    const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
                    const [from, to] = match ? [match[1], match[2]] : ['', ''];
                    // "bytes=-500" is the last 500 bytes
                    const start = from ? Number(from) : to ? Math.max(0, size - Number(to)) : 0;
                    const end = from && to ? Math.min(Number(to), size - 1) : size - 1;
                    if (!match || start >= size || start > end) {
                        res.setHeader('Content-Range', `bytes */${size}`);
                        return res.status(416).end();
                    }
                    part = { start, end };
                }

                /** @type {import('stream').Readable|null} */
                let stream = null;
                try {
                    if (req.method !== 'HEAD') {
                        stream = await openZipEntry(zipFull, target, part || {});
                        // A damaged file shows at the first bytes, while there can still be an answer
                        await once(stream, 'readable');
                    }
                } catch (e) {
                    logger.error('[Local Posterpack] Failed to extract entry from ZIP', {
                        zipPath: zipFull,
                        entry: target.entryName,
                        error: e.message,
                    });
                    return res.status(500).send('Failed to read entry from ZIP');
                }

                const mime = require('mime-types');
                const ctype = mime.lookup(target.entryName) || 'application/octet-stream';
                res.setHeader('Content-Type', ctype);
                res.setHeader('Cache-Control', 'public, max-age=86400');
                res.setHeader('Content-Length', part ? part.end - part.start + 1 : size);
                if (part) {
                    res.status(206);
                    res.setHeader('Accept-Ranges', 'bytes');
                    res.setHeader('Content-Range', `bytes ${part.start}-${part.end}/${size}`);
                }
                if (!stream) return res.end();
                // The screen went on to another film while the file was being opened
                if (res.destroyed) return void stream.destroy();
                // Also closes the file when the browser stops halfway
                pipeline(stream, res, err => {
                    if (!err || err.code === 'ERR_STREAM_PREMATURE_CLOSE') return;
                    logger.warn('[Local Posterpack] Stopped halfway', {
                        zipPath: zipFull,
                        entry: target.entryName,
                        error: err.message,
                    });
                });
            } catch (err) {
                logger.error('[Local Posterpack] Failed to stream zip entry', {
                    error: err.message,
                    stack: err.stack,
                });
                return res.status(500).send('Internal server error');
            }
        })
    );

    // HEAD support to quickly check presence of a posterpack entry (no body streamed)
    router.head(
        '/local-posterpack',
        // @ts-ignore - Express router overload with asyncHandler
        asyncHandler(async (req, res) => {
            try {
                if (!config.localDirectory?.enabled || !localDirectorySource) {
                    return res.sendStatus(404);
                }
                const entryKey = String(req.query.entry || '').toLowerCase();
                let zipRel = String(req.query.zip || '').trim();
                // Be robust to percent-encoded query values
                try {
                    if (/%[0-9A-Fa-f]{2}/.test(zipRel)) zipRel = decodeURIComponent(zipRel);
                } catch (_) {
                    /* ignore decode issues; use raw */
                }

                // Validate required parameters
                if (!zipRel || !entryKey) return res.sendStatus(400);

                // Security: prevent path traversal and absolute paths
                if (
                    zipRel.includes('..') ||
                    zipRel.startsWith('/') ||
                    zipRel.startsWith('\\') ||
                    /^[a-zA-Z]:/.test(zipRel)
                ) {
                    return res.sendStatus(400);
                }

                const allowed = new Set([
                    'poster',
                    'background',
                    'clearlogo',
                    'thumbnail',
                    'banner',
                    'motion',
                    'trailer',
                    'theme',
                ]);
                if (!allowed.has(entryKey)) return res.sendStatus(400);

                const bases = Array.isArray(localDirectorySource.rootPaths)
                    ? localDirectorySource.rootPaths
                    : [localDirectorySource.rootPath].filter(Boolean);
                let zipFull = null;
                for (const base of bases) {
                    const full = path.resolve(base, zipRel);
                    const withinBase =
                        full === base || (full + path.sep).startsWith(base + path.sep);
                    if (!withinBase) continue;
                    try {
                        const st = await fsp.stat(full);
                        if (st.isFile() && /\.zip$/i.test(full)) {
                            zipFull = full;
                            break;
                        }
                    } catch (_) {
                        // noop: missing or inaccessible file is non-fatal for presence check
                    }
                }
                if (!zipFull) return res.sendStatus(404);

                let entries;
                try {
                    entries = await listZip(zipFull);
                } catch (e) {
                    logger.error('[Local Posterpack HEAD] Failed to open ZIP', {
                        zipPath: zipFull,
                        error: e.message,
                    });
                    return res.sendStatus(500);
                }
                return res.sendStatus(findEntry(entries, entryKey) ? 200 : 404);
            } catch (e) {
                logger.error('[Local Posterpack HEAD] Unexpected error', {
                    error: e.message,
                    stack: e.stack,
                });
                return res.sendStatus(500);
            }
        })
    );

    return router;
};
