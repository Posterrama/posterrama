/**
 * Films that somebody stopped halfway, to go on with from the app on the phone. Plex and Jellyfin
 * remember this themselves; nothing is kept here.
 */

const { inTime } = require('./in-time');
const {
    askPlex,
    askJellyfin,
    plexParts,
    jellyfinParts,
    jellyfinViewer,
    plexTile,
    jellyfinTile,
} = require('./home-library');

const MOST = 12;
const MINUTE = 60 * 1000;
// Only looked whether it was the right one
const BEGUN = 3 * MINUTE;
const BEGUN_PART = 0.05;
// The titles at the end are not the film
const DONE = 0.92;
const SHORTEST = 30 * MINUTE;
// Nobody goes on with what was stopped last winter
const FORGOTTEN = 180 * 24 * 60 * MINUTE;
const TICKS = 10000;

const readers = {
    async plex(server) {
        const parts = (await plexParts(server)).filter(one => one.kind === 'movie');
        const lists = await Promise.all(
            parts.map(one => askPlex(server, `/library/sections/${one.id}/onDeck`))
        );
        return lists
            .flatMap(one => one.Metadata || [])
            .filter(one => one?.type === 'movie')
            .map(one => ({
                ...plexTile(server, one),
                at: Number(one.viewOffset) || 0,
                length: Number(one.duration) || 0,
                stoppedAt: (Number(one.lastViewedAt) || 0) * 1000,
            }));
    },
    async jellyfin(server, getJellyfinClient) {
        const client = await getJellyfinClient(server);
        const [parts, viewer] = await Promise.all([
            jellyfinParts(client, server),
            jellyfinViewer(client),
        ]);
        if (!viewer) return [];
        const lists = await Promise.all(
            parts
                .filter(one => one.kind !== 'show')
                .map(one =>
                    askJellyfin(client, '/Items', {
                        UserId: viewer,
                        ParentId: one.id,
                        Filters: 'IsResumable',
                        IncludeItemTypes: 'Movie',
                        Recursive: true,
                        SortBy: 'DatePlayed',
                        SortOrder: 'Descending',
                        Limit: MOST,
                    })
                )
        );
        return lists
            .flatMap(one => one?.Items || [])
            .filter(one => one?.Type === 'Movie')
            .map(one => ({
                ...jellyfinTile(server, one),
                at: Math.round((Number(one.UserData?.PlaybackPositionTicks) || 0) / TICKS),
                length: Math.round((Number(one.RunTimeTicks) || 0) / TICKS),
                stoppedAt: Date.parse(one.UserData?.LastPlayedDate) || 0,
            }));
    },
};

/**
 * @param {Object} deps
 * @param {any} deps.config
 * @param {(server: any) => Promise<any>} deps.getJellyfinClient
 * @returns {() => Promise<any[]>} The last one first. A server that does not answer is left out
 */
function createHalfway({ config, getJellyfinClient }) {
    return async function halfway() {
        const servers = (config.mediaServers || []).filter(
            one => one?.enabled && Object.hasOwn(readers, one.type)
        );
        const lists = await Promise.all(
            servers.map(one => inTime(readers[one.type](one, getJellyfinClient), []))
        );
        const all = new Map(lists.flat().map(one => [one.key, one]));
        return [...all.values()]
            .filter(
                one =>
                    one.length >= SHORTEST &&
                    one.at >= BEGUN &&
                    one.at >= one.length * BEGUN_PART &&
                    one.at <= one.length * DONE &&
                    (!one.stoppedAt || Date.now() - one.stoppedAt < FORGOTTEN)
            )
            .sort((a, b) => b.stoppedAt - a.stoppedAt)
            .slice(0, MOST);
    };
}

module.exports = { createHalfway };
