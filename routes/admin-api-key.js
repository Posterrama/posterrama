/**
 * The key with which other programs use the API
 */

const crypto = require('crypto');
const express = require('express');
const logger = require('../utils/logger');

/**
 * @param {Object} deps - Dependencies
 * @param {import('express').RequestHandler} deps.isAuthenticated - Admin login check
 * @param {Function} deps.asyncHandler - Async error wrapper
 * @param {boolean} deps.isDebug - Debug mode
 * @param {Function} deps.writeEnvFile
 * @returns {express.Router} Router
 */
module.exports = function createAdminApiKeyRouter({
    isAuthenticated,
    asyncHandler,
    isDebug,
    writeEnvFile,
}) {
    const router = express.Router();

    /**
     * @swagger
     * /api/admin/api-key:
     *   get:
     *     summary: Get the current API key
     *     description: Retrieves the currently configured API access key. This is only returned to an authenticated admin session.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: The API key.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 apiKey:
     *                   type: string
     *                   nullable: true
     */
    // @ts-ignore - Express router overload with middleware
    router.get('/api/admin/api-key', isAuthenticated, (req, res) => {
        const apiKey = process.env.API_ACCESS_TOKEN || null;
        res.json({ apiKey });
    });
    /**
     * @swagger
     * /api/admin/api-key/status:
     *   get:
     *     summary: Check the API key status
     *     description: Indicates whether an API access key is currently configured in the application.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: The API key status.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 hasKey:
     *                   type: boolean
     *                   description: Whether an API key is currently configured.
     *                   example: true
     */
    // @ts-ignore - Express router overload with middleware
    router.get('/api/admin/api-key/status', isAuthenticated, (req, res) => {
        const hasKey = Boolean(process.env.API_ACCESS_TOKEN);
        res.json({ hasKey });
    });

    /**
     * @swagger
     * /api/admin/api-key/generate:
     *   post:
     *     summary: Generate a new API key
     *     description: >
     *       Generates a new, cryptographically secure API access token and stores it in the .env file
     *       and overwrites any existing key. The new key is returned ONCE ONLY.
     *       Store it securely, as it cannot be retrieved again.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: The newly generated API key.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/ApiKeyResponse'
     */
    router.post(
        '/api/admin/api-key/generate',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            const newApiKey = crypto.randomBytes(32).toString('hex');
            await writeEnvFile({ API_ACCESS_TOKEN: newApiKey });

            // No restart needed - .env file is updated and key is immediately available
            if (isDebug) logger.debug('[Admin API] New API Access Token generated and saved.');
            res.json({
                apiKey: newApiKey,
                message:
                    'New API key generated. This is the only time it will be shown. Please save it securely.',
            });
        })
    );

    /**
     * @swagger
     * /api/admin/api-key/revoke:
     *   post:
     *     summary: Revoke current API key
     *     description: Removes the current API access token from the configuration, making it unusable.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Confirmation that the key has been revoked.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/AdminApiResponse'
     */
    router.post(
        '/api/admin/api-key/revoke',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            await writeEnvFile({ API_ACCESS_TOKEN: '' });

            // No restart needed - .env file is updated immediately
            if (isDebug) logger.debug('[Admin API] API Access Token has been revoked.');
            res.json({ success: true, message: 'API key has been revoked.' });
        })
    );

    return router;
};
