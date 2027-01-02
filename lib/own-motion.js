/**
 * A moving poster that somebody put in their own folder belongs to the film it is of. When that film
 * is in the library too, it gets the moving poster, and the title does not come by twice.
 */

const plain = text =>
    String(text || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/&/g, ' and ')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();

const isOwnMotion = item => !!(item?.isMotionPoster && item.motionPosterUrl);
const canHaveOne = item =>
    !!item?.title &&
    !item.isMotionPoster &&
    !item.comingSoon &&
    !['game', 'music', 'album', 'artist', 'motion'].includes(String(item.type || '').toLowerCase());

/**
 * @param {any[]} media - Everything of all sources. What is in it stays as it is
 * @returns {any[]} The same titles, with the moving posters at the films they are of
 */
function linkOwnMotion(media) {
    const moving = media.filter(isOwnMotion);
    if (!moving.length) return media;
    /** @type {Map<string, any[]>} */
    const films = new Map();
    for (const item of media) {
        if (!canHaveOne(item)) continue;
        const title = plain(item.title);
        if (title) films.set(title, [...(films.get(title) || []), item]);
    }
    const given = new Map();
    const linked = new Set();
    for (const item of moving) {
        const same = films.get(plain(item.title)) || [];
        const years = new Set(same.map(one => Number(one.year) || 0));
        // Without a year it is only sure when there is one film with this name
        const fits = item.year
            ? same.filter(one => Number(one.year) === Number(item.year))
            : years.size === 1
              ? same
              : [];
        if (!fits.length) continue;
        linked.add(item);
        for (const film of fits) if (!given.has(film)) given.set(film, item.motionPosterUrl);
    }
    if (!linked.size) return media;
    return media
        .filter(item => !linked.has(item))
        .map(item => (given.has(item) ? { ...item, motionPosterUrl: given.get(item) } : item));
}

/** What a screen that only shows still posters gets: films stay, without their moving poster */
function withoutMotion(media) {
    return media
        .filter(
            item =>
                item && !item.isMotionPoster && String(item.type || '').toLowerCase() !== 'motion'
        )
        .map(item => {
            if (!item.motionPosterUrl) return item;
            const { motionPosterUrl: _, ...still } = item;
            return still;
        });
}

module.exports = { linkOwnMotion, withoutMotion };
