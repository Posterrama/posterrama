/** Front Row of this server, connected to the parts of Posterrama that it may use */

const logger = require('../../utils/logger');
const { DATA_DIR } = require('../../config/paths');
const { createFrontRow } = require('./index');
const { trusted } = require('./keys');
const { filmNight } = require('../film-night-runner');
const { playerServers, HOME_ASSISTANT } = require('../players');
const { askPlayer } = require('../../services/playerRequest');
const deviceStore = require('../../utils/deviceStore');
const wsHub = require('../../utils/wsHub');

const SERVICE = /^[a-z_]+\/[a-z_]+$/;

/**
 * @param {Object} deps
 * @param {any} deps.config
 * @param {import('express').RequestHandler} deps.isAuthenticated
 * @param {any} deps.cacheManager - Holds the answers of /get-config
 * @param {() => any[]|null} deps.getTitles
 * @param {(fn: Function) => any} deps.onRefresh
 */
module.exports = function startFrontRow({
    config,
    isAuthenticated,
    cacheManager,
    getTitles,
    onRefresh,
}) {
    /** The screens ask for their settings again: all of them, or only these */
    function tell(ids) {
        cacheManager?.clear?.('GET');
        const message = { kind: 'config-updated', payload: {} };
        if (!ids) return wsHub.broadcast(message);
        for (const id of ids) if (wsHub.isConnected(id)) wsHub.sendToDevice(id, message);
    }

    const homeAssistantOf = () =>
        playerServers(config).find(server => server.type === HOME_ASSISTANT);

    return createFrontRow({
        dir: DATA_DIR,
        keys: trusted(),
        logger,
        isAuthenticated,
        onChange: () => tell(),
        app: {
            getTitles,
            onRefresh,
            evening: () => filmNight()?.current() || null,
            planEvening: async ({ time, zone, film, screens }) => {
                const night = filmNight();
                if (!night) throw new Error('Film night is not ready');
                if (!night.status().settings.screens.length) await night.change({ screens });
                await night.start({ time, zone, film });
            },
            screens: async () =>
                (await deviceStore.getAll()).map(({ id, name }) => ({
                    id,
                    name,
                    connected: wsHub.isConnected(id),
                })),
            tell,
            hasHomeAssistant: () => !!homeAssistantOf(),
            homeAssistantEntities: async kinds => {
                const server = homeAssistantOf();
                if (!server) return [];
                const { data } = await askPlayer(server, '/api/states');
                return (Array.isArray(data) ? data : [])
                    .filter(one => kinds.includes(String(one?.entity_id).split('.')[0]))
                    .map(one => ({
                        id: one.entity_id,
                        name: one.attributes?.friendly_name || one.entity_id,
                    }));
            },
            homeAssistant: async (service, data) => {
                const server = homeAssistantOf();
                if (!server) throw new Error('Home Assistant is not connected');
                if (!SERVICE.test(service)) throw new Error('This is not a service');
                await askPlayer(server, `/api/services/${service}`, { body: data || {} });
            },
        },
    });
};
