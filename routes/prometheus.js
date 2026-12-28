/**
 * Measurements in the format of Prometheus
 */

const express = require('express');
const logger = require('../utils/logger');

/**
 * @param {Object} deps - Dependencies
 * @param {Object} deps.metricsManager - Collects the measurements
 * @param {import('express').RequestHandler} deps.metricsAuth - Login check without redirects
 * @returns {express.Router} Router
 */
module.exports = function createPrometheusRouter({ metricsManager, metricsAuth }) {
    const router = express.Router();

    /**
     * @openapi
     * /metrics:
     *   get:
     *     tags:
     *       - Monitoring
     *     summary: Prometheus metrics endpoint
     *     description: |
     *       Exposes server metrics in Prometheus format for monitoring and alerting.
     *       Includes default metrics (CPU, memory, event loop) and custom metrics
     *       (cache, HTTP, WebSocket, source APIs, devices).
     *
     *       Authentication required: admin session or API token (Bearer / X-API-Key).
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Prometheus metrics in text format
     *         content:
     *           text/plain:
     *             example: |
     *               # HELP posterrama_http_requests_total Total HTTP requests
     *               # TYPE posterrama_http_requests_total counter
     *               posterrama_http_requests_total{method="GET",path="/api/media",status="200"} 42
     *       401:
     *         description: Unauthorized
     */
    router.get('/metrics', metricsAuth, async (req, res) => {
        try {
            const contentType = metricsManager.getPrometheusContentType();
            const metricsText = await metricsManager.getPrometheusMetrics();

            res.setHeader('Content-Type', contentType);
            res.send(metricsText);
        } catch (err) {
            logger.error('Failed to generate Prometheus metrics:', err);
            res.status(500).send('Error generating metrics');
        }
    });

    return router;
};
