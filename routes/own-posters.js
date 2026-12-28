/**
 * Own posters: the pictures that come by once every so many titles. Separate from the local
 * directory routes, because these also work when that source is off.
 */

const fs = require('fs');
const path = require('path');
const express = require('express');
const { mediaFileLimiter } = require('../middleware/rateLimiter');
const {
    createUploadMiddleware,
    handleUploadComplete,
    handleUploadError,
} = require('../middleware/fileUpload');
const {
    FOLDER,
    TYPES,
    folderOf,
    isPictureName,
    listOwnPosters,
    rootOf,
} = require('../utils/own-posters');

/**
 * @param {Object} deps - Dependencies
 * @param {any} deps.config - Application configuration
 * @param {express.RequestHandler} deps.isAuthenticated
 * @param {Function} deps.asyncHandler
 * @param {any} deps.cacheManager - Holds the answers of /get-config, which name the pictures
 * @returns {express.Router} Router
 */
module.exports = function createOwnPostersRouter({
    config,
    isAuthenticated,
    asyncHandler,
    cacheManager,
}) {
    const router = express.Router();
    const changed = () => cacheManager?.clear?.('GET');

    /**
     * @swagger
     * /own-posters/{name}:
     *   get:
     *     summary: Get the picture of an own poster
     *     description: Serves a picture from the folder "own" of the media folder. It also works when the local directory is not used as a source.
     *     tags: ['Local Media']
     *     parameters:
     *       - name: name
     *         in: path
     *         required: true
     *         schema:
     *           type: string
     *         description: File name
     *     responses:
     *       200:
     *         description: The picture
     *         content:
     *           image/jpeg:
     *             schema:
     *               type: string
     *               format: binary
     *       404:
     *         description: There is no such picture
     */
    router.get('/own-posters/:name', mediaFileLimiter, async (req, res, next) => {
        const root = folderOf(config);
        const entries = await fs.promises.readdir(root, { withFileTypes: true }).catch(() => []);
        // Not a link: that could lead to any file
        const name = entries.find(
            entry => entry.name === req.params.name && entry.isFile() && isPictureName(entry.name)
        )?.name;
        if (!name) {
            return res.status(404).type('text/plain').send('Picture not found');
        }
        res.setHeader('Content-Type', TYPES[path.extname(name).toLowerCase()]);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        return res.sendFile(name, { root, dotfiles: 'deny', maxAge: '1h' }, error => {
            if (error && !res.headersSent) next(error);
        });
    });

    /**
     * @swagger
     * /api/own-posters:
     *   get:
     *     summary: List the own posters
     *     description: The pictures that are shown once every so many titles (see ownPosters in the configuration), in the order of their names.
     *     tags: ['Local Directory']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: The pictures
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 pictures:
     *                   type: array
     *                   items:
     *                     type: object
     *                     properties:
     *                       name:
     *                         type: string
     *                         example: House rules.jpg
     *                       title:
     *                         type: string
     *                         example: House rules
     *                       url:
     *                         type: string
     *                         example: /own-posters/House%20rules.jpg?v=1767225600000
     *                       size:
     *                         type: integer
     *                         description: In bytes
     *       401:
     *         description: Not logged in
     *   post:
     *     summary: Upload own posters
     *     description: Adds pictures (jpg, png, webp, gif or bmp). It also works when the local directory is not used as a source.
     *     tags: ['Local Directory']
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         multipart/form-data:
     *           schema:
     *             type: object
     *             properties:
     *               ifExists:
     *                 type: string
     *                 enum: [replace, keep, ask]
     *                 description: What to do when a file with this name is there already, see /api/local/upload. Send it before the files.
     *               files:
     *                 type: array
     *                 items:
     *                   type: string
     *                   format: binary
     *     responses:
     *       200:
     *         description: Uploaded
     *       400:
     *         description: Not a picture
     *       401:
     *         description: Not logged in
     *       409:
     *         description: A file with this name is already there (only with ifExists=ask)
     */
    router.get(
        '/api/own-posters',
        isAuthenticated,
        asyncHandler(async (_req, res) => {
            res.json({ pictures: await listOwnPosters(config) });
        })
    );

    router.post('/api/own-posters', isAuthenticated, (req, res) => {
        res.once('finish', () => res.locals.uploadedCount > 0 && changed());
        const upload = createUploadMiddleware(
            { ...config.localDirectory, rootPath: rootOf(config) },
            FOLDER
        );
        upload.array('files')(req, res, error =>
            error
                ? handleUploadError(error, req, res, () => {})
                : handleUploadComplete(req, res, () => {})
        );
    });

    /**
     * @swagger
     * /api/own-posters/{name}:
     *   delete:
     *     summary: Delete an own poster
     *     description: Removes the picture from the disk. There is no copy.
     *     tags: ['Local Directory']
     *     security:
     *       - bearerAuth: []
     *     parameters:
     *       - name: name
     *         in: path
     *         required: true
     *         schema:
     *           type: string
     *         description: File name
     *     responses:
     *       200:
     *         description: Deleted
     *       401:
     *         description: Not logged in
     *       404:
     *         description: There is no such picture
     */
    router.delete(
        '/api/own-posters/:name',
        isAuthenticated,
        asyncHandler(async (req, res) => {
            const { name } = req.params;
            const missing = () => res.status(404).json({ error: 'This picture is not there' });
            if (!isPictureName(name)) return missing();
            try {
                await fs.promises.unlink(path.join(folderOf(config), name));
            } catch (error) {
                if (error.code !== 'ENOENT') throw error;
                return missing();
            }
            changed();
            return res.json({ success: true });
        })
    );

    return router;
};
