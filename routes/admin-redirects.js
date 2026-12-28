/**
 * Addresses that became a part of the admin
 */

const express = require('express');

/**
 * @param {Object} deps - Dependencies
 * @param {import('express').RequestHandler} deps.isAuthenticated - Admin login check
 * @returns {express.Router} Router
 */
module.exports = function createAdminRedirectsRouter({ isAuthenticated }) {
    const router = express.Router();

    /**
     * @swagger
     * /admin/logs:
     *   get:
     *     summary: Admin logs viewer
     *     description: Serves the live log viewer page for administrators
     *     tags: ['Admin']
     *     security:
     *       - sessionAuth: []
     *     responses:
     *       200:
     *         description: Logs viewer page served successfully
     *         content:
     *           text/html:
     *             schema:
     *               type: string
     *       401:
     *         description: Authentication required
     */
    // @ts-ignore - Express router overload with middleware
    router.get('/admin/logs', isAuthenticated, (req, res) => {
        // The log is a part of the admin
        res.redirect('/admin#system/logs');
    });

    return router;
};
