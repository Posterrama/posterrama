/**
 * Small questions to the library of a Plex or Jellyfin, for the app on the phone. They go to the
 * server itself: the playlist has only a part of a large library, and does not know what was watched
 * since. Only the libraries that Posterrama may show are looked at.
 */

const { ANSWER_WITHIN_MS } = require('./in-time');
const { libraryInUse } = require('./source-utils');
const { askPlayer } = require('../services/playerRequest');

const KINDS = { movies: 'movie', tvshows: 'show' };

/** @param {any} server - Entry of mediaServers @returns {Promise<any>} The MediaContainer */
const askPlex = async (server, path) =>
    (await askPlayer(server, path, { timeoutMs: ANSWER_WITHIN_MS })).data?.MediaContainer || {};
const askJellyfin = async (client, path, params) =>
    (await client.http.get(path, { params, timeout: ANSWER_WITHIN_MS })).data;

/** @returns {Promise<Array<{id: string, kind: string}>>} The film and series libraries in use */
async function plexParts(server) {
    const isInUse = libraryInUse(server);
    return [(await askPlex(server, '/library/sections')).Directory]
        .flat()
        .filter(one => ['movie', 'show'].includes(one?.type) && isInUse(one.title))
        .map(one => ({ id: String(one.key), kind: one.type }));
}

/** @returns {Promise<Array<{id: string, kind: string}>>} The same; of a mixed library the kind is empty */
async function jellyfinParts(client, server) {
    const isInUse = libraryInUse(server);
    const all = await askJellyfin(client, '/Library/VirtualFolders');
    return (Array.isArray(all) ? all : [])
        .filter(one => isInUse(one?.Name) && (one.ItemId || one.Id))
        .filter(one => !one.CollectionType || KINDS[one.CollectionType])
        .map(one => ({ id: one.ItemId || one.Id, kind: KINDS[one.CollectionType] || '' }));
}

/**
 * For whom Jellyfin remembers what was watched. A key belongs to nobody, and then it is the one who
 * used it last.
 * @param {any} client - From getJellyfinClient()
 * @returns {Promise<string>} Empty when there is nobody
 */
async function jellyfinViewer(client) {
    const me = await askJellyfin(client, '/Users/Me').catch(() => null);
    if (me?.Id) return String(me.Id);
    const all = await askJellyfin(client, '/Users').catch(() => []);
    const last = one => Date.parse(one.LastActivityDate) || 0;
    const [one] = (Array.isArray(all) ? all : [])
        .filter(one => one?.Id && !one.Policy?.IsDisabled)
        .sort((a, b) => last(b) - last(a));
    return one ? String(one.Id) : '';
}

/** A picture by way of Posterrama, without the address or key of the server */
const imageOf = (server, path) =>
    path
        ? `/image?server=${encodeURIComponent(server.name)}&path=${encodeURIComponent(path)}`
        : null;

/** What of a title goes to the phone; the key is the one of /get-media */
const plexTile = (server, item) => ({
    key: `plex-${server.name}-${item.ratingKey}`,
    title: String(item.title),
    year: Number(item.year) || null,
    isSeries: item.type === 'show',
    posterUrl: imageOf(server, item.thumb),
});
const jellyfinTile = (server, item) => ({
    key: `jellyfin_${server.name}_${item.Id}`,
    title: String(item.Name),
    year: Number(item.ProductionYear) || null,
    isSeries: item.Type === 'Series',
    posterUrl: item.ImageTags?.Primary ? imageOf(server, `/Items/${item.Id}/Images/Primary`) : null,
});

module.exports = {
    askPlex,
    askJellyfin,
    plexParts,
    jellyfinParts,
    jellyfinViewer,
    imageOf,
    plexTile,
    jellyfinTile,
};
