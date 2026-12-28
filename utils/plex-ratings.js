/**
 * Scores of a Plex item. Details name every score in `Rating`; library listings only have the one
 * or two scores the library shows, as `rating`/`ratingImage` and `audienceRating`/`audienceRatingImage`.
 */

/**
 * @param {any} item - Plex item, from a listing or from its details
 * @returns {Array<{image: string, value: number|string, type: string}>|undefined}
 */
function ratingsOf(item) {
    if (Array.isArray(item?.Rating) && item.Rating.length > 0) return item.Rating;
    const ratings = [];
    if (item?.ratingImage && item.rating != null) {
        ratings.push({ image: item.ratingImage, value: item.rating, type: 'critic' });
    }
    if (item?.audienceRatingImage && item.audienceRating != null) {
        ratings.push({
            image: item.audienceRatingImage,
            value: item.audienceRating,
            type: 'audience',
        });
    }
    return ratings.length > 0 ? ratings : undefined;
}

/**
 * Rotten Tomatoes percentage, as far as this answer of Plex tells.
 * @param {any} item
 * @returns {number|null}
 */
function rottenTomatoesPercentage(item) {
    const found = ratingsOf(item)?.find(r => String(r?.image || '').includes('rottentomatoes'));
    const value = found ? Number.parseFloat(String(found.value)) : NaN;
    return Number.isFinite(value) ? value * 10 : null;
}

module.exports = { ratingsOf, rottenTomatoesPercentage };
