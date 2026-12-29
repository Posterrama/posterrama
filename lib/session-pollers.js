/**
 * Asks Plex, Jellyfin, Kodi and Home Assistant every few seconds what is playing, and tells the admin
 */

const logger = require('../utils/logger');
const wsHub = require('../utils/wsHub');
const { toPublicSession } = require('../routes/helpers/public-sessions');
const PlexSessionsPoller = require('../services/plexSessionsPoller');
const JellyfinSessionsPoller = require('../services/jellyfinSessionsPoller');
const PlayerPoller = require('../services/playerPoller');
const { readKodi, kodiPlayer } = require('../services/kodi');
const { readHomeAssistant } = require('../services/homeAssistant');
const { KODI, HOME_ASSISTANT, playerServers } = require('./players');
const { createLibraryMatch, withPoster } = require('./library-match');
const { createSeenPlayers } = require('./seen-players');
const { createPictureCheck } = require('./picture-check');

/**
 * Kodi and Home Assistant together, with the same questions as one poller. They only ask something
 * when they are in use.
 */
function startPlayerPollers({ config, getPlexClient, getJellyfinClient, getTitles, seen }) {
    const findInLibrary = createLibraryMatch({
        config,
        getTitles,
        getPlexClient,
        getJellyfinClient,
    });
    const isThere = createPictureCheck(config);
    const withPosters = async sessions =>
        (await Promise.all(sessions.map(one => withPoster(one, findInLibrary, isThere)))).filter(
            Boolean
        );
    const getServer = type => () => playerServers(config).find(one => one.type === type);
    const pollers = [
        new PlayerPoller({
            name: 'Kodi',
            getServer: getServer(KODI),
            read: async server => {
                const sessions = await readKodi(server);
                seen.note([kodiPlayer()]);
                return withPosters(sessions);
            },
        }),
        new PlayerPoller({
            name: 'Home Assistant',
            getServer: getServer(HOME_ASSISTANT),
            read: async server => {
                const { sessions, players } = await readHomeAssistant(server);
                seen.note(players);
                return withPosters(sessions);
            },
        }),
    ];
    const getSessions = () => {
        const all = pollers.map(poller => poller.getSessions());
        return {
            sessions: all.flatMap(one => one.sessions),
            lastUpdate: Math.max(...all.map(one => one.lastUpdate || 0)) || null,
            isActive: all.some(one => one.isActive),
        };
    };
    for (const poller of pollers) {
        poller.on('sessions', () =>
            wsHub.broadcastAdmin({
                kind: 'player-sessions',
                payload: {
                    sessions: getSessions().sessions.map(s => toPublicSession(s, s._source)),
                    timestamp: Date.now(),
                },
            })
        );
        poller.start();
    }
    return { getSessions, stop: () => pollers.forEach(poller => poller.stop()) };
}

/**
 * @param {Object} deps - Dependencies
 * @param {Object} deps.config - Config instance
 * @param {Function} deps.getPlexClient
 * @param {Function} deps.getJellyfinClient
 * @param {() => any[]|null} [deps.getTitles] - The playlist
 */
function startSessionPollers({ config, getPlexClient, getJellyfinClient, getTitles = () => null }) {
    const seen = createSeenPlayers();
    global.__posterramaSeenPlayers = seen;
    global.__posterramaPlayerSessions = startPlayerPollers({
        config,
        getPlexClient,
        getJellyfinClient,
        getTitles,
        seen,
    });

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

            sessionsPoller.on('players', seen.note);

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

            jellyfinSessionsPoller.on('players', seen.note);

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
