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

// What only the admin and the film cards use. A screen that shows posters does without.
const LEFT_OUT_ON_SCREENS = new Set([
    'absoluteIndex',
    'audienceRatingImage',
    'collections',
    'countries',
    'directorsDetailed',
    'extras',
    'grandparentThumb',
    'grandparentTitle',
    'guids',
    'index',
    'lastViewedAt',
    'leafCount',
    'library',
    'parentIndex',
    'parentTitle',
    'ratingCount',
    'ratingImage',
    'slug',
    'theme',
    'themeUrl',
    'titleSort',
    'updatedAt',
    'usage',
    'userRating',
    'viewCount',
    'viewOffset',
    'viewedLeafCount',
]);
const CAST_ON_SCREENS = 5;
const FACES_ON_SCREENS = 6; // Of some there may be no picture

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

/**
 * A screen shows one title after another, and a TV has little memory and a slow processor. So it
 * gets a part of the library, with of each title only what it shows.
 * @param {any[]} items
 * @param {{faces?: boolean}} [wishes] - faces: also the portraits and the roles of the cast
 * @returns {any[]}
 */
function screenItems(items, { faces = false } = {}) {
    const known = new Set();
    return items.map(item => {
        if (!item || typeof item !== 'object') return item;
        const result = {};
        for (const [field, value] of Object.entries(item)) {
            if (value === null || LEFT_OUT.has(field) || LEFT_OUT_ON_SCREENS.has(field)) continue;
            result[field] = value;
        }
        // Of these a screen reads the first
        for (const field of ['audioTracks', 'videoStreams'])
            if (Array.isArray(result[field])) result[field] = result[field].slice(0, 1);
        if (Array.isArray(result.cast) && faces)
            result.cast = publicItem({ cast: result.cast.slice(0, FACES_ON_SCREENS) }, known).cast;
        else if (Array.isArray(result.cast))
            result.cast = result.cast
                .slice(0, CAST_ON_SCREENS)
                .map(person => (nameOf(person) ? { name: nameOf(person) } : person));
        return result;
    });
}

// What a film card shows of a film, and what a screen tells about the title it shows
const ON_CARDS = [
    'id',
    'key',
    'title',
    'year',
    'type',
    'source',
    'rating',
    'contentRating',
    'runtime',
    'genres',
    'posterUrl',
    'backgroundUrl',
    'backdropUrl',
    'backgroundArt',
    'clearLogoUrl',
    'directors',
];
const CARDS = ['director', 'genre', 'actor', 'collection'];
const face = person =>
    typeof person === 'string'
        ? person
        : { name: person.name, ...(person.thumbUrl && { thumbUrl: person.thumbUrl }) };

/**
 * For film cards a screen gets a whole library at once. With everything that is known of each film
 * that is megabytes, which takes a TV seconds to read.
 * @param {any[]} items
 * @param {string} [by] - What there is a card for: only then who or what that is
 * @param {{alone?: boolean}} [wishes] - alone: also actors of one film
 * @returns {any[]}
 */
function cardItems(items, by, { alone = false } = {}) {
    const wants = what => !CARDS.includes(by || '') || by === what;
    const several = wants('actor') && !alone ? namesInSeveral(items) : null;
    return items.map(item => {
        if (!item || typeof item !== 'object') return item;
        const result = {};
        for (const field of ON_CARDS)
            if (item[field] !== null && item[field] !== undefined) result[field] = item[field];
        if (wants('director') && Array.isArray(item.directorsDetailed))
            result.directorsDetailed = item.directorsDetailed.filter(nameOf).map(face);
        if (wants('collection') && item.collections?.length) result.collections = item.collections;
        if (wants('actor') && Array.isArray(item.cast))
            result.cast = item.cast
                .filter(person => nameOf(person) && (!several || several.has(nameOf(person))))
                .map(face);
        return result;
    });
}

// For walls that show something of each title, or bring films together by the people in them
const ON_WALLS = [...ON_CARDS, 'runtimeMs', 'tagline'];
const PEOPLE_ON_WALLS = { directors: 2, cast: 6 };

/** @param {any[]} items @returns {any[]} */
function wallItems(items) {
    return items.map(item => {
        if (!item || typeof item !== 'object') return item;
        const result = {};
        for (const field of ON_WALLS)
            if (item[field] !== null && item[field] !== undefined) result[field] = item[field];
        for (const [field, most] of Object.entries(PEOPLE_ON_WALLS))
            if (Array.isArray(item[field]))
                result[field] = item[field].map(nameOf).filter(Boolean).slice(0, most);
        return result;
    });
}

/**
 * A number of titles, each with the same chance
 * @template T
 * @param {T[]} items @param {number} count @param {() => number} [random]
 * @param {(item: T) => boolean} [always] - Those that have to be among them
 * @returns {T[]}
 */
function pickSome(items, count, random = Math.random, always = () => false) {
    if (items.length <= count) return items;
    const first = items.filter(always).slice(0, count);
    const all = first.length ? [...first, ...items.filter(item => !always(item))] : items.slice();
    for (let i = first.length; i < count; i++) {
        const j = i + Math.floor(random() * (all.length - i));
        [all[i], all[j]] = [all[j], all[i]];
    }
    return all.slice(0, count);
}

module.exports = { publicItems, screenItems, cardItems, wallItems, pickSome };
