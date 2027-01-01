/**
 * Start a film on a player in the house, for the app on the phone.
 */

const express = require('express');
const { requestLimiter } = require('../middleware/rateLimiter');
const { createPlay, PlayError } = require('../lib/play');

const LONGEST = 512;
const DAY = 24 * 60 * 60 * 1000;
const isWord = text => typeof text === 'string' && text.length > 0 && text.length <= LONGEST;

/**
 * @param {Object} deps - Dependencies
 * @param {any} deps.config - Application configuration
 * @param {express.RequestHandler} deps.isAuthenticated
 * @param {Function} deps.asyncHandler
 * @param {(server: any) => Promise<any>} deps.getJellyfinClient
 * @param {() => any[]|null} deps.getTitles - The playlist
 * @returns {express.Router} Router
 */
module.exports = function createPlayRouter({
    config,
    isAuthenticated,
    asyncHandler,
    getJellyfinClient,
    getTitles,
}) {
    const router = express.Router();
    const play = createPlay({ config, getJellyfinClient, getTitles });

    /**
     * @swagger
     * /api/play:
     *   get:
     *     summary: Get the players that can start a film
     *     description: Only players that are open now and can play this film. A server that does not answer within a few seconds is left out. The list is empty for a series. The title is empty when the film is not known.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     parameters:
     *       - in: query
     *         name: key
     *         required: true
     *         schema:
     *           type: string
     *         description: The key of the film, as in /get-media
     *         example: plex-Home-103
     *     responses:
     *       200:
     *         description: The players
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 title:
     *                   type: string
     *                 players:
     *                   type: array
     *                   items:
     *                     type: object
     *                     properties:
     *                       id:
     *                         type: string
     *                         description: To send back as player
     *                       name:
     *                         type: string
     *                         example: Living room
     *                       source:
     *                         type: string
     *                         enum: [plex, jellyfin, kodi]
     *                       detail:
     *                         type: string
     *                         description: The app or kind of device. Can be empty
     *                         example: Apple TV
     *       400:
     *         description: There is no key
     *       401:
     *         description: Not logged in
     *   post:
     *     summary: Start a film on a player
     *     description: Looks first whether the player is still there.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required: [key, player]
     *             properties:
     *               key:
     *                 type: string
     *                 example: plex-Home-103
     *               player:
     *                 type: string
     *                 description: The id of one of the players
     *               from:
     *                 type: integer
     *                 description: Where to begin, in milliseconds. Without it at the beginning
     *                 example: 2460000
     *     responses:
     *       200:
     *         description: The film starts
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 ok:
     *                   type: boolean
     *       400:
     *         description: Something is missing, or it is not a film
     *       401:
     *         description: Not logged in
     *       404:
     *         description: The film or the player is not there any more
     *       502:
     *         description: The server or the player did not do it
     */
    router.get(
        '/api/play',
        requestLimiter,
        isAuthenticated,
        asyncHandler(async (req, res) => {
            res.setHeader('Cache-Control', 'no-store');
            if (!isWord(req.query.key))
                return res.status(400).json({ error: 'Choose a film first' });
            res.json(await play.list(req.query.key));
        })
    );
    router.post(
        '/api/play',
        requestLimiter,
        isAuthenticated,
        asyncHandler(async (req, res) => {
            res.setHeader('Cache-Control', 'no-store');
            const { key, player, from = 0 } = req.body || {};
            if (!isWord(key) || !isWord(player))
                return res.status(400).json({ error: 'Choose a film and a player first' });
            if (!Number.isInteger(from) || from < 0 || from > DAY)
                return res.status(400).json({ error: 'The film cannot begin there' });
            try {
                await play.start(key, player, from);
                res.json({ ok: true });
            } catch (error) {
                if (!(error instanceof PlayError)) throw error;
                res.status(error.status).json({ error: error.message });
            }
        })
    );

    return router;
};
