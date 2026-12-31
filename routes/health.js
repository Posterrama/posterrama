/**
 * Health Check Routes
 *
 * Endpoints for application health monitoring and status checks.
 */

const express = require('express');
const router = express.Router();
const { getBasicHealth, getDetailedHealth } = require('../utils/healthCheck');
const { isAdminRequest } = require('../lib/auth-helpers');

// Async handler wrapper
const asyncHandler = fn => (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
};

/** Anybody may know how it goes, but not the names, places and addresses behind it */
const withoutDetails = health => ({
    ...health,
    checks: health.checks?.map(({ name, status }) => ({ name, status })),
});

/**
 * @swagger
 * /health:
 *   get:
 *     summary: Health Check Endpoint
 *     description: >
 *       Health check endpoint that returns basic service status by default.
 *       Use ?detailed=true query parameter for comprehensive health checks
 *       including configuration validation, filesystem access, and media server connectivity.
 *       Without a login each check only says its name and status.
 *     tags: ['Public API']
 *     parameters:
 *       - in: query
 *         name: detailed
 *         schema:
 *           type: boolean
 *           default: false
 *         description: Whether to perform detailed health checks
 *     responses:
 *       200:
 *         description: Health check completed
 *         content:
 *           application/json:
 *             schema:
 *               oneOf:
 *                 - $ref: '#/components/schemas/BasicHealthResponse'
 *                 - $ref: '#/components/schemas/HealthCheckResponse'
 */
router.get(
    '/health',
    asyncHandler(async (req, res) => {
        const detailed = req.query.detailed === 'true';

        if (detailed) {
            const health = await getDetailedHealth();
            res.json(isAdminRequest(req) ? health : withoutDetails(health));
        } else {
            const health = getBasicHealth();
            res.json(health);
        }
    })
);

/**
 * @swagger
 * /api/health:
 *   get:
 *     summary: Health check endpoint (alias)
 *     description: Backward-compatible alias for /health. Returns basic health status or detailed diagnostics.
 *     tags: ['System']
 *     parameters:
 *       - in: query
 *         name: detailed
 *         schema:
 *           type: boolean
 *         description: If true, returns detailed health information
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
 *                   enum: [ok, degraded, error]
 *                 timestamp:
 *                   type: string
 *                   format: date-time
 */
router.get('/api/health', (req, res, next) => {
    // Re-use existing /health handler logic
    req.query = req.query || {};
    const detailed = req.query.detailed === 'true';

    if (detailed) {
        getDetailedHealth()
            .then(health => res.json(health))
            .catch(next);
    } else {
        const health = getBasicHealth();
        res.json(health);
    }
});

module.exports = router;
