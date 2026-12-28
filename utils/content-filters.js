/**
 * Filters that the media sources have in common.
 */

const tokens = value =>
    (Array.isArray(value) ? value : [value]).flatMap(one =>
        String(one ?? '')
            .split(',')
            .map(part => part.trim().toLowerCase())
            .filter(Boolean)
    );

/**
 * Turn a stored genre filter into a test for genre names: the whole name, in any case. "Music"
 * does not match "Musical". The filter is stored as one string with commas, so a genre that has
 * a comma in its own name matches when its parts stand next to each other.
 * @param {string|string[]|null|undefined} filter - 'Drama,Sci-Fi'
 * @returns {((name: string) => boolean)|null} null when nothing is chosen
 */
function genreMatcher(filter) {
    const wanted = tokens(filter);
    if (wanted.length === 0) return null;
    return name => {
        const parts = tokens(name);
        return (
            parts.length > 0 &&
            wanted.some((_, start) => parts.every((part, i) => wanted[start + i] === part))
        );
    };
}

/**
 * Turn a stored age rating filter into a test for ratings.
 * @param {string|string[]|null|undefined} filter - ['PG', 'PG-13'] or 'PG,PG-13'
 * @param {boolean} [includeUnrated=true] - Whether titles without a rating pass
 * @returns {((rating: string|null|undefined) => boolean)|null} null when nothing is chosen
 */
function ratingMatcher(filter, includeUnrated = true) {
    const allowed = new Set(tokens(filter));
    if (allowed.size === 0) return null;
    return rating => {
        const own = String(rating ?? '')
            .trim()
            .toLowerCase();
        return own ? allowed.has(own) : includeUnrated !== false;
    };
}

module.exports = { genreMatcher, ratingMatcher };
