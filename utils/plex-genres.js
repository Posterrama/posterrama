/**
 * Plex shortens the genre list of an item in library listings (often to two), so a listing
 * alone cannot tell which items belong to a genre. The server does know when asked per genre.
 */
const logger = require('./logger');

const ALBUM = 9;

/**
 * @param {{query: (path: string) => Promise<any>}} plex
 * @param {string|number} sectionKey - Library section
 * @param {number} [type] - Plex item type; default is the main type of the library
 * @returns {Promise<Array<{key: string, title: string}>>}
 */
async function listGenres(plex, sectionKey, type) {
    const response = await plex.query(
        `/library/sections/${sectionKey}/genre${type ? `?type=${type}` : ''}`
    );
    return (response?.MediaContainer?.Directory || []).filter(g => g?.key && g?.title);
}

const genrePath = (sectionKey, genre, type, size) =>
    `/library/sections/${sectionKey}/all?${type ? `type=${type}&` : ''}genre=${encodeURIComponent(
        genre.key
    )}&X-Plex-Container-Start=0&X-Plex-Container-Size=${size}`;

/**
 * Number of items per genre in a library.
 * @returns {Promise<Map<string, number>>}
 */
async function countGenres(plex, sectionKey) {
    const queue = await listGenres(plex, sectionKey);
    const counts = new Map();
    const worker = async () => {
        for (let genre = queue.shift(); genre; genre = queue.shift()) {
            const response = await plex.query(genrePath(sectionKey, genre, undefined, 0));
            const count = Number(response?.MediaContainer?.totalSize) || 0;
            if (count > 0) counts.set(genre.title, count);
        }
    };
    await Promise.all(Array.from({ length: 5 }, worker));
    return counts;
}

/**
 * Add the genres that match a filter to the listed items that lack them.
 * @param {{query: (path: string) => Promise<any>}} plex
 * @param {string|number} sectionKey
 * @param {object[]} items - Items from a library listing
 * @param {(title: string) => boolean} matches - Whether the filter asks for this genre
 * @param {number} [type]
 * @param {(error: Error) => void} [onError] - Called when the server does not answer
 * @returns {Promise<object[]>} The items; unchanged when the server does not answer
 */
async function completeGenres(plex, sectionKey, items, matches, type, onError) {
    try {
        const added = new Map();
        for (const genre of await listGenres(plex, sectionKey, type)) {
            if (!matches(genre.title)) continue;
            const response = await plex.query(genrePath(sectionKey, genre, type, 1000000));
            for (const { ratingKey } of response?.MediaContainer?.Metadata || []) {
                const key = String(ratingKey);
                added.set(key, [...(added.get(key) || []), { tag: genre.title }]);
            }
        }
        return items.map(item => {
            const extra = added.get(String(item.ratingKey));
            return extra ? { ...item, Genre: [...(item.Genre || []), ...extra] } : item;
        });
    } catch (error) {
        logger.warn(`Could not look up genres of Plex library ${sectionKey}: ${error.message}`);
        onError?.(error);
        return items;
    }
}

module.exports = { countGenres, completeGenres, ALBUM };
