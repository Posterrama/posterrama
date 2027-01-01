/**
 * The people in a film and the films that were stopped halfway, for the app on the phone.
 */

const express = require('express');
const { requestLimiter } = require('../middleware/rateLimiter');
const logger = require('../utils/logger');
const { createCast } = require('../lib/cast');
const { createHalfway } = require('../lib/halfway');

const LONGEST = 512;

/**
 * @param {Object} deps - Dependencies
 * @param {any} deps.config - Application configuration
 * @param {express.RequestHandler} deps.isAuthenticated
 * @param {Function} deps.asyncHandler
 * @param {(server: any) => Promise<any>} deps.getJellyfinClient
 * @param {() => any[]|null} deps.getTitles - The playlist
 * @returns {express.Router} Router
 */
module.exports = function createCastRouter({
    config,
    isAuthenticated,
    asyncHandler,
    getJellyfinClient,
    getTitles,
}) {
    const router = express.Router();
    const castOf = createCast({ config, getJellyfinClient, getTitles });
    const halfway = createHalfway({ config, getJellyfinClient });

    /**
     * @swagger
     * /api/cast:
     *   get:
     *     summary: Get who plays in a film or series
     *     description: With the other titles of each person in the libraries in use, the ones that were watched first. The list is empty when the title is not known.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     parameters:
     *       - in: query
     *         name: key
     *         required: true
     *         schema:
     *           type: string
     *         description: The key of the title, as in /get-media
     *         example: plex-Home-103
     *     responses:
     *       200:
     *         description: The people, in the order of the titles of the film
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 title:
     *                   type: string
     *                 people:
     *                   type: array
     *                   items:
     *                     type: object
     *                     properties:
     *                       id:
     *                         type: string
     *                       name:
     *                         type: string
     *                       role:
     *                         type: string
     *                         description: Who it is in the film. Can be empty
     *                       photoUrl:
     *                         type: string
     *                         nullable: true
     *                       titles:
     *                         type: array
     *                         nullable: true
     *                         description: Null when the server was too slow
     *                         items:
     *                           type: object
     *                           properties:
     *                             key:
     *                               type: string
     *                             title:
     *                               type: string
     *                             year:
     *                               type: integer
     *                               nullable: true
     *                             isSeries:
     *                               type: boolean
     *                             isSeen:
     *                               type: boolean
     *                             posterUrl:
     *                               type: string
     *                               nullable: true
     *       400:
     *         description: There is no key
     *       401:
     *         description: Not logged in
     *       502:
     *         description: The server of the film does not answer
     */
    router.get(
        '/api/cast',
        requestLimiter,
        isAuthenticated,
        asyncHandler(async (req, res) => {
            res.setHeader('Cache-Control', 'no-store');
            const { key } = req.query;
            if (typeof key !== 'string' || !key || key.length > LONGEST)
                return res.status(400).json({ error: 'Choose a film first' });
            try {
                res.json(await castOf(key));
            } catch (error) {
                logger.debug('[Cast] No answer', { error: error?.message });
                res.status(502).json({ error: 'The server of this film does not answer' });
            }
        })
    );

    /**
     * @swagger
     * /api/halfway:
     *   get:
     *     summary: Get the films that were stopped halfway
     *     description: From the libraries in use, the last one first. Plex tells this of the account that is connected, Jellyfin and Emby of who watched last when the key belongs to nobody. A server that does not answer within a few seconds is left out.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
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
     *                       key:
     *                         type: string
     *                         description: As in /get-media
     *                       title:
     *                         type: string
     *                       year:
     *                         type: integer
     *                         nullable: true
     *                       isSeries:
     *                         type: boolean
     *                       posterUrl:
     *                         type: string
     *                         nullable: true
     *                       at:
     *                         type: integer
     *                         description: Where it was stopped, in milliseconds
     *                       length:
     *                         type: integer
     *                         description: In milliseconds
     *                       stoppedAt:
     *                         type: integer
     *                         description: When that was, in milliseconds since 1970
     *       401:
     *         description: Not logged in
     */
    router.get(
        '/api/halfway',
        requestLimiter,
        isAuthenticated,
        asyncHandler(async (_req, res) => {
            res.setHeader('Cache-Control', 'no-store');
            res.json({ films: await halfway() });
        })
    );

    return router;
};
