/**
 * Counts how many titles pass a set of filters. Uses the media sources themselves, so the preview
 * in the admin panel shows what the displays will get.
 */
const PlexSource = require('../sources/plex');
const JellyfinSource = require('../sources/jellyfin');
const { namesIn } = require('./title-groups');

const list = value =>
    String(value || '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);

/** The server as it would be configured with these filters from the admin form */
function withFilters(server, filters = {}) {
    return {
        ...server,
        // Lists, as a name can have a comma
        collectionNames: namesIn(filters.collections),
        playlistNames: namesIn(filters.playlists),
        yearFilter: String(filters.years || '').trim(),
        genreFilter: list(filters.genres).join(','),
        ratingFilter: list(filters.ratings),
        qualityFilter: list(filters.qualities).join(','),
        recentlyAddedOnly: Boolean(filters.recentOnly),
        recentlyAddedDays: Number(filters.recentDays) || 0,
        includeUnrated: (filters.includeUnrated ?? server.includeUnrated) !== false,
    };
}

/** The sources go on with what they could read; a count of only a part would be wrong */
function complete(source, count) {
    const [failure] = source.fetchErrors;
    if (failure) throw new Error(failure.message);
    return count;
}

const names = value => (Array.isArray(value) ? value : []);

/**
 * @param {object} server - Plex server from the configuration
 * @param {{movies?: string[], shows?: string[]}} libraries - Selected library names
 * @param {object} filters - collections, playlists, years, genres, ratings, qualities, recentOnly,
 *   recentDays, includeUnrated
 * @param {{getClient: Function, getLibraries: Function, rtMinScore?: number}} deps
 * @returns {Promise<number>} Rejects when a library could not be read
 */
async function countPlexTitles(
    server,
    libraries,
    filters,
    { getClient, getLibraries, rtMinScore = 0 }
) {
    const source = new PlexSource(
        withFilters(server, filters),
        getClient,
        item => item,
        getLibraries,
        items => items,
        rtMinScore,
        false
    );
    const movies = await source.fetchFilteredItems(names(libraries?.movies), 'movie');
    const shows = await source.fetchFilteredItems(names(libraries?.shows), 'show');
    return complete(source, movies.length + shows.length);
}

/** Same as countPlexTitles, for Jellyfin and Emby */
async function countJellyfinTitles(
    server,
    libraries,
    filters,
    { getClient, getLibraries, rtMinScore = 0 }
) {
    const source = new JellyfinSource(
        withFilters(server, filters),
        getClient,
        async item => item,
        getLibraries,
        items => items,
        rtMinScore,
        false
    );
    const movies = await source.fetchMedia(names(libraries?.movies), 'movie', Infinity);
    const shows = await source.fetchMedia(names(libraries?.shows), 'show', Infinity);
    return complete(source, movies.length + shows.length);
}

module.exports = { countPlexTitles, countJellyfinTitles };
