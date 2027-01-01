/**
 * Ask Radarr for a film, for the app on the phone.
 */

const express = require('express');
const { requestLimiter } = require('../middleware/rateLimiter');
const { createWanted, WantedError } = require('../lib/wanted');

const LONGEST_TITLE = 200;

/**
 * @param {Object} deps - Dependencies
 * @param {any} deps.config - Application configuration
 * @param {express.RequestHandler} deps.isAuthenticated
 * @returns {express.Router} Router
 */
module.exports = function createWantedRouter({ config, isAuthenticated }) {
    const router = express.Router();
    const wanted = createWanted(config);

    /** Answers with what comes out, or says what cannot be */
    const doing = work => async (req, res, next) => {
        res.setHeader('Cache-Control', 'no-store');
        try {
            res.json(await work(req));
        } catch (error) {
            if (!(error instanceof WantedError)) return next(error);
            res.status(error.status).json({ error: error.message });
        }
    };

    /**
     * @swagger
     * /api/wanted:
     *   get:
     *     summary: Get what Radarr can do with a new film
     *     description: The quality profiles and folders of the Radarr that is connected under Coming soon, also while those films are not shown.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: What there is to choose from. isSet is false when Radarr is not connected
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 isSet:
     *                   type: boolean
     *                 profiles:
     *                   type: array
     *                   items:
     *                     type: object
     *                     properties:
     *                       id:
     *                         type: integer
     *                       name:
     *                         type: string
     *                         example: HD-1080p
     *                 folders:
     *                   type: array
     *                   items:
     *                     type: string
     *                     example: /films
     *       401:
     *         description: Not logged in
     *       502:
     *         description: Radarr does not answer
     *   post:
     *     summary: Ask Radarr for a film
     *     description: Radarr adds the film, follows it and looks for it at once. A film that is there already stays as it is, and that is not an error.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required: [id]
     *             properties:
     *               id:
     *                 type: integer
     *                 description: The id of a film that was found
     *               profile:
     *                 type: integer
     *                 description: The id of a quality profile. Without it the first one
     *               folder:
     *                 type: string
     *                 description: One of the folders. Without it the first one
     *     responses:
     *       200:
     *         description: Radarr has the film in its list
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 ok:
     *                   type: boolean
     *                 title:
     *                   type: string
     *       400:
     *         description: Radarr is not connected, or does not have this profile or folder
     *       401:
     *         description: Not logged in
     *       404:
     *         description: Radarr does not know this film
     *       502:
     *         description: Radarr does not answer, or refuses the film
     */
    router.get(
        '/api/wanted',
        requestLimiter,
        isAuthenticated,
        doing(() => wanted.choices())
    );
    router.post(
        '/api/wanted',
        requestLimiter,
        isAuthenticated,
        doing(({ body }) => {
            const { id, profile, folder } = body || {};
            if (!Number.isSafeInteger(id) || id < 1)
                throw new WantedError(400, 'Choose a film first');
            // An app may send null for what was not chosen
            return wanted.add({ id, profile: profile ?? undefined, folder: folder ?? undefined });
        })
    );

    /**
     * @swagger
     * /api/wanted/search:
     *   get:
     *     summary: Look for a film that Radarr can add
     *     description: Radarr looks it up. At most twelve films.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     parameters:
     *       - in: query
     *         name: title
     *         required: true
     *         schema:
     *           type: string
     *           maxLength: 200
     *     responses:
     *       200:
     *         description: The films
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 films:
     *                   type: array
     *                   items:
     *                     type: object
     *                     properties:
     *                       id:
     *                         type: integer
     *                       title:
     *                         type: string
     *                       year:
     *                         type: integer
     *                         description: 0 when it is not known
     *                       minutes:
     *                         type: integer
     *                         description: 0 when it is not known
     *                       genres:
     *                         type: array
     *                         items:
     *                           type: string
     *                       about:
     *                         type: string
     *                       state:
     *                         type: string
     *                         enum: [new, waiting, there]
     *                         description: waiting is in Radarr without a file, there has one
     *       400:
     *         description: There is no title, or Radarr is not connected
     *       401:
     *         description: Not logged in
     *       502:
     *         description: Radarr does not answer
     */
    router.get(
        '/api/wanted/search',
        requestLimiter,
        isAuthenticated,
        doing(({ query }) => {
            const title = typeof query.title === 'string' ? query.title.trim() : '';
            if (!title || title.length > LONGEST_TITLE)
                throw new WantedError(400, 'Type the title of a film first');
            return wanted.search(title);
        })
    );

    return router;
};
