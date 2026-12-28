/**
 * Whether the titles are being read, and a way out when that hangs
 */

const express = require('express');
const logger = require('../utils/logger');

/**
 * @param {Object} deps - Dependencies
 * @param {Object} deps.config - Config instance
 * @param {import('express').RequestHandler} deps.isAuthenticated - Admin login check
 * @param {Function} deps.asyncHandler - Async error wrapper
 * @param {Function} deps.getPlaylistCache
 * @param {Function} deps.isPlaylistRefreshing
 * @param {Function} deps.getRefreshStartTime
 * @param {Function} deps.resetRefreshState
 * @returns {express.Router} Router
 */
module.exports = function createAdminRefreshStateRouter({
    config,
    isAuthenticated,
    asyncHandler,
    getPlaylistCache,
    isPlaylistRefreshing,
    getRefreshStartTime,
    resetRefreshState,
}) {
    const router = express.Router();

    /**
     * @swagger
     * /api/admin/reset-refresh:
     *   post:
     *     summary: Reset stuck playlist refresh state
     *     description: Force-reset the playlist refresh state if it gets stuck
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Refresh state has been reset successfully
     */
    router.post(
        '/api/admin/reset-refresh',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            logger.info('Admin refresh reset requested', {
                action: 'admin_refresh_reset',
                wasRefreshing: isPlaylistRefreshing(),
                stuckDuration: getRefreshStartTime()
                    ? `${Date.now() - getRefreshStartTime()}ms`
                    : 'none',
            });

            // Force reset the refresh state
            resetRefreshState();

            res.json({
                success: true,
                message:
                    'Playlist refresh state has been reset. You can now trigger a new refresh.',
            });
        })
    );

    /**
     * @swagger
     * /reset-refresh:
     *   get:
     *     summary: Reset stuck playlist refresh state
     *     description: |
     *       User-friendly endpoint to reset stuck refresh state.
     *       Returns an HTML page with reset confirmation.
     *       Can be opened in a browser that is logged in to the admin panel.
     *     tags: ['Utilities']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       401:
     *         description: Login required
     *       200:
     *         description: HTML page confirming refresh state reset
     *         content:
     *           text/html:
     *             schema:
     *               type: string
     *               example: |
     *                 <!DOCTYPE html>
     *                 <html>
     *                 <body>
     *                   <h1>🔄 Refresh Reset</h1>
     *                   <p>✅ Playlist refresh state has been reset successfully!</p>
     *                 </body>
     *                 </html>
     */
    /**
     * User-friendly endpoint to reset stuck refresh state
     * Can be accessed directly in browser: /reset-refresh
     */
    router.get(
        '/reset-refresh',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            const isRefreshing = isPlaylistRefreshing();
            const refreshStartTime = getRefreshStartTime();

            logger.info('User reset refresh requested via GET', {
                action: 'user_refresh_reset',
                wasRefreshing: isRefreshing,
                stuckDuration: refreshStartTime ? `${Date.now() - refreshStartTime}ms` : 'none',
            });

            // Force reset the refresh state
            const wasStuck = isRefreshing;
            resetRefreshState();

            // Return HTML response for browser users
            const html = `<!DOCTYPE html>
<html>
<head>
    <title>Posterrama - Refresh Reset</title>
    <style>
        body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 40px; text-align: center; }
        .container { max-width: 500px; margin: 0 auto; }
        .success { color: #28a745; }
        .info { color: #6c757d; margin-top: 20px; }
        .button { background: #007bff; color: white; padding: 10px 20px; text-decoration: none; border-radius: 5px; display: inline-block; margin-top: 20px; }
    </style>
</head>
<body>
    <div class="container">
        <h1>🔄 Refresh Reset</h1>
        <p class="success">✅ Playlist refresh state has been reset successfully!</p>
        ${wasStuck ? '<p><strong>Status:</strong> Stuck refresh was detected and cleared.</p>' : '<p><strong>Status:</strong> No stuck state detected.</p>'}
        <p class="info">You can now refresh the screensaver or wait for automatic refresh.</p>
        <a href="/" class="button">Go to Screensaver</a>
        <a href="/admin" class="button">Go to Admin Panel</a>
    </div>
</body>
</html>`;

            res.send(html);
        })
    );

    /**
     * @swagger
     * /api/admin/debug-cache:
     *   get:
     *     summary: Debug cache status and configuration
     *     tags: ['Admin']
     *     security:
     *       - sessionAuth: []
     *     responses:
     *       200:
     *         description: Cache debug information
     *       401:
     *         description: Unauthorized
     */
    router.get(
        '/api/admin/debug-cache',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            const userAgent = req.get('user-agent') || '';
            const isMobile = /Mobile|Android|iPhone|iPad/i.test(userAgent);

            const { cache: playlistCache, timestamp: cacheTimestamp } = getPlaylistCache();
            const isRefreshing = isPlaylistRefreshing();

            res.json({
                cache: {
                    itemCount: playlistCache ? playlistCache.length : null,
                    isNull: playlistCache === null,
                    isRefreshing,
                    timestamp: cacheTimestamp,
                    age: cacheTimestamp ? Date.now() - cacheTimestamp : null,
                },
                request: {
                    userAgent: userAgent.substring(0, 100),
                    isMobile,
                },
                config: {
                    mediaServers: config.mediaServers?.map(s => ({
                        name: s.name,
                        enabled: s.enabled,
                        type: s.type,
                        genreFilter: s.genreFilter,
                        movieCount: s.movieCount,
                        showCount: s.showCount,
                        movieLibraryNames: s.movieLibraryNames,
                        showLibraryNames: s.showLibraryNames,
                    })),
                    tmdbSource: config.tmdbSource
                        ? {
                              enabled: config.tmdbSource.enabled,
                              genreFilter: config.tmdbSource.genreFilter,
                              movieCount: config.tmdbSource.movieCount,
                              showCount: config.tmdbSource.showCount,
                          }
                        : null,
                },
            });
        })
    );

    return router;
};
