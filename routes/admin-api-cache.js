/**
 * How often the answers in memory could be used
 */

const express = require('express');
const { apiCache, cacheMiddleware: apiCacheMiddleware } = require('../middleware/cache');
const {
    validationRules,
    createValidationMiddleware: newValidationMiddleware,
} = require('../middleware/validation');

/**
 * @param {Object} deps - Dependencies
 * @param {import('express').RequestHandler} deps.isAuthenticated - Admin login check
 * @returns {express.Router} Router
 */
module.exports = function createAdminApiCacheRouter({ isAuthenticated }) {
    const router = express.Router();

    // API cache stats endpoint (admin only)
    /**
     * @swagger
     * /api/admin/cache/stats:
     *   get:
     *     summary: Get API cache statistics
     *     description: Retrieve detailed statistics about API cache performance and usage
     *     tags: ['Cache']
     *     security:
     *       - sessionAuth: []
     *     responses:
     *       200:
     *         description: Cache statistics
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 success:
     *                   type: boolean
     *                 data:
     *                   type: object
     *                   description: Cache statistics data
     *       401:
     *         description: Unauthorized
     *       403:
     *         description: Forbidden - Admin role required
     */
    router.get(
        '/api/admin/cache/stats',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        newValidationMiddleware(validationRules.adminRequest),
        apiCacheMiddleware.short,
        (req, res) => {
            const stats = apiCache.getStats();
            res.json({
                success: true,
                data: stats,
            });
        }
    );

    return router;
};
