/**
 * Knows what is playing on Plex, Jellyfin, Kodi, in Home Assistant and on the players of a home
 * cinema, and tells the admin and the displays when that changes
 */

const logger = require('../utils/logger');
const wsHub = require('../utils/wsHub');
const { toPublicSession } = require('../routes/helpers/public-sessions');
const PlexSessionsPoller = require('../services/plexSessionsPoller');
const JellyfinSessionsPoller = require('../services/jellyfinSessionsPoller');
const PlayerPoller = require('../services/playerPoller');
const { readKodi, kodiPlayer } = require('../services/kodi');
const { readHomeAssistant } = require('../services/homeAssistant');
const { DEVICES } = require('../services/devices');
const { KODI, HOME_ASSISTANT, playerServers, deviceServers } = require('./players');
const { createLibraryMatch, withPoster } = require('./library-match');
const { createSeenPlayers } = require('./seen-players');
const { createPictureCheck } = require('./picture-check');
const { createLookAgain } = require('./look-again');
const { watched } = require('./watched');

// How soon a player that was added, changed or taken away in the settings is noticed
const SETTINGS_MS = 3000;

/**
 * All other players together, with the same questions as one poller. They only ask something when
 * they are in use.
 */
function startPlayerPollers({
    config,
    getPlexClient,
    getJellyfinClient,
    getTitles,
    seen,
    changed,
}) {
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
    /** The players of a home cinema by id, with the settings they were started with
     * @type {Map<string, {settings: string, player: any}>} */
    const devices = new Map();
    const all = () => [...[...devices.values()].map(one => one.player), ...pollers];

    const getSessions = () => {
        const answers = all().map(one => one.getSessions());
        return {
            sessions: answers.flatMap(one => one.sessions),
            lastUpdate: Math.max(...answers.map(one => one.lastUpdate || 0)) || null,
            isActive: answers.some(one => one.isActive),
        };
    };
    const tell = () => {
        const { sessions } = getSessions();
        changed('players', sessions);
        wsHub.broadcastAdmin({
            kind: 'player-sessions',
            payload: {
                sessions: sessions.map(s => toPublicSession(s, s._source)),
                timestamp: Date.now(),
            },
        });
    };

    /** Every player has a connection of its own; one that did not change keeps it */
    function followSettings() {
        const wanted = new Map(
            deviceServers(config)
                .filter(server => DEVICES[server.type])
                .map(server => [server.id, server])
        );
        let isLess = false;
        for (const [id, { settings, player }] of devices) {
            if (JSON.stringify(wanted.get(id)) === settings) continue;
            player.removeAllListeners('sessions');
            player.stop();
            devices.delete(id);
            isLess = true;
        }
        for (const [id, server] of wanted) {
            if (devices.has(id)) continue;
            const player = DEVICES[server.type].follow({ server, finish: withPosters });
            devices.set(id, { settings: JSON.stringify(server), player });
            player.on('sessions', tell);
            player.start();
        }
        if (isLess) tell();
    }

    for (const poller of pollers) {
        poller.on('sessions', tell);
        poller.start();
    }
    followSettings();
    const settingsTimer = setInterval(followSettings, SETTINGS_MS);
    settingsTimer.unref?.();
    return {
        getSessions,
        stop: () => {
            clearInterval(settingsTimer);
            for (const one of all()) one.stop();
        },
    };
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
    const lookAgain = createLookAgain(message => wsHub.broadcast(message));
    const changed = (source, sessions) => {
        watched().look(source, sessions);
        lookAgain(source, sessions);
    };
    global.__posterramaSeenPlayers = seen;
    global.__posterramaPlayerSessions = startPlayerPollers({
        config,
        getPlexClient,
        getJellyfinClient,
        getTitles,
        seen,
        changed,
    });

    // Initialize Plex Sessions Poller
    (async () => {
        try {
            logger.info('Initializing Plex sessions poller...');
            const sessionsPoller = new PlexSessionsPoller({
                getPlexClient,
                config,
                pollInterval: 10000, // 10 seconds
            });

            // Store globally for access in routes
            global.__posterramaSessionsPoller = sessionsPoller;

            // Broadcast sessions updates via WebSocket
            sessionsPoller.on('sessions', sessions => {
                changed('plex', sessions);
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

            logger.info('Plex sessions poller initialized successfully');
        } catch (error) {
            logger.error('Failed to initialize Plex sessions poller:', error);
            // Don't crash the server if poller fails
        }
    })();

    // Initialize Jellyfin Sessions Poller
    (async () => {
        try {
            logger.info('Initializing Jellyfin sessions poller...');
            const jellyfinSessionsPoller = new JellyfinSessionsPoller({
                getJellyfinClient,
                config,
                pollInterval: 10000, // 10 seconds
            });

            // Store globally for access in routes
            global.__posterramaJellyfinSessionsPoller = jellyfinSessionsPoller;

            // Broadcast sessions updates via WebSocket
            jellyfinSessionsPoller.on('sessions', sessions => {
                changed('jellyfin', sessions);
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

            logger.info('Jellyfin sessions poller initialized successfully');
        } catch (error) {
            logger.error('Failed to initialize Jellyfin sessions poller:', error);
            // Don't crash the server if poller fails
        }
    })();
}

module.exports = { startSessionPollers };
