/**
 * The players that "Now playing" can follow, and the connection with Kodi, Home Assistant and the
 * players of a home cinema
 */

const express = require('express');
const logger = require('../utils/logger');
const { ApiError } = require('../utils/errors');
const { readConfig, isSecretPlaceholder } = require('../lib/config-helpers');
const { connectionProblem } = require('../lib/connection-problem');
const {
    KODI,
    HOME_ASSISTANT,
    KODI_PORT,
    KODI_PASSWORD,
    HOME_ASSISTANT_TOKEN,
    DEVICE_TYPES,
    deviceServer,
    deviceServers,
    playerId,
    playerServers,
} = require('../lib/players');
const { testKodi, kodiPlayer } = require('../services/kodi');
const { listHomeAssistantPlayers } = require('../services/homeAssistant');
const { DEVICES } = require('../services/devices');

// The admin waits for it, and a server that is off can take minutes
const ANSWER_WITHIN_MS = 3000;
const LATELY_MS = 90 * 24 * 60 * 60 * 1000;

/** What a promise gives, or this instead when it fails or takes too long */
function inTime(promise, otherwise) {
    let timer;
    const late = new Promise(resolve => {
        timer = setTimeout(() => resolve(otherwise), ANSWER_WITHIN_MS);
    });
    return Promise.race([
        promise.catch(error => {
            logger.debug('[api/players] No answer', { message: error?.message });
            return otherwise;
        }),
        late,
    ]).finally(() => clearTimeout(timer));
}

/**
 * @param {Object} deps - Dependencies
 * @param {Object} deps.config - Config instance
 * @param {import('express').RequestHandler} deps.isAuthenticated - Admin login check
 * @param {Function} deps.asyncHandler - Async error wrapper
 * @param {Function} deps.getPlexClient
 * @param {Function} deps.getJellyfinClient
 * @returns {express.Router} Router
 */
