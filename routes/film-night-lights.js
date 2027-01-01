/**
 * Film night: the scenes and scripts of Home Assistant that go with it.
 */

const express = require('express');
const logger = require('../utils/logger');
const { requestLimiter } = require('../middleware/rateLimiter');
const { filmNight, FilmNightError } = require('../lib/film-night-runner');
const { connectionProblem } = require('../lib/connection-problem');
const { homeAssistantServer } = require('../lib/players');
const { listHomeAssistantScenes } = require('../services/homeAssistant');

/**
 * @swagger
 * components:
 *   schemas:
 *     FilmNightLightsChosen:
 *       type: object
 *       description: The id of a scene or a script for each moment. Empty is none
 *       properties:
 *         film:
 *           type: string
 *           example: scene.movie_time
 *           description: When the film starts, and when it goes on after a pause
 *         paused:
 *           type: string
 *           description: When the intermission begins
 *         end:
 *           type: string
 *           description: When the film is over
 *     FilmNightLights:
 *       type: object
 *       properties:
 *         isSet:
 *           type: boolean
 *           description: Whether Home Assistant is connected
 *         scenes:
 *           type: array
 *           description: The scenes and scripts there are
 *           items:
 *             type: object
 *             properties:
 *               id:
 *                 type: string
 *                 example: scene.movie_time
 *               name:
 *                 type: string
 *                 example: Movie time
 *         chosen:
 *           $ref: '#/components/schemas/FilmNightLightsChosen'
 */

/**
 * @param {Object} deps - Dependencies
 * @param {any} deps.config - Application configuration
 * @param {express.RequestHandler} deps.isAuthenticated
 * @param {Function} deps.asyncHandler
 * @returns {express.Router} Router
 */
module.exports = function createFilmNightLightsRouter({ config, isAuthenticated, asyncHandler }) {
    const router = express.Router();

    /** Answers with the situation after the work, when Home Assistant answers */
    const answering = work =>
        asyncHandler(async (req, res) => {
            res.setHeader('Cache-Control', 'no-store');
            const server = homeAssistantServer(config);
            let scenes = [];
            try {
                if (server) scenes = await listHomeAssistantScenes(server);
            } catch (error) {
                logger.warn('[Film night] Home Assistant does not give its scenes', {
                    error: error?.message,
                });
                return res.status(502).json({
                    error: connectionProblem(error, {
                        name: 'Home Assistant',
                        secret: 'token',
                        address: server.url.replace(/^https?:\/\//i, ''),
                        canTrust: true,
                    }),
                });
            }
            try {
                await work(req.body);
            } catch (error) {
                if (!(error instanceof FilmNightError)) throw error;
                return res.status(400).json({ error: error.message, field: error.field });
            }
            const { lights } = filmNight().status().settings;
            res.json({ isSet: !!server, scenes, chosen: lights });
        });

    /**
     * @swagger
     * /api/film-night/lights:
     *   get:
     *     summary: Get the lights of film night
     *     description: The scenes and scripts of the Home Assistant that is connected under Other players, and which of them film night turns on.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: The lights
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/FilmNightLights'
     *       401:
     *         description: Not logged in
     *       502:
     *         description: Home Assistant does not answer
     *   put:
     *     summary: Choose the lights of film night
     *     description: Changes only what is sent. An empty text is no scene.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             $ref: '#/components/schemas/FilmNightLightsChosen'
     *     responses:
     *       200:
     *         description: The lights as they are now
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/FilmNightLights'
     *       400:
     *         description: It is not a scene or a script
     *       401:
     *         description: Not logged in
     *       502:
     *         description: Home Assistant does not answer. Nothing is changed
     */
    router.get(
        '/api/film-night/lights',
        requestLimiter,
        isAuthenticated,
        answering(async () => {})
    );
    router.put(
        '/api/film-night/lights',
        requestLimiter,
        isAuthenticated,
        answering(lights => filmNight().change({ lights }))
    );

    return router;
};
