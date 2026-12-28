/**
 * Small questions about the server: is it running, and where do its files come from
 */

const express = require('express');

/**
 * @param {Object} deps - Dependencies
 * @param {import('express').Express} deps.app - The app, which answers /health
 * @param {string} deps.assetVersion - Version of the files in public/
 * @returns {express.Router} Router
 */
module.exports = function createAppInfoRouter({ app, assetVersion }) {
    const router = express.Router();

    /**
     * @swagger
     * /api/health:
     *   get:
     *     summary: Health check endpoint (API alias)
     *     description: Backward-compatible alias that forwards to /health. See /health documentation for full details.
     *     tags: ['System']
     *     parameters:
     *       - in: query
     *         name: detailed
     *         schema:
     *           type: boolean
     *         description: Return detailed health information
     *     responses:
     *       200:
     *         description: Health status
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 status:
     *                   type: string
     *                 timestamp:
     *                   type: string
     */
    router.get('/api/health', (req, res, next) => {
        // Re-use existing /health handler logic by forwarding internally
        req.url = '/health' + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '');
        req.originalUrl = '/health';
        app._router.handle(req, res, next);
    });

    // Compatibility endpoint: older cached clients may still probe this route.
    // Posterrama now always serves static assets from public/.

    /**
     * @swagger
     * /api/frontend/static-dir:
     *   get:
     *     summary: Get static assets mode (compatibility)
     *     description: Returns information about where Posterrama serves frontend static assets from.
     *     tags: ['Frontend']
     *     security: []
     *     deprecated: true
     *     responses:
     *       200:
     *         description: Static asset configuration
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 mode:
     *                   type: string
     *                 publicDir:
     *                   type: string
     *                 assetVersion:
     *                   type: string
     *             example:
     *               mode: public
     *               publicDir: public
     *               assetVersion: "3.0.0"
     */
    router.get('/api/frontend/static-dir', (req, res) => {
        res.json({
            mode: 'public',
            publicDir: 'public',
            assetVersion,
        });
    });

    /**
     * @swagger
     * /api/test/clear-logs:
     *   get:
     *     summary: Clear in-memory captured logs (test only)
     *     description: Clears the in-memory logger ring buffer used by the admin UI. Test / internal use only.
     *     tags: [Test]
     *     x-internal: true
     *     responses:
     *       200:
     *         description: Successfully cleared memory logs
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 success:
     *                   type: boolean
     *                 message:
     *                   type: string
     *                 beforeCount:
     *                   type: integer
     *                 afterCount:
     *                   type: integer
     *       500:
     *         description: Server error clearing logs
     */

    /**
     * @swagger
     * /api/test/generate-logs:
     *   get:
     *     summary: Generate synthetic log entries (test only)
     *     description: Generates a batch of synthetic log entries for UI/testing purposes. Internal use only.
     *     tags: [Test]
     *     x-internal: true
     *     parameters:
     *       - in: query
     *         name: count
     *         schema:
     *           type: integer
     *           default: 10
     *           maximum: 1000
     *         description: Number of test log entries to generate (max 1000)
     *     responses:
     *       200:
     *         description: Logs generated successfully
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 success:
     *                   type: boolean
     *                 message:
     *                   type: string
     *                 count:
     *                   type: integer
     *                 memoryLogsCount:
     *                   type: integer
     *       500:
     *         description: Server error generating logs
     */

    return router;
};