module.exports = function createPlayersRouter({
    config,
    isAuthenticated,
    asyncHandler,
    getPlexClient,
    getJellyfinClient,
}) {
    const router = express.Router();
    const serverOf = type => (config.mediaServers || []).find(s => s?.enabled && s.type === type);

    /** What Plex itself remembers: also players from before Posterrama looked */
    async function plexPlayers(server) {
        const plex = await getPlexClient(server);
        const [devices, history] = await Promise.all([
            plex.query('/devices'),
            plex.query(
                '/status/sessions/history/all?sort=viewedAt:desc&X-Plex-Container-Start=0&X-Plex-Container-Size=300'
            ),
        ]);
        const seen = new Map();
        for (const { deviceID: id, viewedAt } of history?.MediaContainer?.Metadata || []) {
            const at = Number(viewedAt) * 1000;
            if (id && Date.now() - at < LATELY_MS)
                seen.set(String(id), Math.max(at, seen.get(String(id)) || 0));
        }
        return (devices?.MediaContainer?.Device || [])
            .filter(one => one?.clientIdentifier && one.name && seen.has(String(one.id)))
            .map(one => ({
                id: `plex:${one.clientIdentifier}`,
                name: one.name,
                source: 'plex',
                detail: one.platform,
                seen: seen.get(String(one.id)),
            }));
    }

    async function librariesOf(type, server) {
        if (type === 'plex') {
            const answer = await (await getPlexClient(server)).query('/library/sections');
            return (answer?.MediaContainer?.Directory || [])
                .filter(one => ['movie', 'show', 'artist'].includes(one?.type))
                .map(one => one.title);
        }
        const folders = await (await getJellyfinClient(server)).getLibraries();
        return (folders || [])
            .filter(
                one => !['boxsets', 'playlists', 'books', 'photos'].includes(one?.CollectionType)
            )
            .map(one => one.Name);
    }

    /** A player of a home cinema: what it says about itself, in a sentence */
    async function testDevice(type, { hostname, port }) {
        const { name } = DEVICE_TYPES[type];
        const server = deviceServer({ id: 'test', type, hostname, port });
        if (!server) throw new ApiError(400, 'Type the address first');
        try {
            return await DEVICES[type].test(server);
        } catch (error) {
            logger.warn(`[${name} Test] Failed: ${error.code || error.status || 'no player'}`);
            if (error.isPlain) throw new ApiError(400, error.message);
            throw new ApiError(
                400,
                error.status === 404
                    ? `Something answers there, but it is not ${name}. Are the address and the port right?`
                    : connectionProblem(error, {
                          name,
                          address: server.hostname,
                          port: server.port,
                      })
            );
        }
    }

    /**
     * @swagger
     * /api/players:
     *   get:
     *     summary: Get the players that Now playing can follow (admin)
     *     description: Players that show something now or did so lately, with the libraries of the media servers.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Players by name; the last used one first
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 players:
     *                   type: array
     *                   items:
     *                     type: object
     *                     properties:
     *                       id:
     *                         type: string
     *                         description: Stays the same when the player gets another name
     *                         example: homeassistant:media_player.film_room
     *                       name:
     *                         type: string
     *                       source:
     *                         type: string
     *                         enum: [plex, jellyfin, kodi, homeassistant, kaleidescape, zidoo, dune, rvolution]
     *                       detail:
     *                         type: string
     *                         description: The app or kind of device
     *                       playing:
     *                         type: boolean
     *                 libraries:
     *                   type: array
     *                   items:
     *                     type: string
     *       401:
     *         description: Unauthorized
     */
    router.get(
        '/api/players',
        isAuthenticated,
        asyncHandler(async (_req, res) => {
            const servers = ['plex', 'jellyfin']
                .map(type => [type, serverOf(type)])
                .filter(([, server]) => server);
            const [fromPlex, ...libraries] = await Promise.all([
                serverOf('plex') ? inTime(plexPlayers(serverOf('plex')), []) : [],
                ...servers.map(([type, server]) => inTime(librariesOf(type, server), [])),
            ]);
            const others = playerServers(config);
            const homeAssistant = others.find(one => one.type === HOME_ASSISTANT);
            const devices = deviceServers(config).map(one => ({
                id: String(playerId(one.type, one)),
                name: one.label,
                source: one.type,
            }));
            const isInUse = ({ id, source }) => {
                if (source === HOME_ASSISTANT)
                    return !!homeAssistant?.entities.includes(id.slice(HOME_ASSISTANT.length + 1));
                if (source === KODI) return others.some(one => one.type === KODI);
                return (
                    devices.some(one => one.id === id) || servers.some(([type]) => type === source)
                );
            };
            const playing = new Set(
                [
                    global.__posterramaSessionsPoller,
                    global.__posterramaJellyfinSessionsPoller,
                    global.__posterramaPlayerSessions,
                ].flatMap(poller => (poller?.getSessions().sessions || []).map(s => s.playerId))
            );
            const players = new Map();
            // What is chosen in Home Assistant is there, also when it did not answer yet
            for (const entity of homeAssistant?.entities || [])
                players.set(`${HOME_ASSISTANT}:${entity}`, {
                    id: `${HOME_ASSISTANT}:${entity}`,
                    name: entity.split('.')[1].replace(/_/g, ' '),
                    source: HOME_ASSISTANT,
                });
            players.set(kodiPlayer().id, kodiPlayer());
            for (const one of devices) players.set(one.id, one);
            // Our own list has the newest names
            for (const one of [...fromPlex, ...(global.__posterramaSeenPlayers?.list() || [])])
                players.set(one.id, { ...players.get(one.id), ...one });
            res.setHeader('Cache-Control', 'no-store');
            res.json({
                players: [...players.values()]
                    .filter(isInUse)
                    .map(({ seen, ...one }) => ({
                        ...one,
                        playing: playing.has(one.id),
                        seen: seen || 0,
                    }))
                    .sort((a, b) => Number(b.playing) - Number(a.playing) || b.seen - a.seen)
                    .map(({ seen: _seen, ...one }) => one),
                libraries: [...new Set(libraries.flat().filter(Boolean))],
            });
        })
    );

    /**
     * @swagger
     * /api/admin/test-player:
     *   post:
     *     summary: Test the connection with Kodi, Home Assistant or a player of a home cinema
     *     description: >
     *       Only reads. What is left out is taken from the stored settings, so a stored password or
     *       token does not have to be sent again. Home Assistant also gives its media players. The
     *       players of a home cinema are asked in the way that the manuals of their makers describe.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required:
     *               - type
     *             properties:
     *               type:
     *                 type: string
     *                 enum: [kodi, homeassistant, kaleidescape, zidoo, dune, rvolution]
     *               hostname:
     *                 type: string
     *                 description: Kodi or a player of a home cinema
     *                 example: 192.168.1.20
     *               port:
     *                 type: integer
     *                 description: Kodi or a player of a home cinema; what is usual when left out
     *                 example: 8080
     *               username:
     *                 type: string
     *                 description: Kodi
     *               password:
     *                 type: string
     *                 description: Kodi
     *               url:
     *                 type: string
     *                 description: Home Assistant
     *                 example: http://homeassistant.local:8123
     *               token:
     *                 type: string
     *                 description: Home Assistant
     *               insecureHttps:
     *                 type: boolean
     *     responses:
     *       200:
     *         description: It answers
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 success:
     *                   type: boolean
     *                 message:
     *                   type: string
     *                   example: Kodi 21.0 answers
     *                 players:
     *                   type: array
     *                   description: Only for Home Assistant
     *                   items:
     *                     type: object
     *                     properties:
     *                       id:
     *                         type: string
     *                       name:
     *                         type: string
     *       400:
     *         description: Something is missing or the connection failed; the message says what
     *       401:
     *         description: Unauthorized
     */
    router.post(
        '/api/admin/test-player',
        isAuthenticated,
        express.json(),
        asyncHandler(async (req, res) => {
            const { type, ...typed } = req.body || {};
            if (Object.hasOwn(DEVICE_TYPES, String(type)))
                return res.json({ success: true, message: await testDevice(type, typed) });
            const isKodi = type === KODI;
            if (!isKodi && type !== HOME_ASSISTANT)
                throw new ApiError(400, 'Choose which kind of player it is');
            const name = isKodi ? 'Kodi' : 'Home Assistant';
            const { players = {} } = await readConfig();
            const stored = (isKodi ? players.kodi : players.homeAssistant) || {};
            const secretOf = (value, key) =>
                isSecretPlaceholder(value) ? process.env[key] || '' : String(value).trim();
            const address = String(
                (isKodi ? (typed.hostname ?? stored.hostname) : (typed.url ?? stored.url)) || ''
            ).trim();
            if (!address) throw new ApiError(400, 'Type the address first');
            /** @type {any} */
            const server = {
                type,
                insecureHttps: (typed.insecureHttps ?? stored.insecureHttps) === true,
                ...(isKodi
                    ? {
                          hostname: address,
                          port: Number(typed.port ?? stored.port) || KODI_PORT,
                          username: String(typed.username ?? stored.username ?? ''),
                          password: secretOf(typed.password, KODI_PASSWORD),
                      }
                    : { url: address, token: secretOf(typed.token, HOME_ASSISTANT_TOKEN) }),
            };
            if (!isKodi && !server.token) throw new ApiError(400, 'Type the token first');
            try {
                if (isKodi) {
                    const { version } = await testKodi(server);
                    return res.json({ success: true, message: `Kodi ${version} answers` });
                }
                res.json({
                    success: true,
                    message: 'Home Assistant answers',
                    players: await listHomeAssistantPlayers(server),
                });
            } catch (error) {
                logger.warn(`[${name} Test] Failed: ${error.message}`);
                throw new ApiError(
                    400,
                    error.status === 404
                        ? `Something answers there, but it is not ${name}. Is the port right?`
                        : connectionProblem(error, {
                              name,
                              secret: isKodi ? 'user name and password' : 'token',
                              address,
                              port: isKodi ? server.port : undefined,
                              canTrust: true,
                          })
                );
            }
        })
    );

    return router;
};
