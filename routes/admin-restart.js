/**
 * Starting the server again from the admin
 */

const { exec } = require('child_process');
const express = require('express');
const env = require('../config/environment');
const ecosystemConfig = require('../ecosystem.config.js');
const logger = require('../utils/logger');

/**
 * @param {Object} deps - Dependencies
 * @param {import('express').RequestHandler} deps.adminAuth - Admin login check
 * @returns {express.Router} Router
 */
module.exports = function createAdminRestartRouter({ adminAuth }) {
    const router = express.Router();

    /**
     * @swagger
     * /api/admin/restart-app:
     *   post:
     *     summary: Restart the Posterrama application
     *     description: >
     *       Triggers a safe application restart. When running under PM2, the process
     *       is restarted using PM2 with --update-env to ensure fresh environment variables.
     *       The endpoint responds immediately to avoid client timeouts while the process
     *       restarts in the background. The admin UI will poll /health until the server
     *       is back online.
     *     tags: ['Admin', 'Operations']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Restart initiated
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 ok:
     *                   type: boolean
     *                   example: true
     *                 restarting:
     *                   type: boolean
     *                   example: true
     *       401:
     *         description: Unauthorized (admin only)
     */
    // @ts-ignore - Express router overload with middleware
    router.post('/api/admin/restart-app', adminAuth, (req, res) => {
        try {
            // Respond immediately so the client can start polling /health
            res.setHeader('Cache-Control', 'no-store');
            res.json({ ok: true, restarting: true });
        } catch (_) {
            // Even if response fails, still attempt restart below
        }

        // Defer actual restart a moment to allow response to flush
        setTimeout(() => {
            try {
                const name =
                    (ecosystemConfig?.apps && ecosystemConfig.apps[0]?.name) || 'posterrama';
                const underPm2 = env.pm2.isEnabled();
                if (underPm2) {
                    const cmd = `pm2 restart ${name} --update-env || pm2 start ecosystem.config.js`;
                    exec(cmd, (err, stdout, stderr) => {
                        if (err) {
                            try {
                                logger.warn('[Admin Restart] PM2 command failed', {
                                    error: err.message,
                                    stdout: (stdout || '').slice(0, 500),
                                    stderr: (stderr || '').slice(0, 500),
                                });
                            } catch (_) {
                                // best-effort logging
                            }
                            return;
                        }
                        try {
                            logger.info('[Admin Restart] Restart command issued via PM2');
                        } catch (_) {
                            // best-effort logging
                        }
                    });
                } else {
                    // Not under PM2: exit and rely on nodemon/systemd/supervisor to restart (or manual)
                    try {
                        logger.info('[Admin Restart] Exiting process to trigger external restart');
                    } catch (_) {
                        // best-effort logging
                    }
                    const timeoutConfig = require('../config/');
                    setTimeout(
                        () => process.exit(0),
                        timeoutConfig.getTimeout('processGracefulShutdown')
                    );
                }
            } catch (e) {
                try {
                    logger.error('[Admin Restart] Unexpected failure', { error: e?.message });
                } catch (_) {
                    // best-effort logging
                }
                if (!env.pm2.isEnabled()) {
                    const timeoutConfig2 = require('../config/');
                    setTimeout(
                        () => process.exit(0),
                        timeoutConfig2.getTimeout('processGracefulShutdown')
                    );
                }
            }
        }, 200);
    });

    return router;
};
