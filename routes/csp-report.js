/**
 * Browsers report here what the security policy stopped
 */

const express = require('express');
const logger = require('../utils/logger');
const { createLogLimit, short } = require('../utils/logLimit');

/**
 * @returns {express.Router} Router
 */
module.exports = function createCspReportRouter() {
    const router = express.Router();
    const mayLog = createLogLimit('reports of browsers', { max: 10 });

    // Minimal CSP violation report endpoint
    // Accepts both deprecated report-uri (application/csp-report) and modern report-to (application/reports+json)
    const cspReportJson = express.json({
        limit: '50kb',
        type: req => {
            const ct = (req.headers['content-type'] || '').toLowerCase();
            return (
                ct.includes('application/csp-report') ||
                ct.includes('application/reports+json') ||
                ct.includes('application/json')
            );
        },
    });

    /**
     * @swagger
     * /csp-report:
     *   post:
     *     summary: Receive CSP violation reports
     *     description: Accepts Content Security Policy violation reports from browsers to monitor security issues
     *     tags: ['Security']
     *     requestBody:
     *       required: true
     *       content:
     *         application/csp-report:
     *           schema:
     *             type: object
     *         application/reports+json:
     *           schema:
     *             type: array
     *             items:
     *               type: object
     *         application/json:
     *           schema:
     *             type: object
     *     responses:
     *       204:
     *         description: Report received and logged
     *       400:
     *         description: Invalid report format
     */
    router.post('/csp-report', cspReportJson, (req, res) => {
        // Anybody can send these
        if (!mayLog()) return res.status(204).end();
        try {
            let report = req.body;
            // Old-style: { "csp-report": { ... } }
            if (report && report['csp-report']) report = report['csp-report'];
            // New-style Report-To batches: [ { type: 'csp-violation', body: {...} }, ... ]
            if (Array.isArray(report)) {
                const first = report.find(r => r?.type?.includes('csp')) || report[0];
                report = first?.body || first || {};
            }

            // With every field short, so that what was stopped is always in it
            const safe = JSON.stringify(report || {}, (_key, value) =>
                typeof value === 'string' ? short(value) : value
            );
            logger.warn('CSP Violation Report', { report: short(safe, 2000) });
        } catch (e) {
            logger.warn('CSP Violation Report (unparseable)', { error: e.message });
        }
        // Always respond 204 No Content to avoid probing
        res.status(204).end();
    });

    return router;
};
