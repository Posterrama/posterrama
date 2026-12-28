/**
 * Settings of the measurements
 */

const express = require('express');

/**
 * @param {Object} deps - Dependencies
 * @param {Object} deps.metricsManager - Collects the measurements
 * @param {import('express').RequestHandler} deps.isAuthenticated - Admin login check
 * @returns {express.Router} Router
 */
module.exports = function createAdminMetricsConfigRouter({ metricsManager, isAuthenticated }) {
    const router = express.Router();

    /**
     * @swagger
     * /api/v1/admin/metrics/config:
     *   post:
     *     summary: Update metrics configuration
     *     description: Updates the metrics collection configuration
     *     tags: ['Metrics', 'Admin']
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               enabled:
     *                 type: boolean
     *                 description: Enable or disable metrics collection
     *               collectInterval:
     *                 type: number
     *                 description: Metrics collection interval in milliseconds
     *               retentionPeriod:
     *                 type: number
     *                 description: How long to retain metrics data in milliseconds
     *               endpoints:
     *                 type: object
     *                 description: Per-endpoint configuration
     *     responses:
     *       200:
     *         description: Configuration updated successfully
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 success:
     *                   type: boolean
     *                   example: true
     *                 config:
     *                   type: object
     *                   description: Updated configuration
     *       400:
     *         description: Invalid configuration
     */
    // @ts-ignore - Express router overload with middleware
    router.post('/api/v1/admin/metrics/config', isAuthenticated, express.json(), (req, res) => {
        try {
            const { enabled, collectInterval, retentionPeriod, endpoints } = req.body;

            // Validate configuration
            const config = {};
            if (typeof enabled === 'boolean') config.enabled = enabled;
            if (typeof collectInterval === 'number' && collectInterval > 0)
                config.collectInterval = collectInterval;
            if (typeof retentionPeriod === 'number' && retentionPeriod > 0)
                config.retentionPeriod = retentionPeriod;
            if (endpoints && typeof endpoints === 'object') config.endpoints = endpoints;

            metricsManager.updateConfig(config);
            res.json({ success: true, config });
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    });

    return router;
};
