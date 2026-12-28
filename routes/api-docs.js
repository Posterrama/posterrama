/**
 * The documentation of the API
 */

const express = require('express');
const path = require('path');
const { requestLimiter } = require('../middleware/rateLimiter');

/**
 * @param {Object} deps - Dependencies
 * @param {string} deps.publicDir - Folder with the pages
 * @returns {express.Router} Router
 */
module.exports = function createApiDocsRouter({ publicDir }) {
    const router = express.Router();

    // Direct swagger spec endpoint for debugging
    /**
     * @swagger
     * /api-docs/swagger.json:
     *   get:
     *     summary: Get OpenAPI/Swagger specification
     *     description: Returns the complete OpenAPI specification for the API
     *     tags: ['Documentation']
     *     responses:
     *       200:
     *         description: OpenAPI specification
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               description: OpenAPI 3.0 specification
     */
    router.get('/api-docs/swagger.json', (req, res) => {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');

        // Generate fresh swagger spec with dynamic server URL from request
        delete require.cache[require.resolve('../swagger.js')];
        const { generate } = require('../swagger.js');
        const freshSwaggerSpecs = generate(req);

        res.json(freshSwaggerSpecs);
    });

    // Scalar API documentation (modern interactive docs with Try It functionality)
    router.get('/api-docs', requestLimiter, (req, res) => {
        res.sendFile(path.join(publicDir, 'api-docs-scalar.html'));
    });

    return router;
};
