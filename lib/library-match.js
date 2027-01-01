/**
 * Finds a film or series that plays somewhere else in the library of the user, because the poster
 * there is far better than what a player shows.
 */

const logger = require('../utils/logger');
const { plain } = require('./coming-soon');

const KEEP = 200;
const FOUND_FOR_MS = 6 * 60 * 60 * 1000;
// Something can be added to the library while it plays
const MISSED_FOR_MS = 15 * 60 * 1000;
const FAILED_FOR_MS = 60 * 1000;
// What plays is shown without waiting longer for a better poster
const WAIT_MS = 6000;

const image = (server, path) =>
    path
        ? `/image?server=${encodeURIComponent(server.name)}&path=${encodeURIComponent(path)}`
        : null;
const kindOf = type =>
    ({ movie: 'movie', show: 'show', series: 'show', tv: 'show' })[String(type).toLowerCase()];
const names = list =>
    (Array.isArray(list) ? list : []).map(one => one?.name || one).filter(Boolean);

const fromPlaylist = item => ({
    kind: kindOf(item.type),
    title: item.title,
    year: Number(item.year) || null,
    posterUrl: item.posterUrl,
    backdropUrl: item.backgroundUrl || null,
    genres: names(item.genres),
    contentRating: item.contentRating || null,
    tagline: item.tagline || null,
    summary: item.overview || null,
    rating: Number(item.rating) || null,
});
const fromPlex = (server, item) => ({
    kind: kindOf(item.type),
    title: item.title,
    year: Number(item.year) || null,
    posterUrl: image(server, item.thumb),
    backdropUrl: image(server, item.art),
    genres: (item.Genre || []).map(one => one.tag),
    contentRating: item.contentRating || null,
    tagline: item.tagline || null,
    summary: item.summary || null,
    rating: Number(item.rating) || null,
});
const fromJellyfin = (server, item) => ({
    kind: kindOf(item.Type),
    title: item.Name,
    year: Number(item.ProductionYear) || null,
    posterUrl: item.ImageTags?.Primary ? image(server, `/Items/${item.Id}/Images/Primary`) : null,
    backdropUrl: item.BackdropImageTags?.length
        ? image(server, `/Items/${item.Id}/Images/Backdrop`)
        : null,
    genres: item.Genres || [],
    contentRating: item.OfficialRating || null,
    tagline: item.Taglines?.[0] || null,
    summary: item.Overview || null,
    rating: Number(item.CommunityRating) || null,
});

/**
 * The one that is meant, or null when that is not certain: two films can have the same name.
 * @param {any[]} found
 * @param {{title: string, year?: number|null, kind: string}} wanted
 * @param {{isExact?: boolean}} [options] - Exact: `found` is not everything that there is
 */
function choose(found, { title, year, kind }, { isExact = false } = {}) {
    const same = found.filter(
        one => one.kind === kind && one.posterUrl && plain(one.title) === plain(title)
    );
    const exact = !!year && same.find(one => one.year === year);
    if (exact || isExact) return exact || null;
    if (new Set(same.map(one => one.year)).size !== 1) return null;
    // One source goes by the first showing at a festival, another by the cinemas a year later
    return !year || (same[0].year && Math.abs(same[0].year - year) <= 1) ? same[0] : null;
}

/**
 * @param {Object} deps
 * @param {any} deps.config
 * @param {() => any[]|null} deps.getTitles - The playlist: only a part of a large library
 * @param {Function} deps.getPlexClient
 * @param {Function} deps.getJellyfinClient
 * @returns {(wanted: {title: string, year?: number|null, kind: 'movie'|'show'}) => Promise<any|null>}
 */
function createLibraryMatch({ config, getTitles, getPlexClient, getJellyfinClient }) {
    /** @type {Map<string, {until: number, answer: Promise<any>}>} */
    const kept = new Map();

    async function askServer(server, title) {
        if (server.type === 'plex') {
            const plex = await getPlexClient(server);
            const answer = await plex.query(`/search?query=${encodeURIComponent(title)}`);
            return (answer?.MediaContainer?.Metadata || []).map(one => fromPlex(server, one));
        }
        const jellyfin = await getJellyfinClient(server);
        return (await jellyfin.searchItems(title)).map(one => fromJellyfin(server, one));
    }

    async function search(wanted) {
        const known = (getTitles() || [])
            .filter(one => !one?.comingSoon && kindOf(one?.type))
            .map(fromPlaylist);
        // Without a year the whole library decides whether there is only one with this name
        const now = choose(known, wanted, { isExact: true });
        if (now) return { found: now };
        const servers = (config.mediaServers || []).filter(
            one => one?.enabled && ['plex', 'jellyfin'].includes(one.type)
        );
        let failed = false;
        const lists = await Promise.all(
            servers.map(server =>
                askServer(server, wanted.title).catch(error => {
                    failed = true;
                    logger.debug('[Now playing] Could not look for a poster', {
                        server: server.name,
                        error: error?.message,
                    });
                    return [];
                })
            )
        );
        return { found: choose([...lists.flat(), ...known], wanted), failed };
    }

    return async function findInLibrary(wanted) {
        if (!plain(wanted.title)) return null;
        const key = `${wanted.kind}:${plain(wanted.title)}:${wanted.year || ''}`;
        let one = kept.get(key);
        if (!one || one.until < Date.now()) {
            const asked = search(wanted);
            const entry = {
                until: Date.now() + FAILED_FOR_MS,
                answer: asked.then(answer => answer.found),
            };
            one = entry;
            asked.then(
                ({ found, failed }) => {
                    entry.until =
                        Date.now() +
                        (found ? FOUND_FOR_MS : failed ? FAILED_FOR_MS : MISSED_FOR_MS);
                },
                () => {}
            );
            kept.delete(key);
            kept.set(key, entry);
            if (kept.size > KEEP) kept.delete(kept.keys().next().value ?? '');
        }
        let timer;
        const late = new Promise(resolve => {
            timer = setTimeout(() => resolve(null), WAIT_MS);
        });
        return Promise.race([one.answer, late])
            .catch(() => null)
            .finally(() => clearTimeout(timer));
    };
}

/**
 * Give what is playing the best poster there is. Without any picture there is nothing to show.
 * @param {any} given - From Kodi or Home Assistant
 * @param {Function} findInLibrary
 * @param {(url: string) => Promise<boolean>} [isThere] - Whether a player really has its picture
 * @returns {Promise<any|null>}
 */
async function withPoster(given, findInLibrary, isThere = async () => true) {
    const { otherPicture, ...session } = given;
    const { isElsewhere } = session;
    if (session.posterUrl && (await isThere(session.posterUrl))) return session;
    session.posterUrl = null;
    const withPicture = async () =>
        otherPicture && (await isThere(otherPicture))
            ? { ...session, posterUrl: otherPicture, isStill: true }
            : null;
    if (isElsewhere || session.type === 'track' || session.type === 'clip') return withPicture();
    const { type, grandparentTitle: series, title, year } = session;
    const kinds = type === 'episode' ? ['show'] : ['movie', 'show'];
    for (const kind of kinds) {
        const found = await findInLibrary({ title: series || title, year, kind });
        if (!found) continue;
        const known = Object.fromEntries(
            ['year', 'backdropUrl', 'contentRating', 'tagline', 'summary', 'rating']
                .filter(key => found[key] && !session[key])
                .map(key => [key, found[key]])
        );
        return {
            ...session,
            ...known,
            genres: session.genres?.length ? session.genres : found.genres,
            posterUrl: found.posterUrl,
        };
    }
    return withPicture();
}

module.exports = { createLibraryMatch, withPoster };
