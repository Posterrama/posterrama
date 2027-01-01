/**
 * Starting a film on a player of Plex, by way of the Plex server.
 *
 * Plex does not describe this officially. It is what its own apps and python-plexapi do, so an
 * answer that looks different is no player, and never a crash.
 */

const crypto = require('crypto');
const os = require('os');
const { resolveServerBase } = require('../routes/helpers/image-origin');
const { ANSWER_WITHIN_MS } = require('../lib/in-time');
const { getLocalIPAddress } = require('../lib/utils-helpers');
const { askPlayer } = require('./playerRequest');

// The app on a TV answers when the film is there
const START_WITHIN_MS = 10000;
const LIBRARY = 'com.plexapp.plugins.library';
// The same after a restart, otherwise Plex lists a new device every time
const OURSELVES = `posterrama-${crypto.createHash('sha256').update(os.hostname()).digest('hex').slice(0, 16)}`;

let commands = 0;

const containerOf = ({ data }) => data?.MediaContainer || {};
const look = (server, path) => askPlayer(server, path, { timeoutMs: ANSWER_WITHIN_MS });

/**
 * @param {any} server - Entry of mediaServers
 * @param {string} id - The ratingKey
 * @returns {Promise<{id: string, title: string, year: number|null, isFilm: boolean}|null>} null when it is not there
 */
async function plexTitle(server, id) {
    try {
        const [one] = [containerOf(await look(server, `/library/metadata/${id}`)).Metadata].flat();
        if (!one?.title) return null;
        return {
            id,
            title: String(one.title),
            year: Number(one.year) || null,
            isFilm: one.type === 'movie',
        };
    } catch (error) {
        if (error.status === 404) return null;
        throw error;
    }
}

/** @returns {Promise<Array<{id: string, name: string, detail: string}>>} The players that are open and can be operated */
async function plexPlayers(server) {
    return [containerOf(await look(server, '/clients')).Server]
        .flat()
        .filter(
            one =>
                one?.machineIdentifier &&
                one.name &&
                String(one.protocolCapabilities || '')
                    .split(',')
                    .some(can => can.trim() === 'playback')
        )
        .map(one => ({
            id: String(one.machineIdentifier),
            name: String(one.name),
            detail: String(one.product || one.deviceClass || '').replace(/^Plex for /, ''),
        }));
}

/** A key that lasts for a while, so that the real one stays here. Not every server gives one. */
const passingToken = server =>
    look(server, '/security/token?type=delegation&scope=all').then(
        answer => String(containerOf(answer).token || ''),
        () => ''
    );

/** Where the player finds the server: on this computer is somewhere else for a TV */
function addressOf(server) {
    const base = resolveServerBase(server);
    const isHere = /^(localhost|127\..+|\[::1\])$/.test(base.hostname);
    return {
        protocol: new URL(base.origin).protocol.slice(0, -1),
        address: isHere ? getLocalIPAddress() : base.hostname,
        port: base.port,
    };
}

/**
 * @param {any} server
 * @param {string} id - The ratingKey of a film
 * @param {string} player - From plexPlayers()
 * @param {number} [from] - In milliseconds
 */
async function startOnPlex(server, id, player, from = 0) {
    const headers = { 'X-Plex-Client-Identifier': OURSELVES, 'X-Plex-Product': 'Posterrama' };
    try {
        const { machineIdentifier } = containerOf(await look(server, '/identity'));
        const key = `/library/metadata/${id}`;
        const wish = new URLSearchParams({
            type: 'video',
            uri: `server://${machineIdentifier}/${LIBRARY}${key}`,
            shuffle: '0',
            repeat: '0',
            continuous: '0',
            own: '1',
        });
        const { playQueueID } = containerOf(
            await askPlayer(server, `/playQueues?${wish}`, {
                method: 'POST',
                headers,
                timeoutMs: START_WITHIN_MS,
            })
        );
        if (!machineIdentifier || !playQueueID) throw new Error('No queue');
        const token = await passingToken(server);
        const command = new URLSearchParams({
            commandID: String(++commands),
            providerIdentifier: LIBRARY,
            machineIdentifier,
            ...addressOf(server),
            type: 'video',
            offset: String(from),
            key,
            containerKey: `/playQueues/${playQueueID}?window=100&own=1`,
            ...(token && { token }),
        });
        await askPlayer(server, `/player/playback/playMedia?${command}`, {
            headers: { ...headers, 'X-Plex-Target-Client-Identifier': player },
            timeoutMs: START_WITHIN_MS,
            isText: true,
        });
    } catch (error) {
        // The error of the network has the whole address in it, and that has the passing key, so it
        // does not go along as the cause
        // eslint-disable-next-line preserve-caught-error
        throw new Error(
            `Plex did not start the film (${error.status || error.code || 'no queue'})`
        );
    }
}

module.exports = { plexTitle, plexPlayers, startOnPlex };
