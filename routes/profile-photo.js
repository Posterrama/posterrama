/**
 * Profile Photo Routes
 * Handles user avatar upload, retrieval, and deletion
 */

const express = require('express');
const { requestLimiter } = require('../middleware/rateLimiter');
const multer = require('multer');
const path = require('path');
const fsp = require('fs').promises;

/** The type in the request comes from the client, so look at the first bytes of the file */
function imageExtension(data) {
    if (data.toString('latin1', 0, 4) === '\x89PNG') return '.png';
    if (data.toString('hex', 0, 3) === 'ffd8ff') return '.jpg';
    if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') {
        return '.webp';
    }
    return null;
}

/**
 * @typedef {Object} SessionData
 * @property {Object} [user] - Authenticated user
 */

/**
 * @typedef {Object} ProfileRequestExtensions
 * @property {SessionData} [session] - Express session
 */

/**
 * @typedef {import('express').Request & ProfileRequestExtensions} ProfileRequest
 */

/**
 * Create profile photo router
 * @param {Object} deps - Dependencies
 * @param {import('express').RequestHandler} deps.adminAuth - Admin authentication middleware
 * @param {(username: string, avatarDir: string) => Promise<string|null>} deps.getAvatarPath - Get avatar file path helper
 * @param {string} deps.avatarDir - Avatar storage directory path
 * @returns {express.Router} Configured router
 */
module.exports = function createProfilePhotoRouter({ adminAuth, getAvatarPath, avatarDir }) {
    const router = express.Router();

    // Configure multer for small avatar uploads (PNG/JPEG/WebP; 2MB limit)
    const avatarUpload = multer({
        // Checked before anything is written
        storage: multer.memoryStorage(),
        limits: { fileSize: 2 * 1024 * 1024 },
        fileFilter: function (_req, file, cb) {
            const ok = ['image/png', 'image/jpeg', 'image/webp'].includes(file.mimetype);
            if (!ok) return cb(new Error('Unsupported file type'));
            cb(null, true);
        },
    });

    /**
     * @swagger
     * /api/admin/profile/photo:
     *   get:
     *     summary: Get current user's profile photo
     *     tags: ['Admin']
     *     security:
     *       - sessionAuth: []
     *     responses:
     *       200:
     *         description: Image file
     *         content:
     *           image/png:
     *             schema:
     *               type: string
     *               format: binary
     *           image/jpeg:
     *             schema:
     *               type: string
     *               format: binary
     *           image/webp:
     *             schema:
     *               type: string
     *               format: binary
     *       204:
     *         description: No avatar set
     */
    // @ts-ignore - Express router overload issue
    router.get(
        '/api/admin/profile/photo',
        requestLimiter,
        adminAuth,
        async (/** @type {ProfileRequest} */ req, res) => {
            const username = req.session?.user?.username || 'admin';
            const p = await getAvatarPath(username, avatarDir);
            if (!p) return res.status(204).end();
            res.sendFile(p);
        }
    );

    /**
     * @swagger
     * /api/admin/profile/photo:
     *   post:
     *     summary: Upload/update current user's profile photo
     *     tags: ['Admin']
     *     security:
     *       - sessionAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         multipart/form-data:
     *           schema:
     *             type: object
     *             properties:
     *               avatar:
     *                 type: string
     *                 format: binary
     *                 description: Image file (PNG/JPEG/WebP, max 2MB)
     *     responses:
     *       200:
     *         description: Upload successful
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 success:
     *                   type: boolean
     *       400:
     *         description: Invalid input or unsupported file type
     */
    // @ts-ignore - Express router overload issue
    router.post('/api/admin/profile/photo', requestLimiter, adminAuth, (req, res, _next) => {
        avatarUpload.single('avatar')(req, res, async err => {
            if (err) {
                return res.status(400).json({ error: err.message || 'Upload failed' });
            }
            const { file, session } = /** @type {any} */ (req);
            if (!file) return res.status(400).json({ error: 'No file received' });
            const ext = imageExtension(file.buffer);
            if (!ext) {
                return res.status(400).json({ error: 'The file is not a PNG, JPEG or WebP image' });
            }
            try {
                const username = session?.user?.username || 'admin';
                // One photo per user: the previous one can have another extension
                let previous;
                while ((previous = await getAvatarPath(username, avatarDir))) {
                    await fsp.unlink(previous);
                }
                await fsp.mkdir(avatarDir, { recursive: true });
                const name = username.replace(/[^a-z0-9_-]+/gi, '_') + ext;
                await fsp.writeFile(path.join(avatarDir, name), file.buffer);
                res.json({ success: true });
            } catch (_) {
                res.status(500).json({ error: 'Failed to save the photo' });
            }
        });
    });

    /**
     * @swagger
     * /api/admin/profile/photo:
     *   delete:
     *     summary: Remove current user's profile photo
     *     tags: ['Admin']
     *     security:
     *       - sessionAuth: []
     *     responses:
     *       200:
     *         description: Deleted successfully
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 success:
     *                   type: boolean
     *       500:
     *         description: Failed to delete avatar
     */
    router.delete(
        '/api/admin/profile/photo',
        requestLimiter,
        // @ts-ignore - Express router overload issue
        adminAuth,
        async (/** @type {ProfileRequest} */ req, res) => {
            try {
                const username = req.session?.user?.username || 'admin';
                const p = await getAvatarPath(username, avatarDir);
                if (p) await fsp.unlink(p).catch(() => {});
                res.json({ success: true });
            } catch (e) {
                res.status(500).json({ error: 'Failed to delete avatar' });
            }
        }
    );

    return router;
};
