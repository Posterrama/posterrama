/**
 * What the settings of "Coming soon" mean, and which titles are already in the library.
 */

/** The programs that know what is on its way, and what they are called */
const ARRS = { radarr: 'Radarr', sonarr: 'Sonarr', lidarr: 'Lidarr' };
const DAYS_AHEAD = { default: 60, min: 1, max: 365 };
const MAX_ITEMS = { default: 20, min: 1, max: 100 };

function inRange(value, range) {
    const number = Number(value ?? range.default);
    if (!Number.isFinite(number)) return range.default;
    return Math.min(range.max, Math.max(range.min, Math.round(number)));
}

/** @param {any} config @returns {{daysAhead: number, maxItems: number}} */
function comingSoonLimits(config) {
    return {
        daysAhead: inRange(config?.comingSoon?.daysAhead, DAYS_AHEAD),
        maxItems: inRange(config?.comingSoon?.maxItems, MAX_ITEMS),
    };
}

/**
 * The Radarr, Sonarr and Lidarr servers in use. `name` is how the image proxy finds one again, `label` is
 * what people call it.
 * @param {any} config
 * @returns {Array<{type: string, name: string, label: string, url: string, apiKey: string, insecureHttps: boolean}>}
 */
function comingSoonSources(config) {
    const settings = config?.comingSoon;
    if (settings?.enabled !== true || !Array.isArray(settings.sources)) return [];
    return settings.sources
        .map((source, index) => ({ source, index }))
        .filter(
            ({ source }) =>
                Object.hasOwn(ARRS, source?.type) && source.enabled && source.url && source.apiKey
        )
        .map(({ source, index }) => ({
            type: source.type,
            name: `coming-soon-${source.type}-${index}`,
            label: source.name || ARRS[source.type],
            url: source.url,
            apiKey: source.apiKey,
            insecureHttps: source.insecureHttps === true,
        }));
}

/**
 * The Radarr that is connected, also while its films are not shown.
 * @param {any} config
 * @returns {{type: string, url: string, apiKey: string, insecureHttps: boolean}|null}
 */
function radarrServer(config) {
    const { sources } = config?.comingSoon || {};
    const one = (Array.isArray(sources) ? sources : []).find(
        source => source?.type === 'radarr' && source.url && source.apiKey
    );
    if (!one) return null;
    const { type, url, apiKey, insecureHttps } = one;
    return { type, url: String(url), apiKey, insecureHttps: insecureHttps === true };
}

/** "The Lantern (2026)" and "the lantern" are the same title */
const plain = title =>
    String(title || '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/\s*\(\d{4}\)\s*$/, '')
        .replace(/&/g, 'and')
        .replace(/[^\p{L}\p{N}]+/gu, '');

const kindOf = type => {
    const kind = String(type).toLowerCase();
    // An album can have the name of a film
    if (kind === 'music') return 'a';
    return ['show', 'series', 'tv'].includes(kind) ? 's' : 'm';
};

/**
 * Everything one title is known by: the numbers of TMDB, IMDb and TheTVDB, and its name with the
 * year. Takes a title of the playlist as well as one from the listing of Plex or Jellyfin.
 * @param {any} item
 * @param {string} [type] - 'movie' or 'show'; default is the type of the item
 * @returns {string[]}
 */
function titleKeys(item, type = item?.type) {
    const kind = kindOf(type);
    const keys = [];
    const add = (source, id) => {
        if (id && /^(imdb|tmdb|tvdb)$/i.test(source)) {
            keys.push(`${kind}:${source.toLowerCase()}:${String(id).toLowerCase()}`);
        }
    };
    const guids = item?.guids || item?.Guid || [];
    for (const guid of Array.isArray(guids) ? guids : []) {
        if (guid?.source) add(guid.source, guid.id);
        else add(...String(guid?.id || guid).split('://'));
    }
    for (const [source, id] of Object.entries(item?.ProviderIds || {})) add(source, id);
    const name = plain(item?.title || item?.Name);
    const year = Number(item?.year || item?.ProductionYear);
    if (name && year) keys.push(`${kind}:${name}:${year}`);
    return keys;
}

/**
 * @param {Set<string>|null} keys - Where to add them; null when nobody asks
 * @param {any[]} items
 * @param {string} [type]
 */
function rememberTitles(keys, items, type) {
    if (!keys) return;
    for (const item of items) for (const key of titleKeys(item, type)) keys.add(key);
}

/**
 * Whether a title that is on its way is in the library already. The year may differ by one: a film
 * can be shown at a festival long before it comes to the cinema.
 * @param {any} item
 * @param {Set<string>} known - Keys of the library
 */
function isInLibrary(item, known) {
    const year = Number(item.year);
    return [
        ...titleKeys(item),
        ...(year ? [-1, 1].flatMap(by => titleKeys({ ...item, guids: [], year: year + by })) : []),
    ].some(key => known.has(key));
}

/**
 * The titles to show: not in the library (but a new season is), not past their date, once each, and at most so many.
 * Films and new seasons go before the next episode of a series that is already running.
 * @param {any[]} items
 * @param {{known: Set<string>, maxItems: number, now?: Date}} options
 * @returns {any[]}
 */
function chooseComing(items, { known, maxItems, now = new Date() }) {
    const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
        .map(part => String(part).padStart(2, '0'))
        .join('-');
    const isPast = ({ releaseDate }) =>
        releaseDate.length === 10 ? releaseDate < today : new Date(releaseDate) < now;
    // Worth telling about, also when the earlier seasons are in the library
    const isNewSeason = item => item.releaseSeason > 1 && item.releaseEpisode === 1;
    const isRunning = item => item.releaseKind === 'episode' && item.releaseEpisode !== 1;
    const seen = new Set();
    return items
        .filter(item => {
            if (seen.has(item.key) || isPast(item)) return false;
            if (isInLibrary(item, known) && !isNewSeason(item)) return false;
            seen.add(item.key);
            return true;
        })
        .sort(
            (a, b) =>
                Number(isRunning(a)) - Number(isRunning(b)) ||
                a.releaseDate.localeCompare(b.releaseDate)
        )
        .slice(0, maxItems);
}

module.exports = {
    ARRS,
    DAYS_AHEAD,
    MAX_ITEMS,
    comingSoonLimits,
    comingSoonSources,
    radarrServer,
    titleKeys,
    rememberTitles,
    isInLibrary,
    chooseComing,
    plain,
};
