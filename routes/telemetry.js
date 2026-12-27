/**
 * Error reports from browsers (public/error-handler.js)
 */

const express = require('express');
const logger = require('../utils/logger');
const { createRateLimiter } = require('../middleware/rateLimiter');

/** One line of plain text: no control characters, no markup, no query strings (may hold keys) */
function clean(value, maxLength) {
    if (typeof value !== 'string' && typeof value !== 'number') return undefined;
    return (
        String(value)
            .slice(0, 4000)
            .replace(/(https?:\/\/[^\s?#]*)[?#][^\s)]*/gi, '$1')
            // eslint-disable-next-line no-control-regex
            .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
            .replace(/[<>]/g, '')
            .slice(0, maxLength)
            .trim() || undefined
    );
}

/**
 * @returns {express.Router} Router
 */
module.exports = function createTelemetryRouter() {
    const router = express.Router();
    const limiter = createRateLimiter(
        10 * 60 * 1000,
        30,
        'Too many error reports. Please try again later.'
    );

    /**
     * @swagger
     * /api/telemetry/error:
     *   post:
     *     summary: Report a browser error
     *     description: |
     *       Writes an error from a display or admin page to the server log. Fields are shortened,
     *       query strings are removed, and at most 30 reports per 10 minutes are accepted per client.
     *     tags: ['Diagnostics']
     *     security: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required: [message]
     *             properties:
     *               message:
     *                 type: string
     *               type:
     *                 type: string
     *               stack:
     *                 type: string
     *               url:
     *                 type: string
     *     responses:
     *       204:
     *         description: Report accepted
     *       400:
     *         description: No message in the report
     *       413:
     *         description: Report is larger than 10 kB
     *       429:
     *         description: Too many reports
     */
    router.post('/api/telemetry/error', limiter, express.json({ limit: '10kb' }), (req, res) => {
        const report = req.body && typeof req.body === 'object' ? req.body : {};
        const message = clean(report.message, 300);
        if (!message) return res.status(400).json({ error: 'message_required' });

        logger.warn('[Browser] Error reported by a page', {
            message,
            type: clean(report.type, 60),
            page: clean(report.url, 200),
            file: clean(report.filename, 200),
            line: clean(report.lineno, 10),
            stack: clean(report.stack, 600),
            userAgent: clean(req.get('user-agent'), 150),
            ip: req.ip,
        });
        res.status(204).end();
    });

    return router;
};
