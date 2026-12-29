/**
 * Media Aggregator Module
 *
 * Aggregates media content from multiple sources (Plex, Jellyfin, TMDB, Local, Streaming).
 * Handles error resilience per source, metadata normalization, and lastFetch tracking.
 *
 * @module lib/media-aggregator
 */

const path = require('path');
const AdmZip = require('adm-zip');

// Source classes
const PlexSource = require('../sources/plex.js');
const JellyfinSource = require('../sources/jellyfin.js');
const TMDBSource = require('../sources/tmdb.js');
const RommSource = require('../sources/romm.js');
const ArrSource = require('../sources/arr.js');
const {
    comingSoonLimits,
    comingSoonSources,
    rememberTitles,
    chooseComing,
} = require('./coming-soon');

// Metrics tracking
const metricsManager = require('../utils/metrics');
const { findTmdbKey } = require('../utils/tmdb-request');

// Helper imports
const { getPlexClient, getPlexLibraries } = require('./plex-helpers.js');
const {
    getJellyfinClient,
    getJellyfinLibraries,
    processJellyfinItem,
} = require('./jellyfin-helpers.js');

/**
 * Fixed limits for media fetching per source type to balance load and latency.
 * @constant {Object}
 */
const FIXED_LIMITS = {
    TMDB_MOVIES: 150,
    TMDB_TV: 50,
    STREAMING_MOVIES_PER_PROVIDER: 30,
    STREAMING_TV_PER_PROVIDER: 10,
    ROMM_GAMES: 2000, // RomM game limit - fetch more to accommodate large collections
};

/** Titles per media server: the default and the range of `libraryLimits` */
const LIBRARY_LIMITS = {
    movies: { default: 300, min: 10, max: 2000 },
    shows: { default: 100, min: 10, max: 1000 },
};

/**
 * How many films and series each Plex or Jellyfin server may add to the playlist.
 * @param {{libraryLimits?: {movies?: number, shows?: number}}} config
 * @returns {{movies: number, shows: number}}
 */
function libraryLimits(config) {
    const limit = kind => {
        const range = LIBRARY_LIMITS[kind];
        const own = Number(config?.libraryLimits?.[kind] ?? range.default);
        return Number.isFinite(own)
            ? Math.min(range.max, Math.max(range.min, Math.round(own)))
            : range.default;
    };
    return { movies: limit('movies'), shows: limit('shows') };
}

/**
 * A library that suddenly has no titles at all is usually being scanned, or its disk is not
 * mounted. The screens keep the titles it had while the server says it is scanning, and otherwise
 * until it has been empty for this long. After that the library really is empty.
 */
const EMPTY_LIBRARY_GRACE_MS = 10 * 60 * 1000;

// Titles of TMDB and the streaming services: known to the world, but not in the library
const ONLINE_SOURCES = /^tmdb_/;

/**
 * Answers of the sources that succeeded in the last aggregation, for a run that only has to
 * read the failed ones again.
 * @type {Map<string, {fingerprint: string, answer: any}>}
 */
let previousAnswers = new Map();

/** When a library that had titles was first seen empty, by `type:server:kind:library` */
let emptySince = new Map();

/**
 * Items of every source as returned by the last aggregation, so that a source that fails
 * keeps showing what it had. Rebuilt on every run: sources that are no longer enabled drop out.
 * @type {Map<string, {fingerprint: string, items: Array}>}
 */
let previousItems = new Map();

/**
 * What is in the libraries of every media server, by `type:name`. Only kept while "Coming soon" is
 * on, so that a server that is away does not make its titles look new.
 * @type {Map<string, Set<string>>}
 */
let previousListed = new Map();

/**
 * Forget the items kept for failing sources (used by tests).
 */
function resetPreviousItems() {
    previousItems = new Map();
    emptySince = new Map();
    previousAnswers = new Map();
    previousListed = new Map();
}

/**
 * The settings of a source, to compare with the previous ones (kept in memory only). Items fetched
 * with other settings (libraries, filters, server address) must not come back when a source fails.
 * @param {Object} sourceConfig
 * @returns {string}
 */
function fingerprintConfig(sourceConfig) {
    return JSON.stringify(sourceConfig, (key, value) => (key.startsWith('_') ? undefined : value));
}

/**
 * Aggregates media from all enabled sources (Plex, Jellyfin, TMDB, Local, Streaming), and what is
 * on its way from Radarr and Sonarr.
 * Each source failure is isolated; other sources continue processing.
 *
 * @param {Object} params - Aggregation parameters
 * @param {Object} params.config - Full application config (mediaServers, tmdbSource, localDirectory, streamingSources)
 * @param {Function} params.processPlexItem - Function to process individual Plex items
 * @param {Function} params.shuffleArray - Function to shuffle arrays
 * @param {Object} params.localDirectorySource - Local directory source instance (optional)
 * @param {Object} params.logger - Logger instance
 * @param {boolean} params.isDebug - Debug mode flag
 * @param {boolean} [params.onlyFailed] - Read only the sources that failed the last time; the
 *   others give the same titles again
 * @returns {Promise<{media: Array, errors: Array, missingLibraries: Array<{server: string, type: string, name: string}>, counts: Array<{server: string, type: string, movies: {available: number, used: number}, shows: {available: number, used: number}}>}>}
 *   Normalized media items, any errors encountered, chosen libraries that no longer exist, and per
 *   server how many titles pass the filters and how many of those are used
 */
