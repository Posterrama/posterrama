/**
 * Reads the titles of all sources again
 */

const express = require('express');
const logger = require('../utils/logger');

/**
 * @param {Object} deps - Dependencies
 * @param {import('express').RequestHandler} deps.isAuthenticated - Admin login check
 * @param {Function} deps.asyncHandler - Async error wrapper
 * @param {boolean} deps.isDebug - Debug mode
 * @param {Object} deps.cacheManager - Answers in memory
 * @param {Function} deps.getPlaylistCache
 * @param {Function} deps.isPlaylistRefreshing
 * @param {Function} deps.refreshPlaylistCache
 * @returns {express.Router} Router
 */
module.exports = function createAdminRefreshMediaRouter({
    isAuthenticated,
    asyncHandler,
    isDebug,
    cacheManager,
    getPlaylistCache,
    isPlaylistRefreshing,
    refreshPlaylistCache,
}) {
    const router = express.Router();

    /** What the last refresh of the playlist gave, for the admin */
    function describePlaylist() {
        const {
            cache,
            timestamp,
            errors = [],
            missingLibraries = [],
            libraryCounts = [],
        } = getPlaylistCache();
        const serious = errors.filter(e => !e.minor);
        const failed = [...new Set(serious.map(e => e.source))];
        // Without the messages: these can hold an address
        const failures = serious
            .filter(
                (e, i) => i === serious.findIndex(o => o.source === e.source && o.type === e.type)
            )
            .map(({ source, type, since }) => ({ source, type, since }));
        return {
            itemCount: cache ? cache.length : 0,
            lastRefresh: timestamp || null,
            ...(failed.length && { failedSources: failed, failures }),
            missingLibraries,
            libraryCounts,
        };
    }

    /**
     * @swagger
     * /api/admin/refresh-media:
     *   get:
     *     summary: State of the media playlist
     *     description: >
     *       Tells whether the playlist is being refreshed and what the last refresh gave: failed
     *       sources, chosen libraries that no longer exist, and per server how many titles pass the
     *       filters (available) and how many of those are in the playlist (used).
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: The state of the playlist
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/MediaPlaylistState'
     *   post:
     *     summary: Force an immediate refresh of the media playlist
     *     description: >
     *       Manually starts the process to fetch media from all configured servers, or joins the
     *       refresh that is already running. The API responds when the refresh is complete.
     *       This endpoint is secured and requires an active admin session.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: The playlist has been successfully refreshed.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/RefreshMediaResponse'
     */
    router.get(
        '/api/admin/refresh-media',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        (req, res) => {
            res.json({ refreshing: isPlaylistRefreshing(), ...describePlaylist() });
        }
    );
    router.post(
        '/api/admin/refresh-media',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            if (isDebug)
                logger.debug('[Admin API] Received request to force-refresh media playlist.');

            // Clear media cache before refreshing
            const cleared = cacheManager.clear('media');
            logger.info('Media cache cleared before refresh', { cleared });

            isPlaylistRefreshing(); // Gives up on a refresh that hangs
            await refreshPlaylistCache({ reason: 'manual' });

            const playlist = describePlaylist();
            const { itemCount, failedSources: failed = [] } = playlist;
            const message = failed.length
                ? `Could not read everything from ${failed.join(', ')}. ${itemCount} items available.`
                : `Media playlist successfully refreshed. ${itemCount} items found. Cache cleared: ${cleared} entries.`;
            if (isDebug) logger.debug(`[Admin API] ${message}`);

            res.json({
                success: failed.length === 0 || itemCount > 0,
                message,
                cacheCleared: cleared,
                ...playlist,
            });
        })
    );

    return router;
};
