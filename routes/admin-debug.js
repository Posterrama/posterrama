/**
 * The titles as the server has them in memory, only in debug mode
 */

const express = require('express');
const { NotFoundError } = require('../utils/errors');

/**
 * @param {Object} deps - Dependencies
 * @param {import('express').RequestHandler} deps.isAuthenticated - Admin login check
 * @param {Function} deps.asyncHandler - Async error wrapper
 * @param {boolean} deps.isDebug - Debug mode
 * @param {Function} deps.getPlaylistCache
 * @returns {express.Router} Router
 */
module.exports = function createAdminDebugRouter({
    isAuthenticated,
    asyncHandler,
    isDebug,
    getPlaylistCache,
}) {
    const router = express.Router();

    /**
     * @swagger
     * /admin/debug:
     *   get:
     *     summary: Retrieve debug information
     *     description: >
     *       Returns the raw data of all items in the current *cached* playlist.
     *       This endpoint is only available when debug mode is enabled in the .env file.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: The raw data from the playlist.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/DebugResponse'
     *       404:
     *         description: Not found (if debug mode is disabled).
     */
    router.get(
        '/admin/debug',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            if (!isDebug) {
                throw new NotFoundError(
                    'Debug endpoint is only available when debug mode is enabled.'
                );
            }
            // Use the existing cache to inspect the current state, which is more useful for debugging.
            // Calling getPlaylistMedia() would fetch new data every time, which is not what the note implies.
            const { cache: playlistCache } = getPlaylistCache();
            const allMedia = playlistCache || [];

            res.json({
                note: 'This endpoint returns the raw data for all media items currently in the *cached* playlist. This reflects what the front-end is using.',
                playlist_item_count: allMedia.length,
                playlist_items_raw: allMedia.map(m => m?._raw).filter(Boolean), // Filter out items without raw data
            });
        })
    );

    return router;
};