async function getPlaylistMedia({
    config,
    processPlexItem,
    shuffleArray,
    localDirectorySource,
    logger,
    isDebug,
    onlyFailed = false,
}) {
    const startTime = Date.now();
    let allMedia = [];
    const aggregationErrors = []; // Track errors from all sources
    // Track latest lastFetch per source type during this aggregation (with success status)
    const latestLastFetch = {
        plex: null,
        jellyfin: null,
        tmdb: null,
        local: null,
        romm: null,
    };
    const enabledServers = config.mediaServers.filter(s => s.enabled);

    const limits = libraryLimits(config);
    const comingSources = comingSoonSources(config);
    const coming = comingSoonLimits(config);
    const currentListed = new Map();
    const stillEmpty = new Map();

    // The settings that decide which titles a media server gives
    const settingsOf = server => ({ ...server, minScore: config.rottenTomatoesMinimumScore });

    /**
     * Whether a library that answered without titles gets the benefit of the doubt.
     * See EMPTY_LIBRARY_GRACE_MS.
     */
    const isSuddenlyEmpty = (server, kind, { name, scanning }) => {
        const previous = previousItems.get(`${server.type}:${server.name}:${kind}`);
        if (previous?.fingerprint !== fingerprintConfig(settingsOf(server))) return false;
        if (!previous.items.some(item => item.library === name)) return false;
        const id = `${server.type}:${server.name}:${kind}:${name}`;
        const since = emptySince.get(id) ?? Date.now();
        stillEmpty.set(id, since);
        return scanning || Date.now() - since < EMPTY_LIBRARY_GRACE_MS;
    };

    const currentItems = new Map();
    /**
     * Remember the items of a source, or fall back to the previous ones when it failed.
     * What a partly failed source did return is mixed with what it had before.
     * @param {{key: string, sourceConfig: any, items: any[], failed: boolean, limit: number, withoutDetails?: Set<string>}} source
     */
    const settleItems = ({ key, sourceConfig, items, failed, limit, withoutDetails }) => {
        const fingerprint = fingerprintConfig(sourceConfig);
        const previous = previousItems.get(key);
        const idOf = item => item.key || item.id;
        const canReuse = previous?.fingerprint === fingerprint && previous.items.length > 0;

        // Titles without details: the previous version of a title tells more than its summary
        if (canReuse && withoutDetails?.size > 0) {
            const complete = new Map(previous.items.map(item => [idOf(item), item]));
            items = items.map(item =>
                withoutDetails.has(idOf(item)) ? complete.get(idOf(item)) || item : item
            );
        }

        let result = items;
        if (failed && canReuse) {
            const known = new Set(items.map(idOf));
            const kept = previous.items.filter(item => !known.has(idOf(item)));
            result = items.concat(kept);
            if (result.length > limit) result = shuffleArray(result).slice(0, limit);
            logger.warn(
                `[${key}] Source failed - keeping ${kept.length} item(s) from the previous refresh`
            );
        }

        currentItems.set(key, { fingerprint, items: result });
        return result;
    };

    const currentAnswers = new Map();
    /**
     * Read a source, or reuse its last answer when only the failed sources have to be read.
     * @param {string} key - Start of the keys that the source uses in settleItems
     * @param {any} sourceConfig
     * @param {() => Promise<any>} fetchSource - Resolves to an answer with `error` or `errors`
     */
    const readSource = async (key, sourceConfig, fetchSource) => {
        const fingerprint = fingerprintConfig({ sourceConfig, limits });
        const previous = previousAnswers.get(key);
        if (onlyFailed && previous?.fingerprint === fingerprint) {
            currentAnswers.set(key, previous);
            for (const [name, kept] of previousItems) {
                if ((name === key || name.startsWith(`${key}:`)) && !currentItems.has(name)) {
                    currentItems.set(name, kept);
                }
            }
            return previous.answer;
        }
        const answer = await fetchSource();
        if (!answer.error && !answer.errors?.length) {
            currentAnswers.set(key, { fingerprint, answer });
        }
        return answer;
    };

    const sourceError = (source, type, message) => ({
        source,
        type,
        operation: 'fetchMedia',
        message,
        timestamp: new Date().toISOString(),
    });

    // Helper function to fetch from a single media server (Plex/Jellyfin/RomM)
    const fetchFromServer = async server => {
        if (isDebug) logger.debug(`[Debug] Fetching from server: ${server.name} (${server.type})`);

        try {
            let source;
            if (server.type === 'plex') {
                source = new PlexSource(
                    server,
                    getPlexClient,
                    processPlexItem,
                    getPlexLibraries,
                    shuffleArray,
                    config.rottenTomatoesMinimumScore,
                    isDebug
                );
            } else if (server.type === 'jellyfin') {
                source = new JellyfinSource(
                    server,
                    getJellyfinClient,
                    processJellyfinItem,
                    getJellyfinLibraries,
                    shuffleArray,
                    config.rottenTomatoesMinimumScore,
                    isDebug
                );
            } else if (server.type === 'romm') {
                source = new RommSource(server, shuffleArray, isDebug);
            }

            // Skip RomM (games) in regular playlist - games only fetched when gamesOnly mode is enabled
            if (server.type === 'romm') {
                if (isDebug)
                    logger.debug(
                        `[Debug] Skipping ${server.name} - RomM games only included when gamesOnly mode is enabled`
                    );

                // Still record lastFetch timestamp for diagnostics, even though we skip fetching
                const now = new Date().toISOString();
                return { server, media: [], lastFetch: now };
            }

            const missingLibraries = [];
            /** @type {Set<string>|null} */
            const listed = comingSources.length > 0 ? new Set() : null;
            Object.assign(source, { listed });

            // Fetch movies and shows in parallel
            const fetchKind = async (kind, type, libraries) => {
                if (!libraries?.length) return { items: [], failure: null, available: 0 };
                let fetched = [];
                let failure = null;
                let minor = false;
                let titlesMissing = false;
                try {
                    fetched = await source.fetchMedia(libraries, type, limits[kind]);
                    if (isDebug)
                        logger.debug(
                            `[Debug] Fetched ${fetched.length} ${kind} from ${server.name}`
                        );
                    const errors = source.fetchErrors?.filter(e => e.type === type) || [];
                    failure = [...new Set(errors.map(e => e.message))].join('; ') || null;
                    titlesMissing = errors.some(e => !e.titlesComplete);
                    minor = errors.every(e => e.minor);
                } catch (error) {
                    logger.error(`[${server.name}] Failed to fetch ${kind}:`, {
                        error: error.message,
                        libraries,
                    });
                    failure = error.message;
                    titlesMissing = true;
                }

                for (const library of source.missingLibraries?.filter(l => l.type === type) || []) {
                    missingLibraries.push({
                        server: server.name,
                        type: server.type,
                        name: library.name,
                    });
                }
                for (const library of source.emptyLibraries?.filter(l => l.type === type) || []) {
                    if (!isSuddenlyEmpty(server, kind, library)) continue;
                    logger.warn(
                        `[${server.name}] Library "${library.name}" is suddenly empty - keeping its titles for now`,
                        { scanning: Boolean(library.scanning) }
                    );
                    failure ||= `${library.name}: suddenly empty`;
                    titlesMissing = true;
                    minor = false;
                }

                const items = settleItems({
                    key: `${server.type}:${server.name}:${kind}`,
                    sourceConfig: settingsOf(server),
                    items: fetched,
                    failed: titlesMissing,
                    limit: limits[kind],
                    withoutDetails: source.itemsWithoutDetails,
                });
                return { items, failure, minor, available: source.available?.[type] };
            };
            const [movieResult, showResult] = await Promise.all([
                fetchKind('movies', 'movie', server.movieLibraryNames),
                fetchKind('shows', 'show', server.showLibraryNames),
            ]);
            const failed = [movieResult, showResult].filter(result => result.failure);
            const failures = failed.map(result => result.failure);
            const movies = movieResult.items;
            const shows = showResult.items;
            const count = ({ items, available }) => ({
                available: Math.max(available || 0, items.length),
                used: items.length,
            });
            // Get lastFetch for this source
            let lastFetch = null;
            try {
                const m = typeof source?.getMetrics === 'function' ? source.getMetrics() : null;
                const lf = m?.lastFetch ? new Date(m.lastFetch) : null;
                if (lf && !isNaN(lf.getTime())) {
                    lastFetch = lf.getTime();
                }
            } catch (_) {
                // non-fatal
            }

            const mediaFromServer = movies.concat(shows);
            if (failures.length > 0) {
                logger.warn(
                    `[${server.name}] Fetch incomplete, continuing with ${mediaFromServer.length} items (${movies.length} movies, ${shows.length} shows)`
                );
            } else if (mediaFromServer.length > 0) {
                logger.info(
                    `[${server.name}] Successfully fetched ${mediaFromServer.length} items (${movies.length} movies, ${shows.length} shows)`
                );
            } else {
                logger.warn(
                    `[${server.name}] No media fetched - check server configuration and connectivity`
                );
            }

            return {
                server,
                media: mediaFromServer,
                listed,
                missingLibraries,
                counts: {
                    server: server.name,
                    type: server.type,
                    movies: count(movieResult),
                    shows: count(showResult),
                },
                lastFetch,
                error: failures.length
                    ? {
                          ...sourceError(
                              server.name,
                              server.type,
                              [...new Set(failures)].join('; ')
                          ),
                          // Only a few titles: no reason to ask the server again soon
                          minor: failed.every(result => result.minor),
                      }
                    : null,
            };
        } catch (error) {
            // Server completely failed - log and return error details
            logger.error(`[${server.name}] Server completely failed:`, {
                error: error.message,
                type: server.type,
            });
            return {
                server,
                media: ['movies', 'shows'].flatMap(kind =>
                    settleItems({
                        key: `${server.type}:${server.name}:${kind}`,
                        sourceConfig: settingsOf(server),
                        items: [],
                        failed: true,
                        limit: limits[kind],
                    })
                ),
                lastFetch: null,
                error: sourceError(server.name, server.type, error.message),
            };
        }
    };

    /**
     * Settle the movies and shows of a TMDB-based source.
     * @param {string} key - Unique name of the source
     * @param {Object} sourceConfig - Its configuration
     * @param {Object|null} source - The TMDBSource used, or null when it failed altogether
     * @param {[Array, number]} movies - Fetched movies and their limit
     * @param {[Array, number]} shows - Fetched shows and their limit
     */
    const settleTmdb = (key, sourceConfig, source, [movies, movieLimit], [shows, showLimit]) => {
        const errors = source ? source.fetchErrors || [] : null;
        const settle = (type, items, limit) =>
            settleItems({
                key: `${key}:${type}`,
                sourceConfig,
                items,
                failed: !errors || errors.some(e => e.type === type),
                limit,
            });
        return {
            media: settle('movie', movies, movieLimit).concat(settle('tv', shows, showLimit)),
            message: [...new Set((errors || []).map(e => e.message))].join('; '),
        };
    };

    // Helper function to fetch from TMDB
    const fetchFromTMDB = async () => {
        const apiKey = findTmdbKey(config);
        if (!config.tmdbSource?.enabled || !apiKey) {
            return { media: [], lastFetch: null, error: null };
        }

        if (isDebug) logger.debug(`[Debug] Fetching from TMDB source`);
        try {
            // Add a name to the TMDB source for consistent logging
            const tmdbSourceConfig = { ...config.tmdbSource, apiKey, name: 'TMDB' };
            const tmdbSource = new TMDBSource(tmdbSourceConfig, shuffleArray, isDebug);

            // Schedule periodic cache cleanup for TMDB source
            if (!global.tmdbCacheCleanupInterval) {
                global.tmdbCacheCleanupInterval = setInterval(
                    () => {
                        if (global.tmdbSourceInstance) {
                            global.tmdbSourceInstance.cleanupCache();
                        }
                    },
                    10 * 60 * 1000
                ); // Clean up every 10 minutes
            }
            global.tmdbSourceInstance = tmdbSource;

            const [tmdbMovies, tmdbShows] = await Promise.all([
                tmdbSource.fetchMedia('movie', FIXED_LIMITS.TMDB_MOVIES),
                tmdbSource.fetchMedia('tv', FIXED_LIMITS.TMDB_TV),
            ]);

            let lastFetch = null;
            try {
                const m = tmdbSource.getMetrics();
                const lf = m?.lastFetch ? new Date(m.lastFetch) : null;
                if (lf && !isNaN(lf.getTime())) {
                    lastFetch = lf.getTime();
                }
            } catch (_) {
                /* non-fatal */
            }

            const { media: tmdbMedia, message } = settleTmdb(
                'tmdb',
                config.tmdbSource,
                tmdbSource,
                [tmdbMovies, FIXED_LIMITS.TMDB_MOVIES],
                [tmdbShows, FIXED_LIMITS.TMDB_TV]
            );
            if (isDebug) logger.debug(`[Debug] Fetched ${tmdbMedia.length} items from TMDB.`);

            // Track TMDB sync in metrics
            if (metricsManager.recordLibrarySync) {
                metricsManager.recordLibrarySync('tmdb', !message, tmdbMedia.length);
            }

            return {
                media: tmdbMedia,
                lastFetch,
                error: message ? sourceError('TMDB', 'tmdb', message) : null,
            };
        } catch (error) {
            logger.error('[TMDB] Failed to fetch media:', { error: error.message });
            // Track failed sync
            if (metricsManager.recordLibrarySync) {
                metricsManager.recordLibrarySync('tmdb', false, 0);
            }
            return {
                media: settleTmdb(
                    'tmdb',
                    config.tmdbSource,
                    null,
                    [[], FIXED_LIMITS.TMDB_MOVIES],
                    [[], FIXED_LIMITS.TMDB_TV]
                ).media,
                lastFetch: null,
                error: sourceError('TMDB', 'tmdb', error.message),
            };
        }
    };

    // What is on its way, according to one Radarr or Sonarr
    const fetchComing = async server => {
        let items = [];
        let error = null;
        try {
            items = await new ArrSource(server, coming).fetchComing();
            logger.info(`[${server.label}] ${items.length} title(s) on their way`);
        } catch (problem) {
            logger.error(`[${server.label}] Failed to read the calendar:`, {
                error: problem.message,
            });
            error = sourceError(server.label, server.type, problem.message);
        }
        const media = settleItems({
            key: server.name,
            sourceConfig: [server, coming.daysAhead],
            items,
            failed: Boolean(error),
            limit: Infinity,
        });
        return { media, error };
    };

    // Helper function to fetch from Local Directory
    const fetchFromLocal = async () => {
        if (!config.localDirectory || !config.localDirectory.enabled || !localDirectorySource) {
            return { media: [], lastFetch: null };
        }

        try {
            if (isDebug) logger.debug(`[Debug] Fetching from Local Directory source`);

            // Determine limits for local directory content (treat as posters/backgrounds)
            const localPosterLimit = FIXED_LIMITS.TMDB_MOVIES; // reuse TMDB limits for balance
            const localBackgroundLimit = FIXED_LIMITS.TMDB_TV;

            const localMotionLimit = 250;
            const [fetchedLocalPosters, fetchedLocalBackgrounds, localMotion] = await Promise.all([
                localDirectorySource.fetchMedia([''], 'poster', localPosterLimit),
                localDirectorySource.fetchMedia([''], 'background', localBackgroundLimit),
                localDirectorySource.fetchMedia([''], 'motion', localMotionLimit),
            ]);

            let localPosters = fetchedLocalPosters;
            let localBackgrounds = fetchedLocalBackgrounds;

            // If nothing found and auto-import is enabled, try importing once (manual posterpacks only) and retry fetch
            if (
                Array.isArray(localPosters) &&
                Array.isArray(localBackgrounds) &&
                localPosters.length === 0 &&
                localBackgrounds.length === 0 &&
                config.localDirectory.autoImportPosterpacks === true &&
                typeof localDirectorySource.importPosterpacks === 'function'
            ) {
                try {
                    // Only attempt manual imports here; generated exports should not be auto-imported during fetch
                    const imported = await localDirectorySource.importPosterpacks({
                        includeGenerated: false,
                    });
                    if (imported > 0) {
                        const retried = await Promise.all([
                            localDirectorySource.fetchMedia([''], 'poster', localPosterLimit),
                            localDirectorySource.fetchMedia(
                                [''],
                                'background',
                                localBackgroundLimit
                            ),
                        ]);
                        localPosters = retried[0] || [];
                        localBackgrounds = retried[1] || [];
                        logger.info(
                            '[Local Directory] Performed auto-import from manual posterpacks and retried fetch',
                            { imported }
                        );
                    }
                } catch (e) {
                    logger.warn('[Local Directory] Auto-import on empty fetch failed', {
                        error: e?.message,
                    });
                }
            }

            // Normalize Local items to the common shape expected by the client (posterUrl/backgroundUrl)
            // Also load metadata.json from posterpack ZIPs to propagate tagline/overview/rating/rottenTomatoes/imdbUrl
            const zipMetaCache = new Map(); // key: absolute zip path -> partial meta
            const normalizeLocalItem = item => {
                const baseId =
                    item?.sourceId ||
                    item?.id ||
                    (item?.localPath ? path.basename(item.localPath) : item?.originalFilename) ||
                    item?.poster ||
                    Math.random().toString(36).slice(2);
                const isBackground = (item?.directory || '').toLowerCase() === 'backgrounds';
                // If this item came from a ZIP (extension .zip), derive poster/background URLs
                let posterUrl = null;
                let backgroundUrl = null;
                let thumbnailUrl = null;
                let tagline = item?.tagline || item?.metadata?.tagline || null;
                let overview = item?.overview || item?.metadata?.overview || null;
                let rating =
                    (typeof item?.rating === 'number' ? item.rating : null) ??
                    (typeof item?.metadata?.rating === 'number' ? item.metadata.rating : null);
                let contentRating = item?.contentRating || item?.metadata?.contentRating || null;
                let rottenTomatoes = item?.rottenTomatoes || item?.metadata?.rottenTomatoes || null;
                let imdbUrl = item?.imdbUrl || item?.metadata?.imdbUrl || null;
                let runtimeMs = item?.metadata?.runtimeMs || null;
                const lp = item?.localPath || '';
                const isZip = typeof lp === 'string' && lp.toLowerCase().endsWith('.zip');
                if (isZip) {
                    // Compute path relative to a configured root so /local-posterpack can access it
                    let relZip = lp;
                    try {
                        const bases = Array.isArray(localDirectorySource.rootPaths)
                            ? localDirectorySource.rootPaths
                            : [localDirectorySource.rootPath].filter(Boolean);
                        for (const b of bases) {
                            const r = path.relative(b, lp).replace(/\\/g, '/');
                            if (!r.startsWith('..')) {
                                relZip = r;
                                break;
                            }
                        }
                    } catch (_) {
                        // keep absolute as fallback; handler also supports absolute
                    }
                    const enc = encodeURIComponent(relZip);
                    posterUrl = `/local-posterpack?zip=${enc}&entry=poster`;
                    backgroundUrl = `/local-posterpack?zip=${enc}&entry=background`;
                    // tentative thumbnail URL; will keep only if found in ZIP
                    thumbnailUrl = `/local-posterpack?zip=${enc}&entry=thumbnail`;
                    // Attempt to read metadata.json inside the ZIP (once) to pull tagline/overview/rating/rottenTomatoes/imdbUrl
                    try {
                        if (!zipMetaCache.has(lp)) {
                            const zip = new AdmZip(lp);
                            const entries = zip.getEntries();
                            const metaEntry = entries.find(e =>
                                /(^|\/)metadata\.json$/i.test(e.entryName)
                            );
                            // Detect presence of poster/background/clearlogo files inside the ZIP (case-insensitive)
                            let hasPoster = false;
                            let hasBackground = false;
                            let hasClearLogo = false;
                            let hasThumbnail = false;
                            try {
                                const posterRe = /(^|\/)poster\.(jpg|jpeg|png|webp)$/i;
                                const backgroundRe = /(^|\/)background\.(jpg|jpeg|png|webp)$/i;
                                const clearlogoRe = /(^|\/)clearlogo\.(png|webp|jpg|jpeg)$/i;
                                const thumbnailRe =
                                    /(^|\/)(thumb|thumbnail)\.(jpg|jpeg|png|webp)$/i;
                                hasPoster = entries.some(e => posterRe.test(e.entryName));
                                hasBackground = entries.some(e => backgroundRe.test(e.entryName));
                                hasClearLogo = entries.some(e => clearlogoRe.test(e.entryName));
                                hasThumbnail = entries.some(e => thumbnailRe.test(e.entryName));
                            } catch (_) {
                                // best-effort detection only
                            }
                            if (metaEntry) {
                                try {
                                    const raw = metaEntry.getData().toString('utf8');
                                    const j = JSON.parse(raw) || {};
                                    let parsedRating = null;
                                    if (typeof j.rating === 'number') parsedRating = j.rating;
                                    else if (typeof j.rating === 'string') {
                                        const n = parseFloat(j.rating);
                                        if (!Number.isNaN(n)) parsedRating = n;
                                    }
                                    zipMetaCache.set(lp, {
                                        tagline: j.tagline ?? null,
                                        overview: j.overview ?? null,
                                        rating: parsedRating,
                                        contentRating: j.contentRating ?? null,
                                        rottenTomatoes: j.rottenTomatoes ?? null,
                                        imdbUrl: j.imdbUrl ?? null,
                                        runtimeMs: j.runtimeMs ?? null,
                                        hasPoster,
                                        hasBackground,
                                        hasClearLogo,
                                        hasThumbnail,
                                    });
                                } catch (_) {
                                    zipMetaCache.set(lp, {
                                        tagline: null,
                                        overview: null,
                                        rating: null,
                                        contentRating: null,
                                        rottenTomatoes: null,
                                        imdbUrl: null,
                                        runtimeMs: null,
                                        hasPoster,
                                        hasBackground,
                                        hasClearLogo,
                                        hasThumbnail,
                                    });
                                }
                            } else {
                                zipMetaCache.set(lp, {
                                    tagline: null,
                                    overview: null,
                                    rating: null,
                                    contentRating: null,
                                    rottenTomatoes: null,
                                    imdbUrl: null,
                                    runtimeMs: null,
                                    hasPoster,
                                    hasBackground,
                                    hasClearLogo,
                                    hasThumbnail,
                                });
                            }
                        }
                        const zm = zipMetaCache.get(lp);
                        if (zm) {
                            if (!tagline && zm.tagline) tagline = zm.tagline;
                            if (!overview && zm.overview) overview = zm.overview;
                            if (
                                (rating == null || Number.isNaN(rating)) &&
                                typeof zm.rating === 'number'
                            )
                                rating = zm.rating;
                            if (!contentRating && zm.contentRating)
                                contentRating = zm.contentRating;
                            if (!rottenTomatoes && zm.rottenTomatoes)
                                rottenTomatoes = zm.rottenTomatoes;
                            if (!imdbUrl && zm.imdbUrl) imdbUrl = zm.imdbUrl;
                            if (zm.runtimeMs != null) runtimeMs = zm.runtimeMs;
                            // Fallbacks: if background missing in ZIP, use poster (and vice versa)
                            try {
                                const hasPoster = !!zm.hasPoster;
                                const hasBackground = !!zm.hasBackground;
                                const hasThumbnail = !!zm.hasThumbnail;
                                if (!hasBackground && hasPoster && posterUrl && !backgroundUrl) {
                                    backgroundUrl = posterUrl;
                                } else if (
                                    !hasPoster &&
                                    hasBackground &&
                                    backgroundUrl &&
                                    !posterUrl
                                ) {
                                    posterUrl = backgroundUrl;
                                } else if (!hasBackground && hasPoster && posterUrl) {
                                    // Even if backgroundUrl has a default value, prefer explicit fallback to poster
                                    backgroundUrl = posterUrl;
                                } else if (!hasPoster && hasBackground && backgroundUrl) {
                                    posterUrl = backgroundUrl;
                                }
                                // Only keep thumbnailUrl if actually present
                                if (!hasThumbnail) thumbnailUrl = null;
                            } catch (_) {
                                // ignore fallback errors
                            }
                            // Fallback: if rating is still missing, derive from Rotten Tomatoes originalScore (0-10)
                            if ((rating == null || Number.isNaN(rating)) && zm.rottenTomatoes) {
                                const os = zm.rottenTomatoes.originalScore;
                                if (typeof os === 'number' && !Number.isNaN(os)) rating = os;
                                else if (
                                    typeof zm.rottenTomatoes.score === 'number' &&
                                    !Number.isNaN(zm.rottenTomatoes.score)
                                )
                                    rating = zm.rottenTomatoes.score / 10;
                            }
                        }
                    } catch (_) {
                        // ignore failure to read zip metadata
                    }
                } else {
                    posterUrl = item?.poster || null;
                    backgroundUrl = isBackground ? item?.poster || null : null;
                }
                return {
                    id: `local-${baseId}`,
                    key: `local-${baseId}`, // Like every other source: /get-media-by-key finds it
                    title: item?.title || item?.originalFilename || 'Local Item',
                    year: item?.year || null,
                    type: item?.type || null,
                    posterUrl: isBackground ? posterUrl || null : posterUrl,
                    backgroundUrl: backgroundUrl,
                    thumbnailUrl: thumbnailUrl || null,
                    clearLogoUrl: item?.metadata?.clearlogoPath || item?.clearlogoPath || null,
                    genres: item?.metadata?.genre || [],
                    cast: item?.metadata?.cast || [],
                    directors: item?.metadata?.directors || [],
                    studios: item?.metadata?.studios || [],
                    tagline: tagline || null,
                    overview: overview || null,
                    rating: typeof rating === 'number' ? rating : null,
                    contentRating: contentRating || null,
                    rottenTomatoes: rottenTomatoes || null,
                    imdbUrl: imdbUrl || null,
                    runtime: runtimeMs != null ? Math.round(runtimeMs / 60000) : null,
                    motionPosterUrl: item?.motionPosterUrl || null,
                    isMotionPoster: !!(item?.isMotionPoster || item?.motionPosterUrl),
                    usage: item?.usage || null,
                    source: 'local',
                };
            };

            // Normalize and then de-duplicate ZIP-backed items so each posterpack yields a single entry
            const normalizedAll = []
                .concat(Array.isArray(localPosters) ? localPosters.map(normalizeLocalItem) : [])
                .concat(
                    Array.isArray(localBackgrounds) ? localBackgrounds.map(normalizeLocalItem) : []
                );

            if (Array.isArray(localMotion) && localMotion.length) {
                normalizedAll.push(...localMotion.map(normalizeLocalItem));
            }

            // Build a deduped list keyed by stable media id (derived from sourceId/cleanTitle)
            const dedupMap = new Map();
            for (const it of normalizedAll) {
                const key = it.id;
                const incomingIsZip =
                    typeof it.posterUrl === 'string' &&
                    it.posterUrl.startsWith('/local-posterpack?');
                const existing = dedupMap.get(key);
                if (!existing) {
                    dedupMap.set(key, { ...it });
                } else {
                    // Merge missing fields conservatively; prefer ZIP-backed URLs when present
                    const existingIsZip =
                        typeof existing.posterUrl === 'string' &&
                        existing.posterUrl.startsWith('/local-posterpack?');

                    const preferIncoming = incomingIsZip && !existingIsZip;
                    if (preferIncoming || (!existing.posterUrl && it.posterUrl))
                        existing.posterUrl = it.posterUrl || existing.posterUrl;
                    if (preferIncoming || (!existing.backgroundUrl && it.backgroundUrl))
                        existing.backgroundUrl = it.backgroundUrl || existing.backgroundUrl;
                    if (preferIncoming || (!existing.clearLogoUrl && it.clearLogoUrl))
                        existing.clearLogoUrl = it.clearLogoUrl || existing.clearLogoUrl;
                    if (
                        (existing.rating == null || Number.isNaN(existing.rating)) &&
                        typeof it.rating === 'number'
                    )
                        existing.rating = it.rating;
                    if (!existing.contentRating && it.contentRating)
                        existing.contentRating = it.contentRating;
                    if (!existing.rottenTomatoes && it.rottenTomatoes)
                        existing.rottenTomatoes = it.rottenTomatoes;
                    if (!existing.imdbUrl && it.imdbUrl) existing.imdbUrl = it.imdbUrl;
                    if (!existing.tagline && it.tagline) existing.tagline = it.tagline;
                    if (!existing.overview && it.overview) existing.overview = it.overview;
                    if (!existing.runtime && it.runtime) existing.runtime = it.runtime;
                    if (!existing.motionPosterUrl && it.motionPosterUrl)
                        existing.motionPosterUrl = it.motionPosterUrl;
                    if (!existing.isMotionPoster && it.isMotionPoster)
                        existing.isMotionPoster = it.isMotionPoster;
                    if (!existing.usage && it.usage) existing.usage = it.usage;
                    // Keep the earliest year/title if missing
                    if (!existing.title && it.title) existing.title = it.title;
                    if (!existing.year && it.year) existing.year = it.year;
                }
            }
            const normalized = Array.from(dedupMap.values());

            if (isDebug)
                logger.debug(
                    `[Debug] Fetched ${normalizedAll.length} raw Local items -> ${normalized.length} after dedup (${localPosters.length} posters, ${localBackgrounds.length} backgrounds, ${Array.isArray(localMotion) ? localMotion.length : 0} motion)`
                );

            if (normalized.length > 0) {
                logger.info(
                    `[Local Directory] Successfully fetched ${normalized.length} items (${localPosters.length} posters, ${localBackgrounds.length} backgrounds, ${Array.isArray(localMotion) ? localMotion.length : 0} motion)`
                );
            } else {
                logger.info('[Local Directory] No media found in local directories');
            }

            // Update lastFetch for local directory
            let lastFetch = null;
            try {
                const m = localDirectorySource.getMetrics();
                const lf = m?.lastScan ? new Date(m.lastScan) : null;
                if (lf && !isNaN(lf.getTime())) {
                    lastFetch = lf.getTime();
                }
            } catch (_) {
                // Non-fatal
            }

            const media = settleItems({
                key: 'local',
                sourceConfig: config.localDirectory,
                items: normalized,
                failed: false,
                limit: Infinity,
            });
            return { media, lastFetch, error: null };
        } catch (error) {
            logger.error('[Local Directory] Failed to fetch media:', {
                error: error.message,
                rootPath: config.localDirectory.rootPath,
            });
            return {
                media: settleItems({
                    key: 'local',
                    sourceConfig: config.localDirectory,
                    items: [],
                    failed: true,
                    limit: Infinity,
                }),
                lastFetch: null,
                error: sourceError('Local Directory', 'local', error.message),
            };
        }
    };

    // Helper function to fetch from Streaming Sources
    const fetchFromStreamingSources = async () => {
        if (!config.streamingSources || !Array.isArray(config.streamingSources)) {
            return { media: [], errors: [] };
        }

        // The admin panel stores the providers only: they use the TMDB key
        const tmdbKey = findTmdbKey(config);
        const enabledStreamingSources = config.streamingSources
            .filter(s => s?.enabled)
            .map(s => ({
                ...s,
                name: s.name || `TMDB ${s.category}`,
                apiKey: s.apiKey || tmdbKey,
            }))
            .filter(s => s.apiKey);

        if (enabledStreamingSources.length === 0) {
            return { media: [], errors: [] };
        }

        const errors = [];

        // Fetch from all streaming sources in parallel
        const streamingPromises = enabledStreamingSources.map(async streamingConfig => {
            logger.debug(
                `[Streaming Debug] Fetching from: ${streamingConfig.name} (Category: ${streamingConfig.category})`
            );
            logger.debug(
                `[Streaming Debug] Settings - Movies: ${streamingConfig.movieCount || 0}, Shows: ${streamingConfig.showCount || 0}, Min Rating: ${streamingConfig.minRating || 0}, Region: ${streamingConfig.watchRegion || 'US'}`
            );

            const sourceKey = `streaming:${streamingConfig.name}:${streamingConfig.category}`;
            try {
                const streamingSource = new TMDBSource(streamingConfig, shuffleArray, isDebug);

                const [streamingMovies, streamingShows] = await Promise.all([
                    streamingSource.fetchMedia('movie', FIXED_LIMITS.STREAMING_MOVIES_PER_PROVIDER),
                    streamingSource.fetchMedia('tv', FIXED_LIMITS.STREAMING_TV_PER_PROVIDER),
                ]);
                const { media: streamingMedia, message } = settleTmdb(
                    sourceKey,
                    streamingConfig,
                    streamingSource,
                    [streamingMovies, FIXED_LIMITS.STREAMING_MOVIES_PER_PROVIDER],
                    [streamingShows, FIXED_LIMITS.STREAMING_TV_PER_PROVIDER]
                );
                if (message) {
                    errors.push(sourceError(streamingConfig.name, 'streaming', message));
                }

                logger.debug(
                    `[Streaming Debug] ${streamingConfig.name} results: ${streamingMovies.length} movies + ${streamingShows.length} shows = ${streamingMedia.length} total items`
                );
                if (streamingMedia.length === 0) {
                    logger.debug(
                        `[Streaming Debug] WARNING: No content found for ${streamingConfig.name} - check provider ID or regional availability`
                    );
                }

                return streamingMedia;
            } catch (error) {
                logger.error(`[${streamingConfig.name}] Failed to fetch streaming media:`, {
                    error: error.message,
                });
                errors.push(sourceError(streamingConfig.name, 'streaming', error.message));
                return settleTmdb(
                    sourceKey,
                    streamingConfig,
                    null,
                    [[], FIXED_LIMITS.STREAMING_MOVIES_PER_PROVIDER],
                    [[], FIXED_LIMITS.STREAMING_TV_PER_PROVIDER]
                ).media;
            }
        });

        const results = await Promise.allSettled(streamingPromises);
        const allStreamingMedia = [];

        const seen = new Set(); // A title can be available at several providers
        for (const result of results) {
            if (result.status !== 'fulfilled') continue;
            for (const item of result.value) {
                if (item.key && seen.has(item.key)) continue;
                seen.add(item.key);
                allStreamingMedia.push(item);
            }
        }

        return { media: allStreamingMedia, errors };
    };

    // Fetch from all sources at the same time. The results are combined in a fixed order below,
    // so it does not matter which source answers first.
    let serverFetchTime = 0;
    const [serverResults, [tmdbResult, localResult, streamingMedia], comingResults] =
        await Promise.all([
            Promise.allSettled(
                enabledServers.map(server =>
                    readSource(`${server.type}:${server.name}`, settingsOf(server), () =>
                        fetchFromServer(server)
                    )
                )
            ).finally(() => {
                serverFetchTime = Date.now() - startTime;
            }),
            Promise.allSettled([
                readSource('tmdb', config.tmdbSource, fetchFromTMDB),
                readSource('local', config.localDirectory, fetchFromLocal),
                readSource(
                    'streaming',
                    [config.streamingSources, findTmdbKey(config)],
                    fetchFromStreamingSources
                ),
            ]),
            Promise.all(
                comingSources.map(server =>
                    readSource(server.name, [server, coming.daysAhead], () => fetchComing(server))
                )
            ),
        ]);

    const missingLibraries = [];
    const counts = [];

    // Process server results
    for (const result of serverResults) {
        if (result.status === 'fulfilled' && result.value) {
            const { server, media, lastFetch, error } = result.value;
            allMedia = allMedia.concat(media);
            if (comingSources.length > 0) {
                const id = `${server.type}:${server.name}`;
                // After a failure the list can be incomplete
                const before = (error && previousListed.get(id)) || [];
                currentListed.set(id, new Set([...(result.value.listed || []), ...before]));
            }
            missingLibraries.push(...(result.value.missingLibraries || []));
            if (result.value.counts) counts.push(result.value.counts);

            // Track any errors from this server
            if (error) {
                aggregationErrors.push(error);
                if (!lastFetch && metricsManager.recordLibrarySync) {
                    metricsManager.recordLibrarySync(server.type, false, media.length);
                }
            }

            // Update lastFetch tracking with success status
            if (lastFetch) {
                const fetchInfo = {
                    timestamp: lastFetch,
                    success: !error, // Success if no error
                };

                if (server.type === 'plex') {
                    if (!latestLastFetch.plex || lastFetch > latestLastFetch.plex.timestamp) {
                        latestLastFetch.plex = fetchInfo;
                    }
                    // Track sync in metrics
                    if (metricsManager.recordLibrarySync) {
                        metricsManager.recordLibrarySync('plex', !error, media.length);
                    }
                } else if (server.type === 'jellyfin') {
                    if (
                        !latestLastFetch.jellyfin ||
                        lastFetch > latestLastFetch.jellyfin.timestamp
                    ) {
                        latestLastFetch.jellyfin = fetchInfo;
                    }
                    // Track sync in metrics
                    if (metricsManager.recordLibrarySync) {
                        metricsManager.recordLibrarySync('jellyfin', !error, media.length);
                    }
                } else if (server.type === 'romm') {
                    if (!latestLastFetch.romm || lastFetch > latestLastFetch.romm.timestamp) {
                        latestLastFetch.romm = fetchInfo;
                    }
                    // Track sync in metrics
                    if (metricsManager.recordLibrarySync) {
                        metricsManager.recordLibrarySync('romm', !error, media.length);
                    }
                }
            }
        } else if (result.status === 'rejected') {
            const errorMsg = result.reason?.message || String(result.reason);
            logger.error('Media server fetch promise rejected:', { error: errorMsg });
            aggregationErrors.push({
                source: 'Unknown Server',
                type: 'unknown',
                operation: 'fetchMedia',
                message: errorMsg,
                timestamp: new Date().toISOString(),
            });
        }
    }

    logger.info(
        `[Parallel Fetch] All media servers completed in ${serverFetchTime}ms (${enabledServers.length} servers)`
    );

    // Process TMDB results
    if (tmdbResult.status === 'fulfilled' && tmdbResult.value) {
        allMedia = allMedia.concat(tmdbResult.value.media);
        if (tmdbResult.value.error) {
            aggregationErrors.push(tmdbResult.value.error);
        }
        if (tmdbResult.value.lastFetch) {
            const fetchInfo = {
                timestamp: tmdbResult.value.lastFetch,
                success: !tmdbResult.value.error,
            };
            if (
                !latestLastFetch.tmdb ||
                tmdbResult.value.lastFetch > (latestLastFetch.tmdb.timestamp || 0)
            ) {
                latestLastFetch.tmdb = fetchInfo;
            }
        }
    } else if (tmdbResult.status === 'rejected') {
        const errorMsg = tmdbResult.reason?.message || String(tmdbResult.reason);
        logger.error('[TMDB] Promise rejected:', { error: errorMsg });
        aggregationErrors.push({
            source: 'TMDB',
            type: 'tmdb',
            operation: 'fetchMedia',
            message: errorMsg,
            timestamp: new Date().toISOString(),
        });
    }

    // Process Local results
    if (localResult.status === 'fulfilled' && localResult.value) {
        allMedia = allMedia.concat(localResult.value.media);
        if (localResult.value.error) {
            aggregationErrors.push(localResult.value.error);
        }
        if (localResult.value.lastFetch) {
            const fetchInfo = {
                timestamp: localResult.value.lastFetch,
                success: !localResult.value.error,
            };
            if (
                !latestLastFetch.local ||
                localResult.value.lastFetch > (latestLastFetch.local.timestamp || 0)
            ) {
                latestLastFetch.local = fetchInfo;
            }
        }
    } else if (localResult.status === 'rejected') {
        const errorMsg = localResult.reason?.message || String(localResult.reason);
        logger.error('[Local Directory] Promise rejected:', { error: errorMsg });
        aggregationErrors.push({
            source: 'Local Directory',
            type: 'local',
            operation: 'fetchMedia',
            message: errorMsg,
            timestamp: new Date().toISOString(),
        });
    }

    // Process Streaming results
    if (streamingMedia.status === 'fulfilled') {
        allMedia = allMedia.concat(streamingMedia.value.media);
        aggregationErrors.push(...streamingMedia.value.errors);
    } else if (streamingMedia.status === 'rejected') {
        const errorMsg = streamingMedia.reason?.message || String(streamingMedia.reason);
        logger.error('[Streaming Sources] Promise rejected:', { error: errorMsg });
        aggregationErrors.push({
            source: 'Streaming Sources',
            type: 'streaming',
            operation: 'fetchMedia',
            message: errorMsg,
            timestamp: new Date().toISOString(),
        });
    }

    // Last, because a title that is in the library is not coming any more
    if (comingSources.length > 0) {
        const known = new Set([...currentListed.values()].flatMap(keys => [...keys]));
        rememberTitles(
            known,
            allMedia.filter(item => !ONLINE_SOURCES.test(item.key))
        );
        allMedia = allMedia.concat(
            chooseComing(
                comingResults.flatMap(result => result.media),
                { known, maxItems: coming.maxItems }
            )
        );
        for (const { error } of comingResults) if (error) aggregationErrors.push(error);
    }

    previousListed = currentListed;
    previousItems = currentItems;
    previousAnswers = currentAnswers;
    emptySince = stillEmpty;

    const totalFetchTime = Date.now() - startTime;

    // Log completion with error summary if any occurred
    if (aggregationErrors.length > 0) {
        logger.warn(
            `[Parallel Fetch] Completed with ${aggregationErrors.length} source error(s) in ${totalFetchTime}ms`,
            {
                servers: enabledServers.length,
                totalItems: allMedia.length,
                errorSources: aggregationErrors.map(e => e.source).join(', '),
            }
        );
    } else {
        logger.info(`[Parallel Fetch] All sources completed successfully in ${totalFetchTime}ms`, {
            servers: enabledServers.length,
            totalItems: allMedia.length,
        });
    }

    // Publish captured lastFetch timestamps globally for admin UI
    try {
        global.sourceLastFetch = global.sourceLastFetch || {};
        if (latestLastFetch.plex) global.sourceLastFetch.plex = latestLastFetch.plex;
        if (latestLastFetch.jellyfin) global.sourceLastFetch.jellyfin = latestLastFetch.jellyfin;
        if (latestLastFetch.tmdb) global.sourceLastFetch.tmdb = latestLastFetch.tmdb;
        if (latestLastFetch.local) global.sourceLastFetch.local = latestLastFetch.local;
        if (latestLastFetch.romm) global.sourceLastFetch.romm = latestLastFetch.romm;
    } catch (_) {
        /* capture lastFetch best-effort */
    }

    // Return both media and errors for graceful degradation
    return { media: allMedia, errors: aggregationErrors, missingLibraries, counts };
}

module.exports = {
    getPlaylistMedia,
    resetPreviousItems,
    libraryLimits,
};
