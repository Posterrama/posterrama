/**
 * What GET /get-media tells about a title.
 *
 * The playlist holds everything the media servers know, for the posterpacks, MQTT and the admin.
 * The pages use only part of that, and leaving the rest out makes the answer many times smaller.
 * `?full=1` gives the whole item.
 */

// Not used by any page. Something new that a page reads has to be taken off this list.
const LEFT_OUT = new Set([
    '_raw',
    'allArtUrls',
    'backgroundSquareUrl',
    'bannerUrl',
    'chapterSource',
    'chapters',
    'clearArtUrl',
    'commonSenseMedia',
    'compositeUrl',
    'containerFormat',
    'discArtUrl',
    'fanart',
    'genre_ids',
    'grandparentArt',
    'grandparentHero',
    'grandparentKey',
    'grandparentRatingKey',
    'heroUrl',
    'landscapeUrl',
    'lockedFields',
    'markers',
    'mediaStreams',
    'optimizedForStreaming',
    'parentHero',
    'parentKey',
    'parentRatingKey',
    'parentThumb',
    'parentalGuidance',
    'primaryExtraKey',
    'producers',
    'producersDetailed',
    'ratingsDetailed',
    'related',
    'reviews',
    'skipChildren',
    'skipCount',
    'skipParent',
    'subtitles',
    'totalBitrate',
    'totalFileSize',
    'ultraBlurColors',
    'writers',
    'writersDetailed',
]);

// The pages show the first few of the cast. The film cards also bring films together by actor, so
// whoever plays in more than one of the titles is always told as well.
const CAST_SHOWN = 20;

const nameOf = person => (person && typeof person === 'object' ? person.name : person);

/** @param {any[]} items @returns {Set<string>} Names that are in the cast of at least two titles */
function namesInSeveral(items) {
    const once = new Set();
    const several = new Set();
    for (const item of items) {
        if (!Array.isArray(item?.cast)) continue;
        for (const name of new Set(item.cast.map(nameOf))) {
            if (once.has(name)) several.add(name);
            else once.add(name);
        }
    }
    return several;
}

/**
 * @param {any} item - Item of the playlist
 * @param {Set<string>} known - Names to keep, however small the part
 * @returns {any} A copy with what the pages use
 */
function publicItem(item, known) {
    if (!item || typeof item !== 'object') return item;
    const result = {};
    for (const [field, value] of Object.entries(item)) {
        if (!LEFT_OUT.has(field)) result[field] = value;
    }
    if (Array.isArray(item.cast)) {
        result.cast = item.cast
            .filter((person, index) => index < CAST_SHOWN || known.has(nameOf(person)))
            .map(person =>
                person && typeof person === 'object'
                    ? {
                          name: person.name,
                          ...(person.role && { role: person.role }),
                          ...(person.thumbUrl && { thumbUrl: person.thumbUrl }),
                      }
                    : person
            );
    }
    return result;
}

/** @param {any[]} items @returns {any[]} */
function publicItems(items) {
    const known = namesInSeveral(items);
    return items.map(item => publicItem(item, known));
}

module.exports = { publicItems };
