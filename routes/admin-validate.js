/**
 * Checks settings without saving them
 */

const express = require('express');
const {
    createValidationMiddleware,
    validateConfigBody,
    schemas,
} = require('../middleware/validate');

/**
 * @returns {express.Router} Router
 */
module.exports = function createAdminValidateRouter() {
    const router = express.Router();

    /**
     * @swagger
     * /api/v1/admin/config/validate:
     *   post:
     *     summary: Validate configuration data
     *     description: Checks a configuration the way saving and starting do, and returns sanitized data
     *     tags: ['Validation']
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required: [config]
     *             properties:
     *               config:
     *                 type: object
     *                 description: Configuration object to validate
     *     responses:
     *       200:
     *         description: Configuration is valid
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 success:
     *                   type: boolean
     *                   example: true
     *                 message:
     *                   type: string
     *                   example: "Configuration is valid"
     *                 sanitized:
     *                   type: object
     *                   description: Sanitized configuration data
     *       400:
     *         description: Validation error
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/StandardErrorResponse'
     */
    router.post('/api/v1/admin/config/validate', express.json(), validateConfigBody, (req, res) => {
        res.json({
            success: true,
            message: 'Configuration is valid',
            sanitized: req.body,
        });
    });

    /**
     * @swagger
     * /api/v1/admin/plex/validate-connection:
     *   post:
     *     summary: Validate Plex connection data
     *     description: Validates Plex server connection parameters against schema
     *     tags: ['Validation']
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               hostname:
     *                 type: string
     *                 description: Plex server hostname or IP
     *               port:
     *                 type: number
     *                 description: Plex server port
     *               token:
     *                 type: string
     *                 description: Plex authentication token
     *     responses:
     *       200:
     *         description: Plex connection data is valid
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 success:
     *                   type: boolean
     *                   example: true
     *                 message:
     *                   type: string
     *                   example: "Plex connection data is valid"
     *                 sanitized:
     *                   type: object
     *                   description: Sanitized connection data
     *       400:
     *         description: Validation error
     */
    router.post(
        '/api/v1/admin/plex/validate-connection',
        express.json(),
        createValidationMiddleware(schemas.plexConnection, 'body'),
        (req, res) => {
            res.json({
                success: true,
                message: 'Plex connection data is valid',
                sanitized: req.body,
            });
        }
    );

    return router;
};
