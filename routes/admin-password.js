/**
 * Changing the password of the admin
 */

const bcrypt = require('bcrypt');
const express = require('express');
const { authLimiter } = require('../middleware/rateLimiter');
const { ApiError } = require('../utils/errors');
const logger = require('../utils/logger');

/**
 * @param {Object} deps - Dependencies
 * @param {import('express').RequestHandler} deps.isAuthenticated - Admin login check
 * @param {Function} deps.asyncHandler - Async error wrapper
 * @param {boolean} deps.isDebug - Debug mode
 * @param {Function} deps.writeEnvFile
 * @returns {express.Router} Router
 */
module.exports = function createAdminPasswordRouter({
    isAuthenticated,
    asyncHandler,
    isDebug,
    writeEnvFile,
}) {
    const router = express.Router();

    /**
     * @swagger
     * /api/admin/change-password:
     *   post:
     *     summary: Change the admin password
     *     description: Allows the user to change their own admin password.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             $ref: '#/components/schemas/ChangePasswordRequest'
     *     responses:
     *       200:
     *         description: Password successfully changed.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/AdminApiResponse'
     *       400:
     *         description: Required fields missing or new passwords do not match.
     *       401:
     *         description: Current password is incorrect.
     */
    router.post(
        '/api/admin/change-password',
        authLimiter,
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        express.json(),
        asyncHandler(async (req, res) => {
            if (isDebug) logger.debug('[Admin API] Received request to change password.');
            const { currentPassword, newPassword, confirmPassword } = req.body || {};

            if (!currentPassword || !newPassword || !confirmPassword) {
                if (isDebug) logger.debug('[Admin API] Password change failed: missing fields.');
                throw new ApiError(400, 'All password fields are required.');
            }

            if (
                ![currentPassword, newPassword, confirmPassword].every(v => typeof v === 'string')
            ) {
                throw new ApiError(400, 'All password fields must be text.');
            }

            if (newPassword !== confirmPassword) {
                if (isDebug)
                    logger.debug('[Admin API] Password change failed: new passwords do not match.');
                throw new ApiError(400, 'New password and confirmation do not match.');
            }

            if (newPassword.length < 8) {
                if (isDebug)
                    logger.debug('[Admin API] Password change failed: new password too short.');
                throw new ApiError(400, 'New password must be at least 8 characters long.');
            }

            const isValidPassword = await bcrypt.compare(
                currentPassword,
                // The setup wizard and a password reset change this while the server runs
                process.env.ADMIN_PASSWORD_HASH || ''
            );
            if (!isValidPassword) {
                if (isDebug)
                    logger.debug('[Admin API] Password change failed: incorrect current password.');
                throw new ApiError(401, 'Incorrect current password.');
            }

            const newPasswordHash = await bcrypt.hash(newPassword, 10);
            await writeEnvFile({ ADMIN_PASSWORD_HASH: newPasswordHash });

            // Update in-memory cache immediately - no restart needed
            process.env.ADMIN_PASSWORD_HASH = newPasswordHash;

            if (isDebug)
                logger.debug(
                    '[Admin API] Password changed successfully (no restart required). Invalidating current session for security.'
                );

            // For security, destroy the current session after a password change,
            // forcing the user to log in again with their new credentials.
            const session = /** @type {any} */ (req).session;
            session?.destroy(err => {
                if (err) {
                    if (isDebug)
                        logger.error(
                            '[Admin API] Error destroying session after password change:',
                            err
                        );
                    // Even if session destruction fails, the password change was successful.
                    // We proceed but log the error.
                }
                res.json({
                    message:
                        'Password changed successfully. You have been logged out for security and will need to log in again.',
                });
            });
        })
    );

    return router;
};
