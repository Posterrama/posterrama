/**
 * Film night: plan an evening at the cinema on the chosen screens, start it now, or end it.
 */

const express = require('express');
const { requestLimiter } = require('../middleware/rateLimiter');
const { startFilmNight, FilmNightError } = require('../lib/film-night-runner');

/**
 * @swagger
 * components:
 *   schemas:
 *     FilmNightSettings:
 *       type: object
 *       properties:
 *         screens:
 *           type: array
 *           items:
 *             type: string
 *           description: The ids of the screens that take part
 *         time:
 *           type: string
 *           example: '20:30'
 *           description: When the film starts
 *         coming:
 *           type: boolean
 *           description: Show what is on its way first (needs Radarr, Sonarr or Lidarr)
 *         comingMinutes:
 *           type: integer
 *         before:
 *           type: boolean
 *           description: Show the trailer or the poster of the chosen film just before it starts
 *         beforeMinutes:
 *           type: integer
 *         paused:
 *           type: boolean
 *           description: Say that it is an intermission while the film is paused
 *         after:
 *           type: boolean
 *           description: Show other films from the collection afterwards
 *         night:
 *           type: string
 *           enum: ['off', 'dim', 'own']
 *           description: What the screens do at night. own ends the evening then
 *         nightAt:
 *           type: string
 *           example: '00:30'
 *         until:
 *           type: string
 *           example: '08:00'
 *           description: From this time on the screens have their own settings again
 *         viewer:
 *           type: string
 *           description: Only what this person plays counts. Empty is everybody
 *         texts:
 *           type: object
 *           properties:
 *             before:
 *               type: string
 *             film:
 *               type: string
 *             paused:
 *               type: string
 *             after:
 *               type: string
 *         lights:
 *           $ref: '#/components/schemas/FilmNightLightsChosen'
 *     FilmNight:
 *       type: object
 *       properties:
 *         settings:
 *           $ref: '#/components/schemas/FilmNightSettings'
 *         evening:
 *           type: object
 *           nullable: true
 *           description: The evening that is planned or going on
 *           properties:
 *             startsAt:
 *               type: integer
 *               description: When the film starts by the clock, in milliseconds
 *             step:
 *               type: string
 *               enum: [own, coming, before, film, paused, after, night]
 *               description: What the screens show now; own is what they always show
 *             steps:
 *               type: array
 *               description: The evening in order. skipped says why a step does not come
 *               items:
 *                 type: object
 *         possible:
 *           type: object
 *           description: What can be done with the sources that are connected
 *         hasDoor:
 *           type: boolean
 *           description: Whether a screen is the sign at the door; it goes along with every evening without being chosen
 *         ended:
 *           type: object
 *           nullable: true
 *           description: Why the last evening is over
 */

/**
 * @param {Object} deps - Dependencies
 * @param {any} deps.config - Application configuration
 * @param {express.RequestHandler} deps.isAuthenticated
 * @param {Function} deps.asyncHandler
 * @param {any} deps.cacheManager - Holds the answers of /get-config
 * @param {(id: string) => Promise<void>} [deps.turnOn] - Turns on a scene or script of Home Assistant
 * @returns {express.Router} Router
 */
module.exports = function createFilmNightRouter({
    config,
    isAuthenticated,
    asyncHandler,
    cacheManager,
    turnOn,
}) {
    const router = express.Router();
    const night = startFilmNight({ config, cacheManager, turnOn });

    /** Answers with the new situation, or says what cannot be */
    const doing = work =>
        asyncHandler(async (req, res) => {
            res.setHeader('Cache-Control', 'no-store');
            try {
                res.json(await work(req.body || {}));
            } catch (error) {
                if (!(error instanceof FilmNightError)) throw error;
                res.status(400).json({ error: error.message, field: error.field });
            }
        });

    /**
     * @swagger
     * /api/film-night:
     *   get:
     *     summary: Get film night
     *     description: The settings of film night, and the evening that is planned or going on.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Film night
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/FilmNight'
     *       401:
     *         description: Not logged in
     *   put:
     *     summary: Change the settings of film night
     *     description: Changes only what is sent. During an evening the screens follow at once.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             $ref: '#/components/schemas/FilmNightSettings'
     *     responses:
     *       200:
     *         description: Film night with the new settings
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/FilmNight'
     *       400:
     *         description: A setting is not right; field says which one
     *       401:
     *         description: Not logged in
     */
    router.get(
        '/api/film-night',
        requestLimiter,
        isAuthenticated,
        doing(async () => night.status())
    );
    router.put(
        '/api/film-night',
        requestLimiter,
        isAuthenticated,
        doing(settings => night.change(settings))
    );

    /**
     * @swagger
     * /api/film-night/start:
     *   post:
     *     summary: Plan or start an evening
     *     description: Plans an evening on the chosen screens, in the place of the one there was. The screens get their own settings back when it is over and when it is stopped. A restart of the server does not end it.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               now:
     *                 type: boolean
     *                 description: Do not wait; the film starts in a few minutes
     *               time:
     *                 type: string
     *                 example: '20:30'
     *                 description: When the film starts, today or tomorrow. Without it the time in the settings
     *               zone:
     *                 type: string
     *                 example: Europe/Amsterdam
     *                 description: The time zone of these times
     *               film:
     *                 type: object
     *                 nullable: true
     *                 description: The film of tonight, for the trailer or poster just before the start
     *                 properties:
     *                   key:
     *                     type: string
     *                   title:
     *                     type: string
     *                   year:
     *                     type: integer
     *     responses:
     *       200:
     *         description: The evening is planned or has begun
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/FilmNight'
     *       400:
     *         description: No screen is chosen, or the time or film is not right
     *       401:
     *         description: Not logged in
     */
    router.post(
        '/api/film-night/start',
        requestLimiter,
        isAuthenticated,
        doing(wish => night.start(wish))
    );

    /**
     * @swagger
     * /api/film-night/stop:
     *   post:
     *     summary: End the evening
     *     description: The screens show what they always show. Does nothing without an evening.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: There is no evening any more
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/FilmNight'
     *       401:
     *         description: Not logged in
     */
    router.post(
        '/api/film-night/stop',
        requestLimiter,
        isAuthenticated,
        doing(() => night.stop())
    );

    return router;
};
