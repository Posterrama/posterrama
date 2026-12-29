/**
 * The collections and playlists of a Plex server, also the smart ones: Plex keeps those up to date.
 */
const { listAll } = require('./plex-listing');
const { once } = require('./title-groups');

// Only the ids are needed, so leave out what makes the answer large
const SHORT =
    'excludeElements=Media,Genre,Country,Director,Writer,Role,Collection,Guid,Image,Rating&excludeFields=summary,tagline';

/** The title in the library that something on a list belongs to: a film, a series or an album */
const titleOf = item =>
    ({
        episode: item.grandparentRatingKey,
        season: item.parentRatingKey,
        track: item.parentRatingKey,
    })[item.type] ?? item.ratingKey;

/**
 * @param {{query: (path: string) => Promise<any>}} plex
 * @param {Iterable<{key: string|number, type: string, title?: string}>} sections - The libraries
 * @param {string[]} kinds - Which kinds to list, see title-groups.js
 * @param {(request: () => Promise<any>) => Promise<any>} [attempt] - Runs one request
 * @returns {Promise<import('./title-groups').Listing>}
 */
async function listPlexGroups(plex, sections, kinds, attempt) {
    /** @type {import('./title-groups').Group[]} */
    const groups = [];
    /** @type {Error[]} */
    const errors = [];
    const add = async (kind, path, itemsPath, countOf) => {
        try {
            for (const one of await listAll(plex, path, attempt)) {
                if (!one.title || one.ratingKey == null) continue;
                groups.push({
                    kind,
                    name: String(one.title),
                    count: countOf(one),
                    titles: once(async () => {
                        const items = await listAll(plex, `${itemsPath(one)}?${SHORT}`, attempt);
                        const ids = items.map(titleOf).filter(id => id != null);
                        return [...new Set(ids.map(String))];
                    }),
                });
            }
        } catch (error) {
            errors.push(error);
        }
    };

    const number = value => (value != null && Number.isFinite(+value) ? +value : undefined);
    const playlists = (kind, type) =>
        add(
            kind,
            `/playlists?playlistType=${type}`,
            one => `/playlists/${one.ratingKey}/items`,
            // Plex counts episodes and songs, and here a series or album is one title
            () => undefined
        );
    await Promise.all([
        ...(kinds.includes('collection') ? [...sections] : [])
            .filter(({ type }) => ['movie', 'show'].includes(type))
            .map(section =>
                add(
                    'collection',
                    `/library/sections/${section.key}/collections`,
                    one => `/library/collections/${one.ratingKey}/children`,
                    // One of seasons or episodes has fewer titles than Plex counts
                    one => (one.subtype === section.type ? number(one.childCount) : undefined)
                )
            ),
        kinds.includes('playlist') && playlists('playlist', 'video'),
        kinds.includes('musicPlaylist') && playlists('musicPlaylist', 'audio'),
    ]);
    return { groups, errors };
}

module.exports = { listPlexGroups };
