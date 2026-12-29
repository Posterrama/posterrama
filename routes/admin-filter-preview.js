/**
 * How many titles are left with the libraries and filters that the admin is choosing
 */

const express = require('express');
const env = require('../config/environment');
const logger = require('../utils/logger');

/**
 * @param {Object} deps - Dependencies
 * @param {Object} deps.config - Config instance
 * @param {import('express').RequestHandler} deps.isAuthenticated - Admin login check
 * @param {Function} deps.asyncHandler - Async error wrapper
 * @param {boolean} deps.isDebug - Debug mode
 * @param {Function} deps.getPlexClient
 * @param {Function} deps.getPlexLibraries
 * @param {Function} deps.getJellyfinClient
 * @param {Function} deps.getJellyfinLibraries
 * @returns {express.Router} Router, with clearCounts() to forget the counts
 */
module.exports = function createAdminFilterPreviewRouter({
    config,
    isAuthenticated,
    asyncHandler,
    isDebug,
    getPlexClient,
    getPlexLibraries,
    getJellyfinClient,
    getJellyfinLibraries,
}) {
    const router = express.Router();

    // Small in-memory cache for Admin filter preview results to avoid repeated work
    // TTL is short to keep UI responsive to recent changes.
    const adminFilterPreviewCache = new Map(); // key -> { ts, value }

    /**
     * @swagger
     * /api/admin/filter-preview:
     *   post:
     *     summary: Preview filter results for admin configuration
     *     description: Admin-only. Generates a preview of media results given filter criteria without caching them.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             description: Filter criteria object
     *     responses:
     *       200:
     *         description: Preview results
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 success:
     *                   type: boolean
     *                 counts:
     *                   type: object
     *                   description: Titles per kind of server; 0 when there is none
     *                   properties:
     *                     plex:
     *                       type: integer
     *                       nullable: true
     *                       description: null when the server did not answer in time
     *                     jellyfin:
     *                       type: integer
     *                       nullable: true
     *                       description: null when the server did not answer in time
     *       400:
     *         description: Validation/timeout error
     */
    router.post(
        '/api/admin/filter-preview',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        express.json(),
        asyncHandler(async (req, res) => {
            try {
                const perfTrace = env.logging.perfTraceAdmin;
                const reqStart = Date.now();
                const timeoutMs = env.performance.adminFilterPreviewTimeoutMs;
                // Fast-path cache (15s TTL) keyed by the normalized request body
                const cacheKey = (() => {
                    try {
                        return JSON.stringify(req.body || {});
                    } catch (_) {
                        return null;
                    }
                })();
                const now = Date.now();
                if (cacheKey && adminFilterPreviewCache.has(cacheKey)) {
                    const cached = adminFilterPreviewCache.get(cacheKey);
                    // Increased cache TTL from 15s to 60s to reduce repeated expensive queries
                    if (cached && now - cached.ts < 60000) {
                        try {
                            res.setHeader('X-Preview-Cache', 'hit');
                        } catch (_) {
                            /* ignore header set failure */
                        }
                        if (perfTrace) {
                            try {
                                res.setHeader(
                                    'Server-Timing',
                                    `cache;dur=${Date.now() - reqStart}`
                                );
                            } catch (_) {
                                /* ignore server-timing header failure */
                            }
                        }
                        return res.json(cached.value);
                    }
                }
                const withTimeout = (promise, ms, label) =>
                    new Promise(resolve => {
                        let settled = false;
                        const to = setTimeout(() => {
                            if (!settled) {
                                settled = true;
                                try {
                                    logger.warn('[Admin Preview] Count timed out', {
                                        source: label,
                                        timeoutMs: ms,
                                    });
                                } catch (_) {
                                    /* noop */
                                }
                                resolve(null);
                            }
                        }, ms);
                        promise
                            .then(v => {
                                if (!settled) {
                                    settled = true;
                                    clearTimeout(to);
                                    resolve(v);
                                }
                            })
                            .catch(e => {
                                try {
                                    if (isDebug)
                                        logger.debug('[Admin Preview] Count failed', {
                                            source: label,
                                            error: e?.message,
                                        });
                                } catch (_) {
                                    /* noop */
                                }
                                if (!settled) {
                                    settled = true;
                                    clearTimeout(to);
                                    resolve(null);
                                }
                            });
                    });
                const {
                    plex = {},
                    jellyfin = {},
                    // Source-specific filters
                    filtersPlex = {},
                    filtersJellyfin = {},
                } = req.body || {};

                const serverOf = type =>
                    (config.mediaServers || []).find(s => s.enabled && s.type === type);
                const plexServer = serverOf('plex');
                const jellyfinServer = serverOf('jellyfin');
                const { countPlexTitles, countJellyfinTitles } = require('../utils/filter-count');
                const rtMinScore =
                    Number(/** @type {any} */ (config).rottenTomatoesMinimumScore) || 0;

                const [plexCount, jfCount] = await Promise.all([
                    plexServer
                        ? withTimeout(
                              countPlexTitles(plexServer, plex, filtersPlex, {
                                  getClient: getPlexClient,
                                  getLibraries: getPlexLibraries,
                                  rtMinScore,
                              }),
                              timeoutMs,
                              'plex'
                          )
                        : 0,
                    jellyfinServer
                        ? withTimeout(
                              countJellyfinTitles(jellyfinServer, jellyfin, filtersJellyfin, {
                                  getClient: getJellyfinClient,
                                  getLibraries: getJellyfinLibraries,
                                  rtMinScore,
                              }),
                              timeoutMs,
                              'jellyfin'
                          )
                        : 0,
                ]);

                if (isDebug) {
                    try {
                        logger.debug('[Admin Preview] Computed counts', {
                            counts: { plex: plexCount, jellyfin: jfCount },
                        });
                    } catch (_) {
                        /* fire-and-forget */
                    }
                }
                // Optional perf trace output and Server-Timing header
                if (perfTrace) {
                    try {
                        const totalMs = Date.now() - reqStart;
                        res.setHeader('Server-Timing', `total;dur=${totalMs}`);
                        logger.info('[Admin Preview][perf]', {
                            totalMs,
                            result: { plex: plexCount, jellyfin: jfCount },
                        });
                    } catch (_) {
                        /* noop */
                    }
                }
                const payload = { success: true, counts: { plex: plexCount, jellyfin: jfCount } };
                if (cacheKey) {
                    // Cache for 60 seconds to reduce load during filter configuration. A server
                    // that did not answer now may do so the next time.
                    if (plexCount !== null && jfCount !== null)
                        adminFilterPreviewCache.set(cacheKey, { ts: Date.now(), value: payload });
                    try {
                        res.setHeader('X-Preview-Cache', 'miss');
                    } catch (_) {
                        /* ignore header set failure */
                    }
                }
                res.json(payload);
            } catch (e) {
                if (isDebug)
                    logger.debug('[Admin Preview] Error computing filtered counts', {
                        error: e?.message,
                    });
                res.status(500).json({
                    success: false,
                    error: 'Failed to compute filtered counts',
                });
            }
        })
    );

    // @ts-ignore - Custom method on router
    router.clearCounts = () => adminFilterPreviewCache.clear();

    return router;
};
