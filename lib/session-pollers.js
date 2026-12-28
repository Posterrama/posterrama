/**
 * Asks Plex and Jellyfin every few seconds what is playing, and tells the admin
 */

const logger = require('../utils/logger');
const wsHub = require('../utils/wsHub');
const { toPublicSession } = require('../routes/helpers/public-sessions');
const PlexSessionsPoller = require('../services/plexSessionsPoller');
const JellyfinSessionsPoller = require('../services/jellyfinSessionsPoller');

/**
 * @param {Object} deps - Dependencies
 * @param {Object} deps.config - Config instance
 * @param {Function} deps.getPlexClient
 * @param {Function} deps.getJellyfinClient
 */
function startSessionPollers({ config, getPlexClient, getJellyfinClient }) {
    // Initialize Plex Sessions Poller
    (async () => {
        try {
            logger.info('🎬 Initializing Plex sessions poller...');
            const sessionsPoller = new PlexSessionsPoller({
                getPlexClient,
                config,
                pollInterval: 10000, // 10 seconds
            });

            // Store globally for access in routes
            global.__posterramaSessionsPoller = sessionsPoller;

            // Broadcast sessions updates via WebSocket
            sessionsPoller.on('sessions', sessions => {
                wsHub.broadcastAdmin({
                    kind: 'plex-sessions',
                    // A signal to reload; viewers and players stay on the server
                    payload: {
                        sessions: sessions.map(s => toPublicSession(s, 'plex')),
                        timestamp: Date.now(),
                    },
                });
            });

            // Start polling
            sessionsPoller.start();

            logger.info('✅ Plex sessions poller initialized successfully');
        } catch (error) {
            logger.error('❌ Failed to initialize Plex sessions poller:', error);
            // Don't crash the server if poller fails
        }
    })();

    // Initialize Jellyfin Sessions Poller
    (async () => {
        try {
            logger.info('🎬 Initializing Jellyfin sessions poller...');
            const jellyfinSessionsPoller = new JellyfinSessionsPoller({
                getJellyfinClient,
                config,
                pollInterval: 10000, // 10 seconds
            });

            // Store globally for access in routes
            global.__posterramaJellyfinSessionsPoller = jellyfinSessionsPoller;

            // Broadcast sessions updates via WebSocket
            jellyfinSessionsPoller.on('sessions', sessions => {
                wsHub.broadcastAdmin({
                    kind: 'jellyfin-sessions',
                    payload: {
                        sessions: sessions.map(s => toPublicSession(s, 'jellyfin')),
                        timestamp: Date.now(),
                    },
                });
            });

            // Start polling
            jellyfinSessionsPoller.start();

            logger.info('✅ Jellyfin sessions poller initialized successfully');
        } catch (error) {
            logger.error('❌ Failed to initialize Jellyfin sessions poller:', error);
            // Don't crash the server if poller fails
        }
    })();
}

module.exports = { startSessionPollers };
