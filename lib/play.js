/**
 * Start a film on a player in the house: which players can do that now, and doing it.
 *
 * Plex and Jellyfin only play what is in their own library. Kodi has a library of its own, so there
 * the film is looked up by its title and year.
 */

const logger = require('../utils/logger');
const { inTime } = require('./in-time');
const { plain } = require('./coming-soon');
const { KODI, playerServers } = require('./players');
const { plexTitle, plexPlayers, startOnPlex } = require('../services/plexPlayers');
const { jellyfinTitle, jellyfinPlayers, startOnJellyfin } = require('../services/jellyfinPlayers');
const { findKodiFilm, startKodiFilm, kodiPlayer } = require('../services/kodi');

const NAMES = { plex: 'Plex', jellyfin: 'Jellyfin', [KODI]: 'Kodi' };

/** What somebody asks that cannot be; the route answers with it */
class PlayError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

/**
 * Which server a title comes from, and its number there. A name of a server can have any sign in
 * it, so the servers are compared with the key and not the other way around.
 * @param {any} config
 * @param {string} key - As in /get-media
 * @returns {{type: string, server: any, id: string}|null}
 */
function placeOf(config, key) {
    const servers = (config.mediaServers || []).filter(one => one?.enabled);
    for (const server of servers) {
        const [start, right] =
            server.type === 'plex'
                ? [`plex-${server.name}-`, /^\d+$/]
                : [`jellyfin_${server.name}_`, /^[\da-f-]+$/i];
        const id = key.startsWith(start) ? key.slice(start.length) : '';
        if (right.test(id) && NAMES[server.type]) return { type: server.type, server, id };
    }
    // Earlier keys do not say which server it is
    const [, id] = /^jellyfin_([\da-f-]+)$/i.exec(key) || [];
    const server = id && servers.find(one => one.type === 'jellyfin');
    return server ? { type: 'jellyfin', server, id } : null;
}

/**
 * The same, and for a poster pack or a picture of somebody themselves the place of that film on a
 * server, when it is certain which one that is
 * @param {any} config
 * @param {any[]|null} titles - The playlist
 * @param {string} key
 */
function homeOf(config, titles, key) {
    const place = placeOf(config, key);
    if (place) return place;
    const all = titles || [];
    const own = all.find(one => one?.key === key);
    if (!own?.title || own.comingSoon) return null;
    const name = plain(own.title);
    const same = all.filter(
        one =>
            one?.type === own.type &&
            !one.comingSoon &&
            one.title &&
            plain(one.title) === name &&
            (!own.year || Number(one.year) === Number(own.year)) &&
            placeOf(config, String(one.key || ''))
    );
    // Two films can have the same name
    return same.length && (own.year || same.length === 1) ? placeOf(config, same[0].key) : null;
}

/**
 * @param {Object} deps
 * @param {any} deps.config
 * @param {(server: any) => Promise<any>} deps.getJellyfinClient
 * @param {() => any[]|null} deps.getTitles - The playlist
 */
function createPlay({ config, getJellyfinClient, getTitles }) {
    const titleAt = async ({ type, server, id }) =>
        type === 'plex'
            ? plexTitle(server, id)
            : jellyfinTitle(await getJellyfinClient(server), id);
    const playersAt = async ({ type, server }) =>
        type === 'plex' ? plexPlayers(server) : jellyfinPlayers(await getJellyfinClient(server));

    /** What we know of it ourselves, for when its server does not answer */
    function remembered(key) {
        const one = (getTitles() || []).find(title => title?.key === key);
        if (!one?.title) return null;
        return {
            title: String(one.title),
            year: Number(one.year) || null,
            isFilm: one.type === 'movie' && !one.comingSoon,
        };
    }

    const kodi = () => playerServers(config).find(one => one.type === KODI);

    /** @param {string} key */
    async function list(key) {
        const place = homeOf(config, getTitles(), key);
        const [there, players] = place
            ? await Promise.all([inTime(titleAt(place)), inTime(playersAt(place), [])])
            : [];
        const film = there || remembered(key);
        if (!film?.isFilm) return { title: film?.title || '', players: [] };
        const found = [];
        if (there)
            for (const { id, name, detail } of players)
                found.push({ id: `${place.type}:${id}`, name, source: place.type, detail });
        const server = kodi();
        if (server && (await inTime(findKodiFilm(server, film), null)) !== null)
            found.push({ ...kodiPlayer(), detail: '' });
        return { title: film.title, players: found };
    }

    /** What starts the film there; looks again, because a player can be gone by now */
    async function starterFor(key, player, from) {
        const place = homeOf(config, getTitles(), key);
        const type = player.split(':')[0];
        const gone = () =>
            new PlayError(404, 'This player is not there now. Open its app and try again');
        if (type === KODI) {
            const server = kodi();
            const there = place && (await inTime(titleAt(place)));
            const film = there || remembered(key);
            if (!server || !film?.isFilm || player !== kodiPlayer().id) throw gone();
            const number = await findKodiFilm(server, film);
            if (number === null) throw new PlayError(404, 'This film is not in Kodi');
            return () => startKodiFilm(server, number, from);
        }
        if (!place) throw new PlayError(404, 'This film is not in your library');
        if (type !== place.type) throw gone();
        const [film, players] = await Promise.all([titleAt(place), playersAt(place)]);
        if (!film) throw new PlayError(404, 'This film is not in your library any more');
        if (!film.isFilm) throw new PlayError(400, 'Only films can start from here');
        const one = players.find(({ id }) => `${type}:${id}` === player);
        if (!one) throw gone();
        return async () =>
            type === 'plex'
                ? startOnPlex(place.server, film.id, one.id, from)
                : startOnJellyfin(await getJellyfinClient(place.server), film.id, one.id, from);
    }

    /**
     * @param {string} key
     * @param {string} player - An id from list()
     * @param {number} [from] - Where to begin, in milliseconds
     */
    async function start(key, player, from = 0) {
        const name = NAMES[player.split(':')[0]];
        const failed = (error, message) => {
            if (error instanceof PlayError) return error;
            logger.warn('[Play] The film did not start', { on: name, error: error?.message });
            return new PlayError(502, message);
        };
        const begin = await starterFor(key, player, from).catch(error => {
            throw failed(error, `${name} does not answer. Is it on?`);
        });
        await begin().catch(error => {
            throw failed(error, 'The player did not start the film. Try it on the player itself');
        });
    }

    return { list, start };
}

module.exports = { PlayError, createPlay, homeOf };
