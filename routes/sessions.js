/**
 * Playback session routes: what is playing on Plex, Jellyfin/Emby and other players right now
 */

const express = require('express');
const { requestLimiter } = require('../middleware/rateLimiter');
const { filmNight } = require('../lib/film-night-runner');
const { getDisplayAccess, toPublicSession } = require('./helpers/public-sessions');

/** Whether the request carries admin credentials (which still have to be checked) */
function hasCredentials(req) {
    const authorization = String(req.headers.authorization || '');
    return Boolean(
        req.session?.user ||
        // Basic auth belongs to a proxy in front of Posterrama
        (authorization && !/^(basic|digest)\s/i.test(authorization)) ||
        req.headers['x-api-key'] ||
        req.query?.apiKey ||
        req.query?.apikey
    );
}

/**
 * @param {Object} deps - Dependencies
 * @param {Object} deps.config - Config instance
 * @param {Function} deps.isAuthenticated - Admin authentication middleware
 * @param {Function} deps.asyncHandler - Async error wrapper
 * @param {Object} deps.deviceStore - Device storage
 * @param {Object} deps.profilesStore - Profiles storage
 * @param {(source: 'plex'|'jellyfin'|'players') => Object|null} deps.getPoller - Returns the running poller
 * @returns {express.Router} Router
 */
module.exports = function createSessionsRouter({
    config,
    isAuthenticated,
    asyncHandler,
    deviceStore,
    profilesStore,
    getPoller,
}) {
    const router = express.Router();

    const identify = (req, res, next) => {
        if (!hasCredentials(req)) return next();
        return isAuthenticated(req, res, error => {
            if (error) return next(error);
            res.locals.isAdmin = true;
            next();
        });
    };

    const sendSessions = source =>
        asyncHandler(async (req, res) => {
            // The admin UI and the displays get different answers
            res.setHeader('Cache-Control', 'no-store');
            // Null when there is no such server: a made-up name would end up in image URLs
            const server = (config.mediaServers || []).find(s => s.enabled && s.type === source);
            const serverName = server?.name || null;

            const poller = getPoller(source);
            if (!poller) {
                const name = { plex: 'Plex', jellyfin: 'Jellyfin', players: 'Player' }[source];
                return res.status(503).json({
                    error: `${name} sessions poller not initialized`,
                    sessions: [],
                    lastUpdate: null,
                    isActive: false,
                    serverName,
                });
            }

            const data = poller.getSessions();
            if (res.locals.isAdmin) return res.json({ ...data, serverName });

            const [profiles, devices] = await Promise.all([
                profilesStore.getAll().catch(() => []),
                deviceStore.getAll().catch(() => []),
            ]);
            const access = getDisplayAccess({ config, profiles, devices });
            const enabled = access.enabled || !!filmNight()?.needsSessions();
            const { usernames, chosen } = access;
            if (chosen.libraries.size) poller.wantsLibraries = true;
            res.json({
                sessions: enabled
                    ? (data.sessions || []).map(s =>
                          toPublicSession(
                              s,
                              source === 'players' ? s._source : source,
                              usernames,
                              chosen
                          )
                      )
                    : [],
                lastUpdate: data.lastUpdate ?? null,
                isActive: Boolean(data.isActive),
                serverName,
            });
        });

    /**
     * @swagger
     * components:
     *   schemas:
     *     PlaybackSessions:
     *       type: object
     *       properties:
     *         sessions:
     *           type: array
     *           items:
     *             type: object
     *             properties:
     *               ratingKey:
     *                 type: string
     *               key:
     *                 type: string
     *               type:
     *                 type: string
     *               title:
     *                 type: string
     *               grandparentRatingKey:
     *                 type: string
     *                 nullable: true
     *                 description: The series of an episode. Only with an admin login
     *               grandparentTitle:
     *                 type: string
     *                 nullable: true
     *               year:
     *                 type: number
     *               thumb:
     *                 type: string
     *               art:
     *                 type: string
     *               viewOffset:
     *                 type: number
     *               duration:
     *                 type: number
     *               state:
     *                 type: string
     *               username:
     *                 type: string
     *                 nullable: true
     *                 description: Without an admin login only filled for users a display filters on
     *               playerId:
     *                 type: string
     *                 description: Without an admin login only there for players a display filters on
     *               library:
     *                 type: string
     *                 description: Without an admin login only there for libraries a display filters on
     *               posterUrl:
     *                 type: string
     *                 description: Kodi and Home Assistant only
     *               song:
     *                 type: string
     *                 nullable: true
     *                 description: The song and who makes it, for music on Kodi or in Home Assistant
     *               isStill:
     *                 type: boolean
     *                 description: The picture is the one of the player, and no poster
     *         lastUpdate:
     *           type: number
     *           nullable: true
     *           description: Timestamp of last poll (milliseconds)
     *         isActive:
     *           type: boolean
     *           description: Whether poller is currently running
     *         serverName:
     *           type: string
     *           nullable: true
     *           description: Name of the media server, null when none is enabled
     */

    /**
     * @swagger
     * /api/plex/sessions:
     *   get:
     *     summary: Get current Plex playback sessions
     *     description: |
     *       Returns cached Plex session data showing what is currently being played.
     *       Updated every 10 seconds via background polling.
     *
     *       Displays can call this without a login. They get an empty list unless Now Playing is
     *       enabled, and never see user, player or network details. Admins get the full session.
     *     tags: ['Admin', 'Plex']
     *     security:
     *       - {}
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Current Plex sessions
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/PlaybackSessions'
     *       503:
     *         description: Sessions poller not initialized
     */
    router.get('/api/plex/sessions', requestLimiter, identify, sendSessions('plex'));

    /**
     * @swagger
     * /api/jellyfin/sessions:
     *   get:
     *     summary: Get current Jellyfin playback sessions
     *     description: |
     *       Returns cached Jellyfin session data showing what is currently being played.
     *       Updated every 10 seconds via background polling.
     *
     *       Displays can call this without a login, with the same limits as /api/plex/sessions.
     *     tags: ['Admin', 'Jellyfin']
     *     security:
     *       - {}
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Current Jellyfin sessions
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/PlaybackSessions'
     *       503:
     *         description: Sessions poller not initialized
     */
    router.get('/api/jellyfin/sessions', requestLimiter, identify, sendSessions('jellyfin'));

    /**
     * @swagger
     * /api/players/sessions:
     *   get:
     *     summary: Get what is playing on Kodi and in Home Assistant
     *     description: |
     *       Empty when neither is connected. Updated every 10 seconds via background polling.
     *
     *       Displays can call this without a login, with the same limits as /api/plex/sessions.
     *     tags: ['Admin']
     *     security:
     *       - {}
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Current sessions, with a ready address for the poster
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/PlaybackSessions'
     *       503:
     *         description: Sessions poller not initialized
     */
    router.get('/api/players/sessions', requestLimiter, identify, sendSessions('players'));

    return router;
};
