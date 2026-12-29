/**
 * Reading a whole Plex library in pages: a slow server needs too long to list it in one answer.
 */
const { mapLimit } = require('./map-limit');

const PAGE_SIZE = 500;
const PAGES_AT_ONCE = 3;

/**
 * Every item of a list that Plex gives in pages.
 * @param {{query: (path: string) => Promise<any>}} plex
 * @param {string} path - Such as /playlists
 * @param {(request: () => Promise<any>, start: number) => Promise<any>} [attempt] - Runs the
 *   request of one page, for a caller that wants to try more than once
 * @returns {Promise<any[]>} Plex items, each title once
 */
async function listAll(plex, path, attempt = request => request()) {
    const list = `${path}${path.includes('?') ? '&' : '?'}`;
    const getPage = start =>
        attempt(async () => {
            const content = await plex.query(
                `${list}X-Plex-Container-Start=${start}&X-Plex-Container-Size=${PAGE_SIZE}`
            );
            // An error page or a cut-off answer must not pass for an empty library
            if (!content?.MediaContainer) throw new Error('Unreadable answer from Plex');
            return content.MediaContainer;
        }, start);

    const first = await getPage(0);
    const pages = [first.Metadata || []];
    const total = Number(first.totalSize) || 0;
    if (pages[0].length >= PAGE_SIZE && total > pages[0].length) {
        const starts = [];
        for (let start = pages[0].length; start < total; start += PAGE_SIZE) starts.push(start);
        const rest = await mapLimit(starts, PAGES_AT_ONCE, getPage);
        pages.push(...rest.map(page => page.Metadata || []));
    }

    // Titles that move while we read (a new film shifts the pages) can come by twice
    const seen = new Set();
    return pages.flat().filter(item => {
        if (item.ratingKey == null) return true;
        const key = String(item.ratingKey);
        return !seen.has(key) && seen.add(key);
    });
}

/** Every title of a library section, see listAll */
const listLibrary = (plex, sectionKey, attempt) =>
    listAll(plex, `/library/sections/${sectionKey}/all`, attempt);

module.exports = { listAll, listLibrary, PAGE_SIZE };
