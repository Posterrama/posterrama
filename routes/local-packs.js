/**
 * Pictures and videos out of the packs in the local library: folders with a moving poster, and
 * posterpacks (ZIP files)
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const logger = require('../utils/logger');

const fsp = fs.promises;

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

                const size = st.size;
                const range = req.headers.range;

                // Range support for video/audio
                if (range && /^bytes=\d*-\d*$/.test(range)) {
                    const [startStr, endStr] = range.replace(/bytes=/, '').split('-');
                    const start = startStr ? parseInt(startStr, 10) : 0;
                    const end = endStr ? parseInt(endStr, 10) : size - 1;
                    const safeStart = Number.isFinite(start) ? Math.max(0, start) : 0;
                    const safeEnd = Number.isFinite(end) ? Math.min(size - 1, end) : size - 1;
                    if (safeStart > safeEnd || safeStart >= size) {
                        res.setHeader('Content-Range', `bytes */${size}`);
                        return res.sendStatus(416);
                    }

                    res.status(206);
                    res.setHeader('Accept-Ranges', 'bytes');
                    res.setHeader('Content-Range', `bytes ${safeStart}-${safeEnd}/${size}`);
                    res.setHeader('Content-Length', safeEnd - safeStart + 1);
                    fs.createReadStream(fileFull, { start: safeStart, end: safeEnd }).pipe(res);
                    return;
                }

                res.setHeader('Content-Length', size);
                fs.createReadStream(fileFull).pipe(res);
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

                // Open ZIP and locate the requested entry (case-insensitive, top-level or nested)
                let zip;
                let entries;
                try {
                    zip = new AdmZip(zipFull);
                    entries = zip.getEntries();
                } catch (e) {
                    logger.error('[Local Posterpack] Corrupted or invalid ZIP file', {
                        zipPath: zipFull,
                        error: e.message,
                        stack: e.stack,
                    });
                    return res.status(500).send('Failed to open ZIP');
                }

                // Validate ZIP has entries
                if (!entries || entries.length === 0) {
                    logger.warn('[Local Posterpack] Empty ZIP file', { zipPath: zipFull });
                    return res.status(404).send('Entry not found in ZIP');
                }

                // Preferred extensions order based on entry type
                let exts;
                if (entryKey === 'trailer' || entryKey === 'motion') {
                    exts = ['mp4', 'mkv', 'avi', 'mov', 'webm', 'm4v'];
                } else if (entryKey === 'theme') {
                    exts = ['mp3', 'flac', 'wav', 'ogg', 'm4a', 'aac'];
                } else {
                    exts = ['jpg', 'jpeg', 'png', 'webp'];
                }
                let target = null;
                for (const ext of exts) {
                    const re = new RegExp(
                        `(^|/)${entryKey === 'thumbnail' ? '(thumb|thumbnail)' : entryKey}\\.${ext}$`,
                        'i'
                    );
                    target = entries.find(e => re.test(e.entryName));
                    if (target) break;
                }

                if (!target) return res.status(404).send('Entry not found in ZIP');

                // Extract data with error handling
                let data;
                try {
                    data = target.getData();
                    if (!data || data.length === 0) {
                        logger.warn('[Local Posterpack] Empty entry data', {
                            zipPath: zipFull,
                            entry: target.entryName,
                        });
                        return res.status(404).send('Entry contains no data');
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

                // Support HTTP Range for video/audio entries (required for motion posters)
                const wantsRange =
                    typeof req.headers.range === 'string' &&
                    (entryKey === 'motion' || entryKey === 'trailer' || entryKey === 'theme');
                if (wantsRange) {
                    const size = data.length;
                    const range = req.headers.range;
                    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
                    if (!match) {
                        res.setHeader('Content-Range', `bytes */${size}`);
                        return res.status(416).end();
                    }
                    const start = match[1] ? parseInt(match[1], 10) : 0;
                    const end = match[2] ? parseInt(match[2], 10) : size - 1;
                    const safeStart = Number.isFinite(start) ? start : 0;
                    const safeEnd = Number.isFinite(end) ? end : size - 1;
                    if (safeStart >= size || safeStart > safeEnd) {
                        res.setHeader('Content-Range', `bytes */${size}`);
                        return res.status(416).end();
                    }
                    const finalEnd = Math.min(safeEnd, size - 1);
                    res.status(206);
                    res.setHeader('Accept-Ranges', 'bytes');
                    res.setHeader('Content-Range', `bytes ${safeStart}-${finalEnd}/${size}`);
                    res.setHeader('Content-Length', finalEnd - safeStart + 1);
                    return res.end(data.subarray(safeStart, finalEnd + 1));
                }

                res.setHeader('Content-Length', data.length);
                return res.end(data);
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

                let zip;
                let entries;
                try {
                    zip = new AdmZip(zipFull);
                    entries = zip.getEntries();
                } catch (e) {
                    logger.error('[Local Posterpack HEAD] Failed to open ZIP', {
                        zipPath: zipFull,
                        error: e.message,
                    });
                    return res.sendStatus(500);
                }

                // Check for empty ZIP
                if (!entries || entries.length === 0) {
                    return res.sendStatus(404);
                }

                // Check extensions based on entry type
                let exts;
                if (entryKey === 'trailer' || entryKey === 'motion') {
                    exts = ['mp4', 'mkv', 'avi', 'mov', 'webm', 'm4v'];
                } else if (entryKey === 'theme') {
                    exts = ['mp3', 'flac', 'wav', 'ogg', 'm4a', 'aac'];
                } else {
                    exts = ['jpg', 'jpeg', 'png', 'webp'];
                }
                let found = false;
                for (const ext of exts) {
                    const re = new RegExp(
                        `(^|/)${entryKey === 'thumbnail' ? '(thumb|thumbnail)' : entryKey}\\.${ext}$`,
                        'i'
                    );
                    if (entries.some(e => re.test(e.entryName))) {
                        found = true;
                        break;
                    }
                }
                if (!found) return res.sendStatus(404);
                return res.sendStatus(200);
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
