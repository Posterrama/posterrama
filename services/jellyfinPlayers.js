/**
 * Starting a film on a player of Jellyfin or Emby, with their remote control.
 *
 * https://api.jellyfin.org/#tag/Session/operation/Play
 */

const { ANSWER_WITHIN_MS } = require('../lib/in-time');

const START_WITHIN_MS = 10000;
const TICKS = 10000;

/**
 * @param {any} client - From getJellyfinClient()
 * @param {string} id
 * @returns {Promise<{id: string, title: string, year: number|null, isFilm: boolean}|null>} null when it is not there
 */
async function jellyfinTitle(client, id) {
    const { data } = await client.http.get('/Items', {
        params: { Ids: id, IncludeItemTypes: 'Movie,Series', Recursive: true },
        timeout: ANSWER_WITHIN_MS,
    });
    const one = data?.Items?.[0];
    if (!one?.Name) return null;
    return {
        id: String(one.Id || id),
        title: String(one.Name),
        year: Number(one.ProductionYear) || null,
        isFilm: one.Type === 'Movie',
    };
}

/** @returns {Promise<Array<{id: string, name: string, detail: string}>>} The players that are open and can be operated */
async function jellyfinPlayers(client) {
    const { data } = await client.http.get('/Sessions', { timeout: ANSWER_WITHIN_MS });
    return (Array.isArray(data) ? data : [])
        .filter(
            one =>
                one?.Id &&
                one.SupportsRemoteControl === true &&
                [one.PlayableMediaTypes].flat().includes('Video')
        )
        .map(one => ({
            id: String(one.Id),
            name: String(one.DeviceName || one.Client || 'Player'),
            detail: String(one.Client || ''),
        }));
}

/**
 * @param {any} client
 * @param {string} id - Of a film
 * @param {string} player - From jellyfinPlayers()
 * @param {number} [from] - In milliseconds
 */
async function startOnJellyfin(client, id, player, from = 0) {
    await client.http.post(`/Sessions/${encodeURIComponent(player)}/Playing`, undefined, {
        params: {
            playCommand: 'PlayNow',
            itemIds: id,
            ...(from && { startPositionTicks: from * TICKS }),
        },
        timeout: START_WITHIN_MS,
    });
}

module.exports = { jellyfinTitle, jellyfinPlayers, startOnJellyfin };
