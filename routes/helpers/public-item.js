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

// The film cards group films by actor; the other pages show the first few
const CAST_SHOWN = 20;

/**
 * @param {any} item - Item of the playlist
 * @returns {any} A copy with what the pages use
 */
function publicItem(item) {
    if (!item || typeof item !== 'object') return item;
    const result = {};
    for (const [field, value] of Object.entries(item)) {
        if (!LEFT_OUT.has(field)) result[field] = value;
    }
    if (Array.isArray(item.cast)) {
        result.cast = item.cast.slice(0, CAST_SHOWN).map(person =>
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

module.exports = { publicItem };
