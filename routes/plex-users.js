/**
 * The people who use the Plex server, for the choice whose playback a display follows
 */

const express = require('express');
const logger = require('../utils/logger');

/**
 * @param {Object} deps - Dependencies
 * @param {Object} deps.config - Config instance
 * @param {import('express').RequestHandler} deps.isAuthenticated - Admin login check
 * @param {Function} deps.asyncHandler - Async error wrapper
 * @param {Function} deps.getPlexClient
 * @returns {express.Router} Router
 */
module.exports = function createPlexUsersRouter({
    config,
    isAuthenticated,
    asyncHandler,
    getPlexClient,
}) {
    const router = express.Router();

    /**
     * @swagger
     * /api/plex/users:
     *   get:
     *     summary: Get Plex users (admin)
     *     description: Returns users with access to the configured Plex server (best-effort).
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

            if (!plexServer || !token) {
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
                const plex = await getPlexClient(plexServer);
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
            if (users.length === 0) {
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
                    error: 'No Plex users found (insufficient permissions or no recent sessions)',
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
