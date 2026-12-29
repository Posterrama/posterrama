/**
 * The people who use Plex and Jellyfin, for the choice whose playback a display follows
 */

const express = require('express');
const logger = require('../utils/logger');

// The admin waits for the names before it opens a dialog, and a server that is off can take minutes
const ANSWER_WITHIN_MS = 3000;

/**
 * @param {Object} deps - Dependencies
 * @param {Object} deps.config - Config instance
 * @param {import('express').RequestHandler} deps.isAuthenticated - Admin login check
 * @param {Function} deps.asyncHandler - Async error wrapper
 * @param {Function} deps.getPlexClient
 * @param {Function} [deps.getJellyfinClient]
 * @returns {express.Router} Router
 */
module.exports = function createPlexUsersRouter({
    config,
    isAuthenticated,
    asyncHandler,
    getPlexClient,
    getJellyfinClient,
}) {
    const router = express.Router();

    /** The people on the Jellyfin servers; without the right to ask, who is watching now */
    async function jellyfinUsers(servers) {
        const lists = await Promise.all(
            servers.map(async server => {
                let timer;
                try {
                    const ask = async () => (await getJellyfinClient(server)).http.get('/Users');
                    const late = new Promise((_, reject) => {
                        timer = setTimeout(
                            () => reject(new Error('No answer in time')),
                            ANSWER_WITHIN_MS
                        );
                    });
                    const { data } = await Promise.race([ask(), late]);
                    return (Array.isArray(data) ? data : [])
                        .filter(one => one?.Name && !one.Policy?.IsDisabled)
                        .map(one => ({ id: one.Id ?? null, username: one.Name }));
                } catch (e) {
                    logger.debug('[api/plex/users] Jellyfin gives no users', {
                        message: e?.message,
                    });
                    return [];
                } finally {
                    clearTimeout(timer);
                }
            })
        );
        const found = lists.flat();
        const poller = global.__posterramaJellyfinSessionsPoller;
        const watching = (poller?.getSessions?.()?.sessions || []).map(one => ({
            id: one?.User?.id ?? null,
            username: one?.username,
        }));
        return (found.length ? found : watching)
            .filter(one => one.username)
            .map(one => ({ ...one, title: one.username, email: null, thumb: null }));
    }

    /**
     * @swagger
     * /api/plex/users:
     *   get:
     *     summary: Get the users of Plex and Jellyfin (admin)
     *     description: Returns users with access to the configured Plex and Jellyfin servers (best-effort).
     *     tags: ['Admin', 'Plex']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Users list
     */
    router.get(
        '/api/plex/users',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            const plexServer = (config.mediaServers || []).find(
                s => s.enabled && s.type === 'plex'
            );
            const token =
                plexServer?.token ||
                (plexServer?.tokenEnvVar && process.env[plexServer.tokenEnvVar]
                    ? process.env[plexServer.tokenEnvVar]
                    : null);

            const jellyfinServers = getJellyfinClient
                ? (config.mediaServers || []).filter(s => s.enabled && s.type === 'jellyfin')
                : [];
            const hasPlex = !!(plexServer && token);

            if (!hasPlex && !jellyfinServers.length) {
                return res.status(200).json({
                    success: false,
                    error: 'Plex server not configured (missing token)',
                    users: [],
                });
            }

            // Prefer Plex server's /accounts (includes shared users) over plex.tv Home users.
            // /accounts can require an admin token; if unavailable we fall back to active sessions.
            const users = [];
            try {
                const plex = hasPlex ? await getPlexClient(plexServer) : null;
                if (plex?.query) {
                    try {
                        const accounts = await plex.query('/accounts');
                        const accountRaw = accounts?.MediaContainer?.Account;
                        const accountList = Array.isArray(accountRaw)
                            ? accountRaw
                            : accountRaw
                              ? [accountRaw]
                              : [];

                        accountList.forEach(account => {
                            const username = account?.name || account?.title || account?.username;
                            if (!username) return;
                            users.push({
                                id: account?.id ?? null,
                                username,
                                title: username,
                                email: account?.email || null,
                                thumb: account?.thumb || null,
                            });
                        });
                    } catch (e) {
                        logger.debug('[api/plex/users] /accounts unavailable', {
                            message: e?.message,
                        });
                    }
                }
            } catch (e) {
                logger.debug('[api/plex/users] getPlexClient failed', { message: e?.message });
            }

            // Fallback: infer users from recent sessions
            if (hasPlex && users.length === 0) {
                try {
                    const poller = global.__posterramaSessionsPoller;
                    const sessions = poller?.getSessions?.()?.sessions || [];
                    sessions.forEach(session => {
                        const username = session?.User?.title || session?.username;
                        if (!username) return;
                        users.push({
                            id: session?.User?.id ?? null,
                            username,
                            title: username,
                            email: null,
                            thumb: session?.User?.thumb || null,
                        });
                    });
                } catch (_) {
                    /* ignore */
                }
            }

            if (jellyfinServers.length) users.push(...(await jellyfinUsers(jellyfinServers)));

            // De-dup + sort
            const uniqueUsers = users
                .filter(u => u && u.username)
                .reduce((acc, user) => {
                    if (!acc.find(u => u.username === user.username)) acc.push(user);
                    return acc;
                }, [])
                .sort((a, b) => (a.username || '').localeCompare(b.username || ''));

            if (uniqueUsers.length === 0) {
                return res.status(200).json({
                    success: false,
                    error: `No ${jellyfinServers.length ? '' : 'Plex '}users found (insufficient permissions or no recent sessions)`,
                    users: [],
                });
            }

            // Cache for other subsystems (e.g., MQTT discovery option lists)
            try {
                global.__posterramaPlexUsersCache = uniqueUsers;
            } catch (_) {
                /* ignore */
            }

            res.json({ success: true, users: uniqueUsers });
        })
    );

    return router;
};
