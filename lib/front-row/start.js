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
const { ffmpegPath } = require('../../utils/ffmpeg-path');

const SERVICE = /^[a-z_]+\/[a-z_]+$/;
const ENTITY = /^[a-z_]+\.[a-z0-9_]+$/;

const MOST_PICTURE = 30 * 1024 * 1024;

/** A picture as a screen gets it. Only of this server itself, whatever the address says. */
async function pictureOf(address, port) {
    const here = `http://127.0.0.1:${port}`;
    const url = new URL(address, here);
    if (url.origin !== here) throw new Error('This is not a picture of this server');
    const answer = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60000) });
    if (!answer.ok) throw new Error(`The server says ${answer.status}`);
    // A drawing is what stands in for a poster that could not be fetched
    if (!/^image\/(?!svg)/.test(answer.headers.get('content-type') || ''))
        throw new Error('There is no picture');
    const bytes = Buffer.from(await answer.arrayBuffer());
    if (!bytes.length || bytes.length > MOST_PICTURE) throw new Error('This picture is not right');
    return bytes;
}

/**
 * @param {Object} deps
 * @param {any} deps.config
 * @param {import('express').RequestHandler} deps.isAuthenticated
 * @param {any} deps.cacheManager - Holds the answers of /get-config
 * @param {() => any[]|null} deps.getTitles
 * @param {(fn: Function) => any} deps.onRefresh
 * @param {() => number|string} deps.getPort - On which this server answers
 */
module.exports = function startFrontRow({
    config,
    isAuthenticated,
    cacheManager,
    getTitles,
    onRefresh,
    getPort,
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

    const frontRow = createFrontRow({
        dir: DATA_DIR,
        keys: trusted(),
        logger,
        isAuthenticated,
        onChange: () => tell(),
        app: {
            getTitles,
            onRefresh,
            picture: address => pictureOf(address, getPort()),
            ffmpeg: ffmpegPath,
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
            poke: ids => {
                for (const id of ids)
                    if (wsHub.isConnected(id)) wsHub.sendToDevice(id, { kind: 'front-row' });
            },
            wake: ids => {
                for (const id of ids)
                    if (wsHub.isConnected(id))
                        wsHub.sendCommand(id, { type: 'power.on', payload: {} });
            },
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
            homeAssistantState: async id => {
                const server = homeAssistantOf();
                if (!server) throw new Error('Home Assistant is not connected');
                if (!ENTITY.test(id)) throw new Error('This is not a device');
                const { data } = await askPlayer(server, `/api/states/${id}`, { timeoutMs: 3000 });
                return String(data?.state ?? '');
            },
            homeAssistant: async (service, data) => {
                const server = homeAssistantOf();
                if (!server) throw new Error('Home Assistant is not connected');
                if (!SERVICE.test(service)) throw new Error('This is not a service');
                await askPlayer(server, `/api/services/${service}`, { body: data || {} });
            },
        },
    });
    process.on('exit', () => frontRow.leaving());
    return frontRow;
};

module.exports.pictureOf = pictureOf;
