/**
 * Media Routes
 * Handles media listing, detail retrieval, and image proxying
 */

const express = require('express');
const crypto = require('crypto');
const path = require('path');

// Import enrichment functions for extras support
const { enrichPlexItemWithExtras } = require('../lib/plex-helpers');
const {
    enrichJellyfinItemWithExtras,
    getJellyfinClient,
    jellyfinImageUrl,
    processJellyfinItem,
} = require('../lib/jellyfin-helpers');

// Metrics tracking
const metricsManager = require('../utils/metrics');
const {
    ImageProxyError,
    TYPE_BY_EXTENSION,
    buildServerImageRequest,
    buildDirectImageRequest,
    imageServers,
    fetchImage,
} = require('./helpers/image-origin');

const {
    publicItems,
    screenItems,
    cardItems,
    wallItems,
    pickSome,
} = require('./helpers/public-item');
const { createSharedAnswers } = require('../utils/shared-answer');
const { findOwnPoster } = require('../utils/own-posters');
const { mapLimit } = require('../utils/map-limit');
const { isAdminRequest } = require('../lib/auth-helpers');
const { ITEM_FIELDS } = require('../sources/jellyfin');
const { createLimiter } = require('../utils/limiter');

const IMAGE_DOWNLOADS_PER_HOST = 8;
const IMAGE_MAX_WAIT_MS = 60 * 1000;

// Fallback image tracking for monitoring upstream health
const fallbackMetrics = {
    total: 0,
    byReason: {
        serverNotFound: 0,
        plexIncomplete: 0,
        jellyfinIncomplete: 0,
        unsupportedServer: 0,
        httpError: 0,
        networkError: 0,
        cacheError: 0,
        blocked: 0,
        invalidContent: 0,
    },
    lastFallbacks: [], // Last 20 fallback events with timestamp and reason
};

/** Where an item comes from: plex, jellyfin, ... */
function sourceOf(item) {
    const source = String(item.source || item.serverType || '').toLowerCase();
    if (source === 'plex' || source === 'jellyfin') return source;
    const key = String(item.key || '').toLowerCase();
    if (key.startsWith('plex-')) return 'plex';
    if (key.startsWith('jellyfin_')) return 'jellyfin';
    return source || 'unknown';
}

/** A switch in the query: '1', 'true', or true after validation */
const isYes = value => ['1', 'true'].includes(String(value));
/** An album of Lidarr that is on its way */
const isComingAlbum = item => !!item?.comingSoon && item.type === 'music';

/**
 * Music settings are stored in two places: the filters with the server, the order and the minimum
 * rating with the display settings
 */
function musicSettings(serverFilters, musicMode) {
    const { minRating, sortMode, sortWeights } = musicMode || {};
    return {
        ...serverFilters,
        minRating: minRating || serverFilters.minRating,
        sortMode: sortMode || serverFilters.sortMode,
        sortWeights: sortWeights || serverFilters.sortWeights,
    };
}

/**
 * Track fallback image usage for monitoring upstream health
 * @param {string} reason - Reason for fallback (serverNotFound, httpError, etc.)
 * @param {Object} context - Additional context (serverName, status, path, etc.)
 * @param {Object} logger - Logger instance
 */
function trackFallback(reason, context, logger) {
    fallbackMetrics.total++;
    fallbackMetrics.byReason[reason] = (fallbackMetrics.byReason[reason] || 0) + 1;

    const event = {
        timestamp: new Date().toISOString(),
        reason,
        ...context,
    };

    fallbackMetrics.lastFallbacks.unshift(event);
    if (fallbackMetrics.lastFallbacks.length > 20) {
        fallbackMetrics.lastFallbacks.pop();
    }

    // Also track in central metricsManager for KPI dashboard
    if (metricsManager.recordFallbackUsage) {
        metricsManager.recordFallbackUsage(reason, context?.mediaId || null);
    }

    logger.debug('[Image Proxy] Fallback served', {
        reason,
        totalFallbacks: fallbackMetrics.total,
        reasonCount: fallbackMetrics.byReason[reason],
        ...context,
    });
}

/** How the extras of an item are found, by the kind of its server */
const EXTRAS = {
    plex: { separator: '-', read: enrichPlexItemWithExtras },
    jellyfin: { separator: '_', read: enrichJellyfinItemWithExtras },
};
const EXTRAS_FIELDS = ['extras', 'trailer', 'theme', 'themeUrl'];
const EXTRAS_AT_ONCE = 6;

/**
 * Items with their extras (trailers, theme music). Anybody can ask for this, and it takes a server
 * two questions for every item: a few at a time, and not again for the same one.
 * @param {any[]} items
 * @param {any[]} servers - From the settings
 * @param {{get: Function}} answers - Shared answers, by server and item
 * @param {{debug: Function}} logger
 * @returns {Promise<any[]>} In the same order
 */
function withExtras(items, servers, answers, logger) {
    return mapLimit(items, EXTRAS_AT_ONCE, async item => {
        const key = String(item?.key || '');
        const type = Object.keys(EXTRAS).find(one => key.startsWith(one + EXTRAS[one].separator));
        if (!type) return item;
        const { separator, read } = EXTRAS[type];
        const name = key.split(separator).slice(1, -1).join(separator);
        const server = servers.find(one => one.name === name && one.type === type && one.enabled);
        if (!server) return item;
        const { value } = await answers.get([key, server.url || server.hostname], async () => {
            const full = await read(item, server, null).catch(error => {
                logger.debug(`No extras for ${key}: ${error.message}`);
                return item;
            });
            const found = EXTRAS_FIELDS.filter(field => full[field] !== undefined);
            return {
                value: Object.fromEntries(found.map(field => [field, full[field]])),
                keep: true,
            };
        });
        return { ...item, ...value };
    });
}

/**
 * Create media router with dependency injection
 * @param {Object} deps - Dependencies
 * @param {Object} deps.config - Application configuration
 * @param {Object} deps.logger - Logger instance
 * @param {boolean} deps.isDebug - Debug mode flag
 * @param {Object} deps.fsp - File system promises API
 * @param {Function} deps.fetch - Fetch function for HTTP requests
 * @param {Function} deps.ApiError - API error class
 * @param {Function} deps.NotFoundError - Not found error class
 * @param {Function} deps.asyncHandler - Async error handler wrapper
 * @param {import('express').RequestHandler} deps.isAuthenticated - Authentication middleware
 * @param {any} deps.localDirectorySource - Local directory source (optional)
 * @param {Function} deps.getPlexClient - Get Plex client instance
 * @param {Function} deps.processPlexItem - Process Plex media item
 * @param {Function} deps.getPlexLibraries - Get Plex libraries
 * @param {Function} deps.shuffleArray - Shuffle array utility
 * @param {Function} deps.getPlaylistCache - Get playlist cache
 * @param {Function} deps.isPlaylistRefreshing - Check if playlist is refreshing
 * @param {Function} deps.getRefreshStartTime - Get refresh start timestamp
 * @param {Function} deps.resetRefreshState - Reset refresh state
 * @param {Function} deps.refreshPlaylistCache - Trigger playlist refresh
 * @param {Function} deps.readConfig - Read configuration
 * @param {Object} deps.cacheDiskManager - Cache disk manager
 * @param {Function} deps.validateGetMediaQuery - Validate get-media query parameters
 * @param {Function} deps.validateMediaKeyParam - Validate media key parameter
 * @param {Function} deps.validateImageQuery - Validate image query parameters
 * @param {Object} deps.apiCacheMiddleware - API cache middleware
 * @param {(key: string) => boolean|Promise<boolean>} [deps.isChosen] - Whether the settings name this title
 * @returns {express.Router & {prepareFilmCards: () => Promise<any>}} Configured router
 */
module.exports = function createMediaRouter({
    config,
    logger,
    isDebug,
    localDirectorySource,
    fsp,
    fetch,
    ApiError,
    NotFoundError,
    asyncHandler,
    isAuthenticated,
    getPlexClient,
    processPlexItem,
    getPlexLibraries,
    shuffleArray,
    getPlaylistCache,
    isPlaylistRefreshing,
    readConfig,
    cacheDiskManager,
    validateGetMediaQuery,
    validateMediaKeyParam,
    validateImageQuery,
    apiCacheMiddleware,
    isChosen = () => false,
}) {
    const router = express.Router();

    // Anyone on the network can read these, so where files are on the server stays out
    router.use(['/get-media', '/get-media-by-key', '/api/media/lookup'], (req, res, next) => {
        const hidePaths = item => {
            if (!item || typeof item !== 'object') return item;
            // eslint-disable-next-line no-unused-vars
            const { filePaths, fileDetails, ...rest } = item;
            return rest;
        };
        const json = res.json.bind(res);
        res.json = body => {
            if (Array.isArray(body)) {
                const items = body.map(hidePaths);
                if (isYes(req.query.full)) return json(items);
                if (isYes(req.query.filmCards))
                    return json(
                        cardItems(items, String(req.query.cards || ''), {
                            alone: isYes(req.query.alone),
                        })
                    );
                if (isYes(req.query.wall)) return json(wallItems(items));
                return json(
                    req.query.sample
                        ? screenItems(items, { faces: !!req.query.faces })
                        : publicItems(items)
                );
            }
            if (body?.result) return json({ ...body, result: hidePaths(body.result) });
            return json(hidePaths(body));
        };
        next();
    });

    /**
     * Titles outside the playlist were left out for a reason: only for the admin, and for the
     * screen that an admin chose one for.
     */
    const mayRead = async (req, key) => isAdminRequest(req) || (await isChosen(key));

    // What a screen can ask a server for directly. Each setting of a server gives another answer.
    const gameAnswers = createSharedAnswers({ freshMs: 60 * 1000 });
    // To read them all takes seconds: for a day the last list is given while a new one is made
    const filmAnswers = createSharedAnswers({
        freshMs: 30 * 60 * 1000,
        aheadMs: 24 * 60 * 60 * 1000,
    });
    const albumAnswers = createSharedAnswers({ freshMs: 5 * 60 * 1000, retryMs: 15 * 1000 });
    const artistAnswers = createSharedAnswers({ freshMs: 5 * 60 * 1000 });
    // Anybody can choose a number: a few sizes, so that not every number is another question
    const FILMS = 1000;
    /**
     * Every film of Plex, for the film cards
     * @returns {Promise<{value: any[], age: number | null} | null>} null without Plex
     */
    const plexFilms = async () => {
        const plexServer = (config.mediaServers || []).find(s => s.enabled && s.type === 'plex');
        const libraries = plexServer?.movieLibraryNames || plexServer?.libraryNames || [];
        if (!libraries.length) return null;
        const minimumScore = config.rottenTomatoesMinimumScore || 0;
        return filmAnswers.get(
            [plexServer, minimumScore],
            async (/** @type {any[]} */ before = []) => {
                logger.info(
                    `[Film Cards Mode] Fetching movies from libraries: ${libraries.join(', ')}`
                );
                const PlexSourceClass = require('../sources/plex');
                const plexSource = new PlexSourceClass(
                    plexServer,
                    getPlexClient,
                    processPlexItem,
                    getPlexLibraries,
                    shuffleArray,
                    minimumScore,
                    isDebug
                );
                const movies = await plexSource.fetchMedia(libraries, 'movie', FILMS);
                // A few titles without details are no reason to read everything again
                const complete = plexSource.fetchErrors.every(({ minor }) => minor);
                return {
                    value: movies.length || complete ? movies : before,
                    keep: movies.length > 0 && complete,
                };
            }
        );
    };
    const albumsFor = count => [50, 100, 250, 500].find(size => size >= count) || 1000;
    const extrasAnswers = createSharedAnswers({ freshMs: 60 * 60 * 1000, max: 2000 });

    // Displays ask for these modes on every refresh, also when there is only Jellyfin
    const missingPlexNoted = new Set();
    const noteMissingPlex = feature => {
        if (missingPlexNoted.has(feature)) return;
        missingPlexNoted.add(feature);
        logger.info(`${feature} needs a Plex server; none is enabled, so it stays empty`);
    };

    // --- Admin preview utilities (authenticated) ---
    // Allows the admin live preview iframe to fetch media according to UNSAVED settings.
    // This is intentionally separate from /get-media (public) which is gated by saved config.

    /**
     * @swagger
     * /api/admin/media/preview:
     *   post:
     *     summary: Preview media for admin UI
     *     description: Returns a preview list of media items based on unsaved admin settings (used by the admin preview iframe).
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: false
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               count:
     *                 type: integer
     *                 minimum: 1
     *                 maximum: 2000
     *               type:
     *                 type: string
     *                 description: Media type (e.g. movie)
     *               musicMode:
     *                 type: boolean
     *               filmCards:
     *                 type: boolean
     *               gamesOnly:
     *                 type: boolean
     *               wallartMode:
     *                 type: object
     *                 description: Partial wallartMode override used for preview
     *           example:
     *             count: 200
     *             type: movie
     *             musicMode: false
     *             filmCards: false
     *             gamesOnly: false
     *     responses:
     *       200:
     *         description: Preview items (may be empty)
     *         content:
     *           application/json:
     *             schema:
     *               type: array
     *               items:
     *                 type: object
     *             example:
     *               - key: plex-MyPlex-12345
     *                 title: "Example Movie"
     *                 year: 2024
     *                 type: movie
     *                 source: plex
     *                 posterUrl: "/image?url=https%3A%2F%2Fexample.com%2Fposter.jpg"
     */
    router.post(
        '/api/admin/media/preview',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            const body = req.body || {};
            const wallartModeOverride = body.wallartMode || {};

            // Clamp count to a safe range; default is aligned with wallart bootstrap.
            const countRaw = Number(body.count);
            const count = Number.isFinite(countRaw) ? Math.max(1, Math.min(2000, countRaw)) : 200;

            const requestMusicMode = body.musicMode === true || body.musicMode === '1';
            const requestFilmCards = body.filmCards === true || body.filmCards === '1';
            const requestGamesOnly = body.gamesOnly === true || body.gamesOnly === '1';

            // Read latest saved config for server connections/credentials.
            const currentConfig =
                (await (typeof readConfig === 'function' ? readConfig() : null)) || config || {};

            // Compute an effective wallartMode for preview. We only need a shallow merge here.
            const effectiveWallartMode = {
                ...(currentConfig.wallartMode || {}),
                ...(wallartModeOverride || {}),
                musicMode: {
                    ...(currentConfig.wallartMode?.musicMode || {}),
                    ...(wallartModeOverride.musicMode || {}),
                },
                layoutSettings: {
                    ...(currentConfig.wallartMode?.layoutSettings || {}),
                    ...(wallartModeOverride.layoutSettings || {}),
                    filmCards: {
                        ...(currentConfig.wallartMode?.layoutSettings?.filmCards || {}),
                        ...(wallartModeOverride.layoutSettings?.filmCards || {}),
                    },
                },
            };

            // Lazy-load PlexSource once
            let PlexSource = null;
            const getPlexSource = () => {
                if (!PlexSource) PlexSource = require('../sources/plex');
                return PlexSource;
            };

            // Games-only preview (RomM)
            if (requestGamesOnly || effectiveWallartMode.gamesOnly === true) {
                try {
                    const RommSource = require('../sources/romm');
                    const rommServer = (currentConfig.mediaServers || []).find(
                        s => s.enabled && s.type === 'romm'
                    );
                    if (!rommServer) return res.json([]);
                    const platforms = rommServer.selectedPlatforms || [];
                    const rommSource = new RommSource(rommServer, shuffleArray, isDebug);
                    const ROMM_GAMES_LIMIT = 2000;
                    const games = await rommSource.fetchMedia(
                        platforms,
                        'game',
                        Math.min(count || 2000, ROMM_GAMES_LIMIT)
                    );
                    return res.json(games);
                } catch (err) {
                    logger.error(`[Admin Preview] Games fetch failed: ${err.message}`, {
                        error: err.stack,
                    });
                    return res.json([]);
                }
            }

            // Music mode preview (Plex)
            if (requestMusicMode && effectiveWallartMode.musicMode?.enabled === true) {
                try {
                    const PlexSourceClass = getPlexSource();
                    const plexServer = (currentConfig.mediaServers || []).find(
                        s => s.enabled && s.type === 'plex'
                    );
                    if (!plexServer) return res.json([]);

                    const musicLibraries = plexServer.musicLibraryNames || [];
                    const musicFilters = plexServer.musicFilters || {};

                    const plexSource = new PlexSourceClass(
                        plexServer,
                        getPlexClient,
                        processPlexItem,
                        getPlexLibraries,
                        shuffleArray,
                        currentConfig.rottenTomatoesMinimumScore || 0,
                        isDebug
                    );

                    const albums = await plexSource.fetchMusic(
                        musicLibraries,
                        count || 50,
                        musicSettings(musicFilters, effectiveWallartMode.musicMode)
                    );
                    return res.json(albums);
                } catch (err) {
                    logger.error(`[Admin Preview] Music fetch failed: ${err.message}`, {
                        error: err.stack,
                    });
                    return res.json([]);
                }
            }

            // Film Cards preview requests more movies (Plex)
            if (requestFilmCards || effectiveWallartMode.layoutVariant === 'filmCards') {
                try {
                    const answer = await plexFilms();
                    const wanted = effectiveWallartMode.layoutSettings?.filmCards || {};
                    return res.json(
                        cardItems((answer?.value || []).slice(0, count || 1000), wanted.groupBy, {
                            alone: wanted.minGroupSize === 1,
                        })
                    );
                } catch (err) {
                    logger.error(`[Admin Preview] FilmCards fetch failed: ${err.message}`, {
                        error: err.stack,
                    });
                    return res.json([]);
                }
            }

            // Default: for non-special preview cases, fall back to public endpoint behavior.
            // The wallart preview bootstrap will typically use /get-media directly for this.
            return res.json([]);
        })
    );

    // --- Admin utilities (authenticated) ---
    // Search against the current playlist cache (fast; avoids per-server search APIs).

    /**
     * @swagger
     * /api/admin/media/search:
     *   get:
     *     summary: Search media for admin UI
     *     description: Searches the current playlist cache and (optionally) enabled servers to help find items for pinning and preview.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     parameters:
     *       - in: query
     *         name: q
     *         schema:
     *           type: string
     *         required: true
     *         description: Search query (min 2 characters)
     *       - in: query
     *         name: type
     *         schema:
     *           type: string
     *           enum: [movie, series, all]
     *         description: Filter by type
     *       - in: query
     *         name: source
     *         schema:
     *           type: string
     *           enum: [plex, jellyfin, romm, any]
     *         description: Filter by source
     *       - in: query
     *         name: limit
     *         schema:
     *           type: integer
     *           minimum: 1
     *           maximum: 50
     *         description: Max results
     *     responses:
     *       200:
     *         description: Search results
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 results:
     *                   type: array
     *                   items:
     *                     type: object
     *             example:
     *               results:
     *                 - key: plex-MyPlex-12345
     *                   title: "Example Movie"
     *                   year: 2024
     *                   type: movie
     *                   source: plex
     *                   posterUrl: "/image?url=https%3A%2F%2Fexample.com%2Fposter.jpg"
     */
    router.get(
        '/api/admin/media/search',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            const q = (req.query.q || '').toString().trim();
            const type = (req.query.type || '').toString().trim().toLowerCase(); // movie|series|all
            const source = (req.query.source || '').toString().trim().toLowerCase(); // plex|jellyfin|romm|any
            const limitRaw = Number(req.query.limit);
            const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(50, limitRaw)) : 25;

            if (!q || q.length < 2) {
                return res.json({ results: [] });
            }

            const cacheEntry = getPlaylistCache?.();
            const items = Array.isArray(cacheEntry?.cache) ? cacheEntry.cache : [];
            const qLower = q.toLowerCase();

            function inferSource(item) {
                const s = (item?.source || item?.serverType || '').toString().toLowerCase();
                if (s === 'plex' || s === 'jellyfin' || s === 'romm') return s;
                const k = (item?.key || '').toString().toLowerCase();
                if (k.startsWith('plex-')) return 'plex';
                if (k.startsWith('jellyfin_')) return 'jellyfin';
                if (k.startsWith('romm_')) return 'romm';
                return s || 'unknown';
            }

            function inferType(item) {
                const t = (item?.type || item?.mediaType || item?.itemType || '').toString();
                const tl = t.toLowerCase();
                if (!tl) return '';
                if (tl === 'movie') return 'movie';
                if (tl === 'show' || tl === 'series' || tl === 'tv') return 'series';
                return tl;
            }

            const results = [];
            const seenKeys = new Set();
            for (const item of items) {
                const title = (item?.title || item?.name || '').toString();
                if (!title) continue;

                const sourceName = inferSource(item);
                if (source && source !== 'any' && sourceName !== source) continue;

                const itemType = inferType(item);
                if (type && type !== 'all') {
                    if (type === 'movie' && itemType !== 'movie') continue;
                    if (type === 'series' && itemType !== 'series') continue;
                }

                if (title.toLowerCase().includes(qLower)) {
                    const key = (item?.key || '').toString();
                    if (key) {
                        if (seenKeys.has(key)) continue;
                        seenKeys.add(key);
                    }
                    results.push({
                        key: item?.key,
                        title,
                        year: item?.year || item?.releaseYear || null,
                        type: itemType || null,
                        source: sourceName,
                        posterUrl: item?.posterUrl || item?.poster_path || null,
                        backdropUrl: item?.backdropUrl || item?.backdrop_path || null,
                    });
                    if (results.length >= limit) break;
                }
            }

            // Deep-search enabled servers for better UX (e.g. pin poster needs full library search).
            // We keep the playlist-cache results first for quick relevance.
            if (results.length < limit) {
                const remaining = limit - results.length;
                const currentConfig =
                    (await (typeof readConfig === 'function' ? readConfig() : null)) ||
                    config ||
                    {};
                const mediaServers = Array.isArray(currentConfig.mediaServers)
                    ? currentConfig.mediaServers
                    : [];

                const wantPlex = !source || source === 'any' || source === 'plex';
                const wantJellyfin = !source || source === 'any' || source === 'jellyfin';
                const wantRomm = !source || source === 'any' || source === 'romm';

                const wantMovie = !type || type === 'all' || type === 'movie';
                const wantSeries = !type || type === 'all' || type === 'series';

                if (wantRomm && results.length < limit) {
                    try {
                        const { shuffleArray } = require('../utils/array-utils');
                        const RommSource = require('../sources/romm');
                        const rommServers = mediaServers.filter(
                            s => s && s.type === 'romm' && s.enabled === true
                        );
                        const wanted = Math.max(
                            10,
                            Math.min(50, Math.max(1, limit - results.length) * 3)
                        );
                        let added = 0;

                        for (const serverConfig of rommServers) {
                            if (results.length >= limit) break;
                            if (added >= wanted) break;
                            try {
                                const rommSource = new RommSource(
                                    serverConfig,
                                    shuffleArray,
                                    isDebug
                                );
                                const client = await rommSource.getClient();

                                const selectedPlatforms = Array.isArray(
                                    serverConfig.selectedPlatforms
                                )
                                    ? serverConfig.selectedPlatforms
                                    : [];

                                const answers = await Promise.allSettled(
                                    (selectedPlatforms.length ? selectedPlatforms : [null]).map(
                                        platform =>
                                            client.getRoms({
                                                ...(platform && { platform_id: platform }),
                                                search_term: q,
                                                limit: Math.min(50, wanted),
                                                offset: 0,
                                            })
                                    )
                                );

                                for (const answer of answers) {
                                    if (results.length >= limit) break;
                                    if (added >= wanted) break;
                                    if (answer.status === 'rejected') {
                                        logger.warn(
                                            `[Media Search] RomM search failed: ${answer.reason?.message}`
                                        );
                                        continue;
                                    }
                                    const payload = answer.value;
                                    const roms = Array.isArray(payload?.items)
                                        ? payload.items
                                        : Array.isArray(payload?.results)
                                          ? payload.results
                                          : Array.isArray(payload)
                                            ? payload
                                            : [];
                                    for (const rom of roms) {
                                        if (results.length >= limit) break;
                                        if (added >= wanted) break;
                                        const romId = rom?.id;
                                        if (!romId) continue;
                                        const key = `romm_${serverConfig.name}_${romId}`;
                                        if (seenKeys.has(key)) continue;
                                        seenKeys.add(key);
                                        const title = (
                                            rom?.name ||
                                            rom?.fs_name_no_ext ||
                                            ''
                                        ).toString();
                                        if (!title) continue;
                                        const cover = RommSource.coverUrl(rom, serverConfig.name);
                                        const posterUrl = /^https?:/.test(cover || '')
                                            ? `/image?url=${encodeURIComponent(cover)}`
                                            : cover;
                                        const platform =
                                            rom?.platform_custom_name ||
                                            rom?.platform_name ||
                                            rom?.platform_display_name ||
                                            rom?.platform?.name ||
                                            rom?.platform?.short_name ||
                                            null;
                                        const y = (() => {
                                            const frdRaw = rom?.metadatum?.first_release_date;
                                            const frd =
                                                typeof frdRaw === 'string'
                                                    ? Number(frdRaw)
                                                    : frdRaw;
                                            if (!Number.isFinite(frd) || frd <= 0) return null;

                                            const ms = frd > 1e11 ? frd : frd * 1000;
                                            const yr = new Date(ms).getUTCFullYear();
                                            return Number.isFinite(yr) ? yr : null;
                                        })();

                                        results.push({
                                            key,
                                            title,
                                            year: Number.isFinite(Number(y)) ? Number(y) : null,
                                            type: 'game',
                                            source: 'romm',
                                            posterUrl,
                                            platform: platform ? String(platform) : null,
                                        });
                                        added++;
                                    }
                                }
                            } catch (_) {
                                // Ignore this RomM server
                            }
                        }
                    } catch (_) {
                        // Best-effort: ignore RomM search failures
                    }
                }

                if (wantPlex) {
                    const plexServers = mediaServers.filter(
                        s => s && s.type === 'plex' && s.enabled === true
                    );

                    for (const serverConfig of plexServers) {
                        if (results.length >= limit) break;
                        try {
                            const plex = await getPlexClient(serverConfig);
                            const targetSize = Math.max(10, Math.min(50, remaining * 3));
                            const qEnc = encodeURIComponent(q);

                            const plexItems = [];

                            const addFromResponse = resp => {
                                const container = resp?.MediaContainer || {};
                                const hubs = Array.isArray(container.Hub) ? container.Hub : [];
                                const direct = Array.isArray(container.Metadata)
                                    ? container.Metadata
                                    : [];

                                for (const h of hubs) {
                                    const metas = Array.isArray(h?.Metadata) ? h.Metadata : [];
                                    plexItems.push(...metas);
                                }
                                plexItems.push(...direct);
                            };

                            // Prefer /search which is typically more complete than /hubs/search.
                            try {
                                const resp = await plex.query(
                                    `/search?query=${qEnc}&X-Plex-Container-Start=0&X-Plex-Container-Size=${targetSize}`
                                );
                                addFromResponse(resp);
                            } catch (_) {
                                /* fallback below */
                            }

                            // Fallback/augment with hubs/search for servers that restrict /search.
                            try {
                                const resp = await plex.query(
                                    `/hubs/search?query=${qEnc}&X-Plex-Container-Start=0&X-Plex-Container-Size=${targetSize}`
                                );
                                addFromResponse(resp);
                            } catch (_) {
                                /* ignore */
                            }

                            for (const meta of plexItems) {
                                if (results.length >= limit) break;

                                const tl = (meta?.type || '').toString().toLowerCase();
                                const mappedType =
                                    tl === 'movie'
                                        ? 'movie'
                                        : tl === 'show' || tl === 'series' || tl === 'tv'
                                          ? 'series'
                                          : '';
                                if (!mappedType) continue;
                                if (mappedType === 'movie' && !wantMovie) continue;
                                if (mappedType === 'series' && !wantSeries) continue;

                                let ratingKeyStr = meta?.ratingKey ? String(meta.ratingKey) : '';
                                if (!ratingKeyStr) {
                                    const keyPath = meta?.key ? String(meta.key) : '';
                                    const m = keyPath.match(/(\d+)(?:\/?$)/);
                                    if (m) ratingKeyStr = m[1];
                                }
                                if (!ratingKeyStr || !/^\d+$/.test(ratingKeyStr)) continue;

                                const compositeKey = `plex-${serverConfig.name}-${ratingKeyStr}`;
                                if (seenKeys.has(compositeKey)) continue;
                                seenKeys.add(compositeKey);

                                const titleStr = (meta?.title || '').toString().trim();
                                if (!titleStr) continue;

                                const thumb = meta?.thumb ? String(meta.thumb) : '';
                                const art = meta?.art ? String(meta.art) : '';

                                results.push({
                                    key: compositeKey,
                                    title: titleStr,
                                    year: meta?.year || null,
                                    type: mappedType,
                                    source: 'plex',
                                    posterUrl: thumb
                                        ? `/image?server=${encodeURIComponent(serverConfig.name)}&path=${encodeURIComponent(thumb)}`
                                        : null,
                                    backdropUrl: art
                                        ? `/image?server=${encodeURIComponent(serverConfig.name)}&path=${encodeURIComponent(art)}`
                                        : null,
                                });
                            }
                        } catch (e) {
                            logger.warn('[Admin Search] Plex search failed', {
                                server: serverConfig?.name,
                                error: e?.message || String(e),
                            });
                        }
                    }
                }

                if (wantJellyfin && results.length < limit) {
                    const jfServers = mediaServers.filter(
                        s => s && s.type === 'jellyfin' && s.enabled === true
                    );

                    for (const serverConfig of jfServers) {
                        if (results.length >= limit) break;
                        try {
                            const client = await getJellyfinClient(serverConfig);
                            const include = [];
                            if (wantMovie) include.push('Movie');
                            if (wantSeries) include.push('Series');
                            if (include.length === 0) include.push('Movie', 'Series');

                            const jfItems = await client.searchItems(q, include);
                            for (const item of jfItems) {
                                if (results.length >= limit) break;
                                const id = item?.Id ? String(item.Id) : '';
                                const name = (item?.Name || '').toString().trim();
                                if (!id || !name) continue;

                                const compositeKey = `jellyfin_${serverConfig.name}_${id}`;
                                if (seenKeys.has(compositeKey)) continue;
                                seenKeys.add(compositeKey);

                                const mappedType =
                                    item?.Type === 'Movie'
                                        ? 'movie'
                                        : item?.Type === 'Series'
                                          ? 'series'
                                          : '';
                                if (!mappedType) continue;
                                if (mappedType === 'movie' && !wantMovie) continue;
                                if (mappedType === 'series' && !wantSeries) continue;

                                // Through the server name: the API key stays on the server
                                const imageUrl = (type, tag) =>
                                    jellyfinImageUrl(serverConfig, client, id, type, { tag });
                                const primaryTag = item?.ImageTags?.Primary;
                                const backdropTag =
                                    item?.BackdropImageTags?.[0] || item?.ImageTags?.Backdrop;
                                const posterUrl = primaryTag
                                    ? imageUrl('Primary', primaryTag)
                                    : null;
                                const backdropUrl = backdropTag
                                    ? imageUrl('Backdrop', backdropTag)
                                    : null;

                                results.push({
                                    key: compositeKey,
                                    title: name,
                                    year: item?.ProductionYear || null,
                                    type: mappedType,
                                    source: 'jellyfin',
                                    posterUrl,
                                    backdropUrl,
                                });
                            }
                        } catch (e) {
                            logger.warn('[Admin Search] Jellyfin search failed', {
                                server: serverConfig?.name,
                                error: e?.message || String(e),
                            });
                        }
                    }
                }
            }

            res.json({ results });
        })
    );

    // Admin utility: fetch extra item details for search results (Plex/Jellyfin).
    /**
     * @swagger
     * /api/admin/media/details:
     *   get:
     *     summary: Get details for a media search result
     *     description: Returns extra details for one Plex or Jellyfin item. Details is null when the item cannot be found.
     *     tags: ['Admin']
     *     security:
     *       - sessionAuth: []
     *     parameters:
     *       - in: query
     *         name: key
     *         required: true
     *         schema:
     *           type: string
     *           maxLength: 512
     *         description: Media key from the search results
     *     responses:
     *       200:
     *         description: Item details, or null
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 details:
     *                   type: object
     *                   nullable: true
     *                   properties:
     *                     key:
     *                       type: string
     *                     title:
     *                       type: string
     *                       nullable: true
     *                     cast:
     *                       type: array
     *                       items:
     *                         type: string
     *                     director:
     *                       type: string
     *                       nullable: true
     *                     creator:
     *                       type: string
     *                       nullable: true
     */
    router.get(
        '/api/admin/media/details',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            const key = (req.query.key || '').toString().trim();
            if (!key) return res.json({ details: null });
            if (key.length > 512) {
                // @ts-ignore - ApiError is constructable
                throw new ApiError(400, 'Invalid key');
            }

            const currentConfig =
                (await (typeof readConfig === 'function' ? readConfig() : null)) || config || {};

            const mediaServers = Array.isArray(currentConfig.mediaServers)
                ? currentConfig.mediaServers
                : [];

            // Plex details
            // Composite key: plex-ServerName-12345 (server name may contain hyphens)
            if (key.startsWith('plex-')) {
                const parts = key.split('-');
                if (parts.length >= 3) {
                    const ratingKey = parts[parts.length - 1];
                    const serverName = parts.slice(1, -1).join('-');
                    const serverConfig = mediaServers.find(
                        s =>
                            s &&
                            s.type === 'plex' &&
                            s.enabled === true &&
                            String(s.name) === serverName
                    );
                    if (serverConfig && ratingKey && /^\d+$/.test(String(ratingKey))) {
                        try {
                            const plex = await getPlexClient(serverConfig);
                            const metaResp = await plex.query(
                                `/library/metadata/${encodeURIComponent(String(ratingKey))}`
                            );
                            const meta = metaResp?.MediaContainer?.Metadata?.[0] || null;
                            if (!meta) return res.json({ details: null });

                            const cast = Array.isArray(meta?.Role)
                                ? meta.Role.map(r => (r?.tag || r?.name || '').toString().trim())
                                      .filter(Boolean)
                                      .slice(0, 3)
                                : [];
                            const director = Array.isArray(meta?.Director)
                                ? (meta.Director[0]?.tag || meta.Director[0]?.name || '')
                                      .toString()
                                      .trim() || null
                                : null;

                            return res.json({
                                details: {
                                    key,
                                    title: meta.title || null,
                                    cast,
                                    director,
                                    creator: null,
                                },
                            });
                        } catch (e) {
                            logger.debug('[Admin Media Details] Plex lookup failed', {
                                key,
                                server: serverName,
                                ratingKey,
                                error: e?.message || String(e),
                            });
                            return res.json({ details: null });
                        }
                    }
                }
                return res.json({ details: null });
            }

            // Jellyfin details
            // Composite key: jellyfin_<ServerName>_<ItemId> (or jellyfin_<ItemId>)
            if (key.startsWith('jellyfin_')) {
                const parts = key.split('_');
                if (parts.length >= 2) {
                    const itemId = parts[parts.length - 1];
                    const serverName = parts.length >= 3 ? parts.slice(1, -1).join('_') : '';
                    const serverConfig = serverName
                        ? mediaServers.find(
                              s =>
                                  s &&
                                  s.type === 'jellyfin' &&
                                  s.enabled === true &&
                                  String(s.name) === serverName
                          )
                        : mediaServers.find(s => s && s.type === 'jellyfin' && s.enabled === true);

                    if (serverConfig && itemId) {
                        try {
                            const client = await getJellyfinClient(serverConfig);
                            // Best-effort: request People via /Items (works across Jellyfin/Emby versions)
                            const resp = await client.http.get('/Items', {
                                params: {
                                    Ids: itemId,
                                    Fields: 'People',
                                    IncludeItemTypes: 'Movie,Series',
                                    Recursive: true,
                                },
                            });
                            const item = resp?.data?.Items?.[0] || null;
                            const people = Array.isArray(item?.People) ? item.People : [];

                            const roleOf = p => (p?.Type || p?.Role || '').toString().toLowerCase();
                            const nameOf = p => (p?.Name || p?.name || '').toString().trim();

                            const cast = people
                                .filter(p => roleOf(p) === 'actor')
                                .map(nameOf)
                                .filter(Boolean)
                                .slice(0, 3);

                            const directorPerson = people.find(p => roleOf(p) === 'director');
                            const director = directorPerson ? nameOf(directorPerson) || null : null;

                            const creatorPerson = people.find(p => roleOf(p) === 'creator');
                            const creator = creatorPerson ? nameOf(creatorPerson) || null : null;

                            return res.json({
                                details: {
                                    key,
                                    title: item?.Name || null,
                                    cast,
                                    director,
                                    creator,
                                },
                            });
                        } catch (e) {
                            logger.debug('[Admin Media Details] Jellyfin lookup failed', {
                                key,
                                server: serverConfig?.name,
                                itemId,
                                error: e?.message || String(e),
                            });
                            return res.json({ details: null });
                        }
                    }
                }
                return res.json({ details: null });
            }

            // Other sources, such as files of your own: what the playlist knows
            const listed = getPlaylistCache?.()?.cache?.find(
                it => String(it?.key || it?.id || '') === key
            );
            return res.json({
                details: listed
                    ? { key, title: listed.title || null, cast: [], director: null, creator: null }
                    : null,
            });
        })
    );

    // Public utilities
    // Lookup a single item in the current playlist cache by exact key.

    /**
     * @swagger
     * /api/media/lookup:
     *   get:
     *     summary: Lookup media item by key
     *     description: Looks up a single media item by exact key from the current playlist cache, with a best-effort upstream fallback.
     *     tags: ['Public API']
     *     security: []
     *     parameters:
     *       - in: query
     *         name: key
     *         schema:
     *           type: string
     *         required: true
     *         description: Composite media key (e.g. plex-ServerName-12345 or jellyfin_ServerName_ItemId), or own-poster:name.jpg for a picture you added
     *     responses:
     *       200:
     *         description: Lookup result
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 result:
     *                   nullable: true
     *                   oneOf:
     *                     - type: object
     *                     - type: 'null'
     *             example:
     *               result:
     *                 key: plex-MyPlex-12345
     *                 title: "Example Movie"
     *                 year: 2024
     *                 type: movie
     */
    router.get(
        '/api/media/lookup',
        asyncHandler(async (req, res) => {
            const key = (req.query.key || '').toString().trim();
            if (!key) return res.json({ result: null });
            if (key.length > 512) {
                // @ts-ignore - ApiError is constructable
                throw new ApiError(400, 'Invalid key');
            }

            // A picture that somebody added, which hangs on a screen like a film
            const own = await findOwnPoster(config, key);
            if (own !== undefined) return res.json({ result: own });

            const cacheEntry = getPlaylistCache?.();
            const items = Array.isArray(cacheEntry?.cache) ? cacheEntry.cache : [];
            const found = items.find(it => String(it?.key || it?.id || '') === key) || null;

            if (!found) {
                if (!(await mayRead(req, key))) return res.json({ result: null });
                // Fallback: resolve by key directly from upstream server.
                // This enables pinning items that are not currently in the playlist cache.
                const currentConfig =
                    (await (typeof readConfig === 'function' ? readConfig() : null)) ||
                    config ||
                    {};
                const mediaServers = Array.isArray(currentConfig.mediaServers)
                    ? currentConfig.mediaServers
                    : [];

                // Plex composite key: plex-ServerName-12345 (server name may contain hyphens)
                if (key.startsWith('plex-')) {
                    const parts = key.split('-');
                    if (parts.length >= 3) {
                        const ratingKey = parts[parts.length - 1];
                        const serverName = parts.slice(1, -1).join('-');

                        const serverConfig = mediaServers.find(
                            s =>
                                s &&
                                s.type === 'plex' &&
                                s.enabled === true &&
                                String(s.name) === serverName
                        );

                        if (serverConfig && ratingKey && /^\d+$/.test(String(ratingKey))) {
                            try {
                                const plex = await getPlexClient(serverConfig);
                                const metaResp = await plex.query(
                                    `/library/metadata/${encodeURIComponent(String(ratingKey))}`
                                );
                                const meta = metaResp?.MediaContainer?.Metadata?.[0] || null;
                                if (meta) {
                                    const processed =
                                        (await processPlexItem(meta, serverConfig, plex)) || null;
                                    if (processed) {
                                        processed.key = key;
                                        return res.json({ result: processed });
                                    }
                                }
                            } catch (e) {
                                logger.warn('[Media Lookup] Plex fallback failed', {
                                    server: serverName,
                                    ratingKey,
                                    error: e?.message || String(e),
                                });
                            }
                        }
                    }
                }

                // Jellyfin composite key: jellyfin_<ServerName>_<ItemId> or jellyfin_<ItemId>
                if (key.startsWith('jellyfin_')) {
                    const parts = key.split('_');
                    if (parts.length >= 2) {
                        const itemId = parts[parts.length - 1];
                        const serverName = parts.length >= 3 ? parts.slice(1, -1).join('_') : '';

                        const serverConfig = serverName
                            ? mediaServers.find(
                                  s =>
                                      s &&
                                      s.type === 'jellyfin' &&
                                      s.enabled === true &&
                                      String(s.name) === serverName
                              )
                            : mediaServers.find(
                                  s => s && s.type === 'jellyfin' && s.enabled === true
                              );

                        if (serverConfig && itemId) {
                            try {
                                const client = await getJellyfinClient(serverConfig);
                                const resp = await client.http.get('/Items', {
                                    params: {
                                        Ids: itemId,
                                        Fields: ITEM_FIELDS.join(','),
                                        IncludeItemTypes: 'Movie,Series',
                                        Recursive: true,
                                    },
                                });
                                const item = resp?.data?.Items?.[0] || null;
                                if (item) {
                                    const processed =
                                        (await processJellyfinItem(item, serverConfig, client)) ||
                                        null;
                                    if (processed) {
                                        processed.key = key;
                                        return res.json({ result: processed });
                                    }
                                }
                            } catch (e) {
                                logger.warn('[Media Lookup] Jellyfin fallback failed', {
                                    server: serverConfig?.name,
                                    itemId,
                                    error: e?.message || String(e),
                                });
                            }
                        }
                    }
                }

                return res.json({ result: null });
            }

            res.json({
                result: {
                    ...found,
                    title: found.title || found.name || '',
                    year: found.year || found.releaseYear || null,
                    type: found.type || found.mediaType || found.itemType || null,
                    source: sourceOf(found),
                    posterUrl: found.posterUrl || found.poster_path || null,
                    backgroundUrl:
                        found.backgroundUrl || found.backdropUrl || found.backdrop_path || null,
                    backdropUrl:
                        found.backdropUrl || found.backgroundUrl || found.backdrop_path || null,
                },
            });
        })
    );

    /**
     * @swagger
     * /get-media:
     *   get:
     *     summary: Retrieve media playlist (legacy)
     *     description: |
     *       **Legacy endpoint** - Use `/api/v1/media` instead.
     *
     *       Returns the aggregated playlist from all configured media sources.
     *       This endpoint is maintained for backwards compatibility.
     *     x-internal: true
     *     tags: ['Legacy API']
     *     x-codeSamples:
     *       - lang: 'curl'
     *         label: 'cURL'
     *         source: |
     *           curl http://localhost:4000/get-media
     *       - lang: 'JavaScript'
     *         label: 'JavaScript (fetch)'
     *         source: |
     *           fetch('http://localhost:4000/get-media')
     *             .then(response => response.json())
     *             .then(data => console.log(data));
     *       - lang: 'Python'
     *         label: 'Python (requests)'
     *         source: |
     *           import requests
     *           response = requests.get('http://localhost:4000/get-media')
     *           media = response.json()
     *     parameters:
     *       - in: query
     *         name: source
     *         schema:
     *           type: string
     *           enum: [plex, jellyfin, local]
     *         description: Optional source filter to return only items from a specific provider (romm not included in regular playlist)
     *       - in: query
     *         name: nocache
     *         schema:
     *           type: string
     *           enum: ['1']
     *         description: Set to '1' to bypass cache (admin use)
     *       - in: query
     *         name: musicMode
     *         schema:
     *           type: string
     *           enum: ['1', 'true']
     *         description: 'Set to "1" or "true" to return music albums instead of movies/TV shows. Requires wallartMode.musicMode.enabled=true in config. Returns items with type="music" containing album metadata (artist, album, genres, etc.)'
     *       - in: query
     *         name: gamesOnly
     *         schema:
     *           type: string
     *           enum: ['1', 'true']
     *         description: 'Set to "1" or "true" to return game covers from RomM. Requires wallartMode.gamesOnly=true in config. Returns items with type="game" containing game metadata (platform, etc.)'
     *       - in: query
     *         name: count
     *         schema:
     *           type: integer
     *           minimum: 1
     *           maximum: 1000
     *         description: Number of items to return (used with musicMode and gamesOnly)
     *       - in: query
     *         name: titles
     *         schema:
     *           type: string
     *           enum: [coming, library]
     *         description: 'coming returns only titles that are on their way (Radarr, Sonarr and Lidarr), library only what is there already. Without it both.'
     *       - in: query
     *         name: includeExtras
     *         schema:
     *           type: boolean
     *         description: When true, enriches items with trailers and theme music URLs (Plex/Jellyfin only). Note that this adds latency to the request as it fetches additional metadata per item.
     *       - in: query
     *         name: full
     *         schema:
     *           type: string
     *           enum: ['1', 'true']
     *         description: >
     *           Return every field that is known. Without it the items hold what the display pages
     *           use: no subtitles, reviews, chapters, crew details or extra artwork, and at most
     *           20 cast members with name, role and thumbUrl.
     *       - in: query
     *         name: sample
     *         schema:
     *           type: integer
     *           minimum: 1
     *           maximum: 2000
     *         description: >
     *           For a screen: at most this many titles, chosen at random, each with only what a
     *           screen shows. Without it the whole playlist comes.
     *       - in: query
     *         name: wall
     *         schema:
     *           type: string
     *           enum: ['1']
     *         description: >
     *           For a wall of many films: each title with only its pictures, year, genres, length,
     *           rating, tagline, two directors and six actors, as names.
     *       - in: query
     *         name: faces
     *         schema:
     *           type: string
     *           enum: ['1', 'true']
     *         description: With sample, also the roles and the portraits of the first of the cast.
     *       - in: query
     *         name: day
     *         schema:
     *           type: string
     *           pattern: '^\d{2}-\d{2}$'
     *           example: '12-31'
     *         description: With sample, the titles that came out on this month and day are always among them.
     *       - in: query
     *         name: albums
     *         schema:
     *           type: string
     *           enum: ['1']
     *         description: Also albums that are on their way (Lidarr), which Cinema always gets. Others have to ask, because a cover is square.
     *       - in: query
     *         name: mode
     *         schema:
     *           type: string
     *           enum: [cinema]
     *         description: When set to "cinema", includes cinema-only items (e.g., Local Directory motion posterpacks). Other modes will not receive those items.
     *     responses:
     *       200:
     *         description: Playlist of media items. When includeExtras=true, items include extras array with trailers, trailer object (first trailer for convenience), theme path, and themeUrl for streaming.
     *         content:
     *           application/json:
     *             schema:
     *               type: array
     *               items:
     *                 $ref: '#/components/schemas/MediaItem'
     *       202:
     *         description: Playlist is being built. Client should retry in a few seconds.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 status:
     *                   type: string
     *                   example: building
     *                 message:
     *                   type: string
     *                 retryIn:
     *                   type: number
     *                   description: Suggested retry delay in milliseconds
     *       400:
     *         description: Invalid request parameters
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/StandardErrorResponse'
     *             example:
     *               error: 'Invalid request parameters'
     *               message: 'The count parameter must be between 1 and 1000'
     *               statusCode: 400
     *       500:
     *         description: Internal server error
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/StandardErrorResponse'
     *             example:
     *               error: 'Internal server error'
     *               message: 'Failed to fetch media from configured sources'
     *               statusCode: 500
     *       503:
     *         description: Service unavailable. Playlist fetch failed.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/ApiMessage'
     */
    router.get(
        '/get-media',
        // @ts-ignore - Express router overload issue with validation middleware
        validateGetMediaQuery,
        // CRITICAL: Games mode middleware MUST run BEFORE cache middleware
        // Otherwise cache will return cached movies instead of fetching games
        asyncHandler(async (req, res, next) => {
            const wallartMode = config?.wallartMode || {};

            // Lazy-load PlexSource once for all modes that need it
            let PlexSource = null;
            const getPlexSource = () => {
                if (!PlexSource) PlexSource = require('../sources/plex');
                return PlexSource;
            };

            const isGamesOnlyEnabled = wallartMode.gamesOnly === true;
            const isGamesOnlyRequest =
                req.query?.gamesOnly === '1' ||
                req.query?.gamesOnly === 'true' ||
                req.query?.gamesOnly === true;

            // Only log when games mode is active or explicitly requested (avoid log spam)
            if (isGamesOnlyEnabled || isGamesOnlyRequest) {
                logger.info('[Games Mode Middleware]', {
                    gamesOnlyParam: req.query?.gamesOnly,
                    isGamesOnlyEnabled,
                    isGamesOnlyRequest,
                    willBypassCache: isGamesOnlyRequest,
                });
            }

            // Displays ask for games when their own settings say so, also when the general setting is off
            if (isGamesOnlyRequest) {
                // Games mode active - fetch games directly, bypass cache
                try {
                    const RommSource = require('../sources/romm');
                    const rommServer = (config.mediaServers || []).find(
                        s => s.enabled && s.type === 'romm'
                    );

                    if (!rommServer) {
                        logger.warn('Games mode requested but no RomM server configured');
                        return res.json([]);
                    }

                    const platforms = rommServer.selectedPlatforms || [];
                    const rommSource = new RommSource(rommServer, shuffleArray, isDebug);
                    // Default to fetching all games (2000 max) instead of just 100
                    const count = parseInt(req.query?.count, 10) || 2000;
                    const ROMM_GAMES_LIMIT = 2000;

                    logger.info(
                        `[Games Mode] Fetching up to ${count} games from platforms: ${platforms.join(', ') || '(all)'}`
                    );

                    const { value: games } = await gameAnswers.get(
                        [rommServer.url, platforms, rommServer.filters],
                        async (/** @type {any[]} */ before = []) => {
                            const fetched = await rommSource
                                .fetchMedia(platforms, 'game', ROMM_GAMES_LIMIT)
                                .catch(error => {
                                    logger.warn(
                                        `[Games Mode] RomM is not available: ${error.message}`
                                    );
                                    return [];
                                });
                            const failed = rommSource.metrics?.errorCount > 0;
                            // While RomM is down, or one platform of it, keep the games it had
                            const received = new Set(fetched.map(game => game.key));
                            const all = fetched.concat(
                                failed ? before.filter(game => !received.has(game.key)) : []
                            );
                            // Also when RomM is down: not every display has to wait for that
                            return { value: all, keep: all.length > 0 || !failed };
                        }
                    );

                    // Also include locally generated RomM posterpacks (complete/romm-export and manual)
                    // so game mode rotation can use posterpack assets.
                    let localGamePacks = [];
                    try {
                        if (config.localDirectory?.enabled && localDirectorySource) {
                            const zipFiles =
                                await localDirectorySource.scanZipPosterpacks('poster');
                            const files = Array.isArray(zipFiles) ? zipFiles : [];

                            const slugify = s =>
                                String(s || '')
                                    .toLowerCase()
                                    .replace(/[^a-z0-9]+/g, '-')
                                    .replace(/^-+|-+$/g, '')
                                    .slice(0, 120);

                            const toLocalZipUrl = (file, entry) => {
                                // Build relative zip path against first matching root
                                let rel = file.path;
                                const bases = Array.isArray(localDirectorySource.rootPaths)
                                    ? localDirectorySource.rootPaths
                                    : [localDirectorySource.rootPath].filter(Boolean);
                                for (const base of bases) {
                                    const candidate = require('path').relative(base, file.path);
                                    if (!candidate.startsWith('..')) {
                                        rel = candidate;
                                        break;
                                    }
                                }
                                const relUrlPath = String(rel).replace(/\\/g, '/');
                                const encodedZip = encodeURIComponent(relUrlPath);
                                return `/local-posterpack?zip=${encodedZip}&entry=${entry}`;
                            };

                            localGamePacks = files
                                .filter(f => f && String(f.extension || '').toLowerCase() === 'zip')
                                .filter(f => {
                                    const meta =
                                        f.zipMetadata && typeof f.zipMetadata === 'object'
                                            ? f.zipMetadata
                                            : null;
                                    const t = String(
                                        meta?.itemType || meta?.mediaType || meta?.type || ''
                                    ).toLowerCase();
                                    return t === 'game';
                                })
                                .map(f => {
                                    const meta =
                                        f.zipMetadata && typeof f.zipMetadata === 'object'
                                            ? f.zipMetadata
                                            : {};
                                    const title =
                                        meta.title ||
                                        meta.name ||
                                        meta.originalTitle ||
                                        require('path').parse(f.path).name;
                                    const year =
                                        meta.year || meta.releaseYear || meta.releasedYear || null;
                                    const key =
                                        meta.sourceId ||
                                        meta.key ||
                                        `local-game-zip-${slugify(title)}-${year || ''}`;
                                    const posterUrl = toLocalZipUrl(
                                        f,
                                        f.zipHas?.thumbnail ? 'thumbnail' : 'poster'
                                    );
                                    const thumbUrl = toLocalZipUrl(f, 'thumbnail');
                                    return {
                                        id: key,
                                        sourceId: key,
                                        key,
                                        title,
                                        year,
                                        type: 'game',
                                        source: 'local',
                                        platform: meta.platform || null,
                                        poster: posterUrl,
                                        posterUrl: posterUrl,
                                        thumbnailUrl: f.zipHas?.thumbnail ? thumbUrl : posterUrl,
                                        backgroundUrl: f.zipHas?.background
                                            ? toLocalZipUrl(f, 'background')
                                            : null,
                                        metadata: meta,
                                    };
                                });
                        }
                    } catch (e) {
                        logger.debug(
                            '[Games Mode] Local RomM posterpacks scan failed (ignored):',
                            e?.message || e
                        );
                    }

                    const merged = (() => {
                        const byKey = new Map();
                        for (const it of Array.isArray(games) ? games : []) {
                            const k = it?.key != null ? String(it.key) : '';
                            if (k) byKey.set(k, it);
                        }
                        // Prefer local posterpack assets over remote items when keys collide.
                        for (const it of Array.isArray(localGamePacks) ? localGamePacks : []) {
                            const k = it?.key != null ? String(it.key) : '';
                            if (k) byKey.set(k, it);
                        }
                        return Array.from(byKey.values());
                    })();

                    const finalItems = shuffleArray(merged).slice(
                        0,
                        Math.min(count, ROMM_GAMES_LIMIT)
                    );

                    logger.info(
                        `[Games Mode] Returning ${finalItems.length} games (remote=${games.length}, localPosterPacks=${localGamePacks.length})`
                    );
                    return res.json(finalItems);
                } catch (err) {
                    logger.error(`[Games Mode] Failed to fetch games: ${err.message}`, {
                        error: err.stack,
                    });
                    return res.json([]);
                }
            }

            // Check if music mode is requested
            const musicMode = wallartMode.musicMode || {};
            const isMusicModeRequest = isYes(req.query?.musicMode);

            // If music mode is active, fetch and return music albums instead (bypass regular cache)
            if (isMusicModeRequest) {
                try {
                    // Find enabled Plex server
                    const PlexSourceClass = getPlexSource();
                    const plexServer = (config.mediaServers || []).find(
                        s => s.enabled && s.type === 'plex'
                    );

                    if (!plexServer) {
                        noteMissingPlex('Music mode');
                        return res.json([]);
                    }

                    // Get music library names from server config.
                    // UX rule: if none configured, treat as "all music libraries".
                    const musicLibraries = plexServer.musicLibraryNames || [];

                    // Get music filters from server config
                    const musicFilters = plexServer.musicFilters || {};

                    // Initialize Plex source with all required dependencies
                    const plexSource = new PlexSourceClass(
                        plexServer,
                        getPlexClient,
                        processPlexItem,
                        getPlexLibraries,
                        shuffleArray,
                        config.rottenTomatoesMinimumScore || 0,
                        isDebug
                    );

                    // Fetch music albums (default to 50, can be overridden by query param)
                    const count = parseInt(req.query?.count, 10) || 50;

                    const settings = musicSettings(musicFilters, musicMode);
                    const { value: albums } = await albumAnswers.get(
                        [plexServer, settings, albumsFor(count)],
                        async (/** @type {any[]} */ before = []) => {
                            logger.info(
                                `[Music Mode] Fetching albums from libraries: ${musicLibraries.length ? musicLibraries.join(', ') : '(all)'}`
                            );
                            const found = await plexSource.fetchMusic(
                                musicLibraries,
                                albumsFor(count),
                                settings
                            );
                            const failed = plexSource.metrics?.errorCount > 0;
                            return {
                                value: found.length || !failed ? found : before,
                                keep: found.length > 0 || !failed,
                            };
                        }
                    );
                    const musicAlbums = albums.slice(0, count);

                    logger.info(`[Music Mode] Returning ${musicAlbums.length} music albums`);

                    // Albums that are on their way come last, as in the list of Lidarr
                    const coming = (getPlaylistCache()?.cache || []).filter(isComingAlbum);
                    return res.json([...musicAlbums, ...coming]);
                } catch (err) {
                    logger.error(`[Music Mode] Failed to fetch music albums: ${err.message}`, {
                        error: err.stack,
                    });
                    // Return empty array on error
                    return res.json([]);
                }
            }

            // Check if film cards mode is requested
            const isFilmCardsModeRequest = isYes(req.query?.filmCards);

            // If film cards mode is active, fetch more items directly from source (bypass 300-item cache)
            if (isFilmCardsModeRequest) {
                try {
                    const answer = await plexFilms();
                    // Other sources: group the films of the playlist
                    if (!answer) return next();
                    const { value: films, age } = answer;
                    const count = parseInt(req.query?.count, 10) || 1000;
                    // Plex is down, or nothing passes the filters
                    if (!films.length) return next();

                    res.set('X-Cache', age === null ? 'MISS' : 'HIT');
                    if (age !== null) res.set('X-Cache-Age', `${Math.round(age / 1000)}s`);
                    return res.json(films.slice(0, count));
                } catch (err) {
                    logger.error(`[Film Cards Mode] Failed to fetch movies: ${err.message}`, {
                        error: err.stack,
                    });
                    return next();
                }
            }

            // Not special mode - continue to normal cache middleware
            next();
        }),
        apiCacheMiddleware.media,
        asyncHandler(async (req, res) => {
            // Helper: apply optional source filter to cached playlist
            const applySourceFilter = (items, src) => {
                if (!src || !Array.isArray(items)) return items;
                const norm = String(src).toLowerCase();
                return items.filter(it => {
                    const s = (it.source || it.serverType || '').toString().toLowerCase();
                    const key = (it.key || '').toString().toLowerCase();
                    if (norm === 'plex') return s === 'plex' || key.startsWith('plex-');
                    if (norm === 'jellyfin') return s === 'jellyfin' || key.startsWith('jellyfin_');
                    if (norm === 'romm') return s === 'romm' || key.startsWith('romm_');
                    if (norm === 'local') {
                        // Include local directory items
                        return s === 'local' || key.startsWith('local-');
                    }
                    return s === norm;
                });
            };
            // Skip caching if nocache param is present (for admin invalidation)
            if (req.query.nocache === '1') {
                res.setHeader('Cache-Control', 'no-store');
            }

            // NOTE: Music mode, Film Cards mode, and Games mode are all handled by middleware BEFORE cache
            // This handler only deals with cached playlist responses

            // If the cache is not null, it means the initial fetch has completed (even if it found no items).
            // An empty array is a valid state if no servers are configured or no media is found.
            const { cache: playlistCache } = getPlaylistCache();
            if (playlistCache !== null) {
                const itemCount = playlistCache.length;
                const userAgent = req.get('user-agent') || '';
                const isMobile = /Mobile|Android|iPhone|iPad/i.test(userAgent);

                if (isDebug) {
                    logger.debug(
                        `[Debug] Serving ${itemCount} items from cache to ${isMobile ? 'mobile' : 'desktop'} device.`
                    );

                    // Extra debug for mobile devices showing empty results
                    if (isMobile && itemCount === 0) {
                        logger.debug(
                            `[Debug] WARNING: Empty cache for mobile device. User-Agent: ${userAgent.substring(0, 100)}`
                        );
                        logger.debug(
                            `[Debug] Current config.mediaServers:`,
                            JSON.stringify(
                                config.mediaServers?.map(s => ({
                                    name: s.name,
                                    enabled: s.enabled,
                                    genreFilter: s.genreFilter,
                                    movieCount: s.movieCount,
                                    showCount: s.showCount,
                                })),
                                null,
                                2
                            )
                        );
                    }
                }

                // Apply optional filtering by source
                let filtered = applySourceFilter(playlistCache, req.query?.source);

                // Motion posterpacks are cinema-only (Local Directory feature).
                // Only return them when the client explicitly requests cinema mode.
                const mode = String(req.query?.mode || '').toLowerCase();
                if (mode !== 'cinema') {
                    filtered = filtered.filter(item => {
                        if (!item) return false;
                        if (item.motionPosterUrl || item.isMotionPoster) return false;
                        const t = String(item.type || '').toLowerCase();
                        return t !== 'motion';
                    });
                }

                // A square cover between posters: only where it stays whole
                if (mode !== 'cinema' && !isYes(req.query?.albums))
                    filtered = filtered.filter(item => !isComingAlbum(item));

                // Exclude games if requested (for screensaver/cinema modes)
                if (
                    req.query?.excludeGames === '1' ||
                    req.query?.excludeGames === 'true' ||
                    req.query?.excludeGames === true
                ) {
                    filtered = filtered.filter(item => {
                        const itemType = (item.type || '').toLowerCase();
                        const source = (item.source || item.serverType || '').toLowerCase();
                        // Filter out games (type=game or source=romm)
                        return itemType !== 'game' && source !== 'romm';
                    });
                }

                // What is on its way comes between the rest, unless one of the two is asked for
                if (req.query?.titles) {
                    const wantsComing = req.query.titles === 'coming';
                    filtered = filtered.filter(item => !!item.comingSoon === wantsComing);
                }

                if (req.query?.sample) {
                    // Films that came out on this day, on the screens that celebrate it
                    const { day } = req.query;
                    const isOfDay = item =>
                        !!day && String(item?.releaseDate || '').slice(4, 10) === `-${day}`;
                    filtered = pickSome(filtered, Number(req.query.sample), Math.random, isOfDay);
                }

                // Enrich items with extras if requested
                if (req.query?.includeExtras === true) {
                    filtered = await withExtras(
                        filtered,
                        config.mediaServers || [],
                        extrasAnswers,
                        logger
                    );
                }

                return res.json(filtered);
            }

            // Special case: If games mode is active and request excludes games,
            // return empty array instead of "building" status (no movies needed in games mode)
            // This check MUST come BEFORE isRefreshing() check
            const wallartModeCheck = config?.wallartMode || {};
            const isGamesOnlyActive = wallartModeCheck.gamesOnly === true;
            const isExcludingGames =
                req.query?.excludeGames === '1' ||
                req.query?.excludeGames === 'true' ||
                req.query?.excludeGames === true;

            if (isGamesOnlyActive && isExcludingGames) {
                logger.info(
                    '[Games Mode] Request excludes games while in games mode - returning empty array'
                );
                return res.json([]);
            }

            const isRefreshing = isPlaylistRefreshing();
            if (isRefreshing) {
                // The full cache is being built. Tell the client to wait and try again.
                // No need for stuck detection - the promise-based system in playlist-cache.js
                // handles deduplication and proper state cleanup automatically
                if (isDebug)
                    logger.debug('[Debug] Cache is empty but refreshing. Sending 202 Accepted.');
                // 202 Accepted is appropriate here: the request is accepted, but processing is not complete.
                return res.status(202).json({
                    status: 'building',
                    message: 'Playlist is being built. Please try again in a few seconds.',
                    retryIn: 2000, // Suggest a 2-second polling interval
                });
            }

            // If we get here, the cache is empty and we are not refreshing, which means the initial fetch failed.
            if (isDebug)
                logger.debug(
                    '[Debug] Cache is empty and not refreshing. Sending 503 Service Unavailable.'
                );
            return res.status(503).json({
                status: 'failed',
                error: 'Media playlist is currently unavailable. The initial fetch may have failed. Check server logs.',
            });
        })
    );

    const MAX_ARTISTS = 200;

    /** The albums of the first so many artists of every music library */
    function ofFirstArtists(albums, count) {
        /** @type {Map<string, Set<string>>} */
        const artists = new Map();
        return albums.filter(album => {
            const library = `${album.serverName}/${album.librarySectionID}`;
            if (!artists.has(library)) artists.set(library, new Set());
            const chosen = artists.get(library);
            const artist = String(album.artistId || album.artist);
            if (chosen.size < count) chosen.add(artist);
            return chosen.has(artist);
        });
    }

    async function readArtistAlbums(servers, artistCount) {
        const PlexSource = require('../sources/plex');
        const albums = await Promise.all(
            servers.map(async server => {
                const source = new PlexSource(
                    server,
                    getPlexClient,
                    processPlexItem,
                    getPlexLibraries,
                    shuffleArray,
                    0,
                    isDebug
                );
                try {
                    return await source.fetchArtistAlbums(artistCount);
                } catch (error) {
                    logger.error(
                        `[Music Artists] Error fetching from ${server.name}: ${error.message}`
                    );
                    return [];
                }
            })
        );
        return albums.flat();
    }

    /**
     * @swagger
     * /get-music-artists:
     *   get:
     *     summary: Get random artists with complete discographies
     *     description: Fetches N random artists and all their albums for artist-cards display mode
     *     tags: ['Public API']
     *     parameters:
     *       - in: query
     *         name: count
     *         schema:
     *           type: integer
     *           minimum: 1
     *           maximum: 200
     *           default: 50
     *         description: Number of random artists to fetch (1-200, default 50)
     *     responses:
     *       200:
     *         description: >
     *           Array of albums from random artists. Each has title, year, posterUrl, artist,
     *           artistPhoto and, when known, artistGenres and artistStyles. The same selection is
     *           returned for five minutes.
     */
    router.get(
        '/get-music-artists',
        asyncHandler(async (req, res) => {
            const artistCount = Math.min(
                MAX_ARTISTS,
                Math.max(1, parseInt(String(req.query.count), 10) || 50)
            );
            const servers = (Array.isArray(config.mediaServers) ? config.mediaServers : []).filter(
                s => s.type === 'plex' && s.enabled === true
            );
            if (servers.length === 0) return res.json([]);

            // Screens that ask at about the same time get the same artists
            const size = [1, 50].find(one => one >= artistCount) || MAX_ARTISTS;
            const { value: albums } = await artistAnswers.get([servers, size], async () => {
                const found = await readArtistAlbums(servers, size);
                return { value: found, keep: found.length > 0 };
            });
            res.json(size === artistCount ? albums : ofFirstArtists(albums, artistCount));
        })
    );

    /**
     * @swagger
     * /get-media-by-key/{key}:
     *   get:
     *     summary: Retrieve a single media item by key (legacy)
     *     description: |
     *       **Legacy endpoint** - Use `/api/v1/media/{key}` instead.
     *
     *       Fetches the full details for a specific media item.
     *       This endpoint is maintained for backwards compatibility.
     *     x-internal: true
     *     tags: ['Legacy API']
     *     parameters:
     *       - in: path
     *         name: key
     *         required: true
     *         schema:
     *           type: string
     *         description: The unique key of the media item (e.g., plex-MyPlex-12345).
     *     responses:
     *       200:
     *         description: The requested media item.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/MediaItem'
     *       400:
     *         description: Invalid key format
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/StandardErrorResponse'
     *             example:
     *               error: 'Invalid media key format'
     *               statusCode: 400
     *       404:
     *         description: Media item not found
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/StandardErrorResponse'
     *             example:
     *               error: 'Media item not found'
     *               message: 'No media item found with the specified key'
     *               statusCode: 404
     *       500:
     *         description: Internal server error
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/StandardErrorResponse'
     *             example:
     *               error: 'Internal server error'
     *               statusCode: 500
     */
    router.get(
        '/get-media-by-key/:key',
        // @ts-ignore - Express router overload issue with validation middleware
        validateMediaKeyParam,
        asyncHandler(async (req, res) => {
            // Covers every source and key format; what follows fetches Plex items outside the playlist
            const listed = getPlaylistCache?.()?.cache?.find(
                item => (item?.key || item?.id) === req.params.key
            );
            if (listed) return res.json(listed);

            const keyParts = req.params.key.split('-'); // e.g., ['plex', 'My', 'Server', '12345']
            if (keyParts.length < 3) {
                // Must have at least type, name, and key
                // @ts-ignore - ApiError is constructable
                throw new ApiError(400, 'Invalid media key format.');
            }
            if (!(await mayRead(req, req.params.key))) {
                // @ts-ignore - NotFoundError is constructable
                throw new NotFoundError('Media not found or could not be processed.');
            }
            const type = keyParts.shift();
            const originalKey = keyParts.pop();
            const serverName = keyParts.join('-'); // Re-join the middle parts
            // Be defensive: handle missing or non-array mediaServers gracefully
            const mediaServers = Array.isArray(config.mediaServers) ? config.mediaServers : [];
            const serverConfig = mediaServers.find(
                s => s.name === serverName && s.type === type && s.enabled === true
            );

            if (!serverConfig) {
                // @ts-ignore - NotFoundError is constructable
                throw new NotFoundError('Server configuration not found for this item.');
            }

            let mediaItem = null;
            if (type === 'plex' && /^\d+$/.test(originalKey)) {
                const plex = await getPlexClient(serverConfig);
                mediaItem = await processPlexItem(
                    { key: `/library/metadata/${originalKey}` },
                    serverConfig,
                    plex
                );
            }
            if (mediaItem) {
                res.json(mediaItem);
            } else {
                // @ts-ignore - NotFoundError is constructable
                throw new NotFoundError('Media not found or could not be processed.');
            }
        })
    );

    // Images that are being downloaded, by cache name
    const imageDownloads = new Map();
    // A wall of new posters must not make a media server resize hundreds of pictures at once.
    // Counted per host, so that one slow server does not hold up the others.
    const imageLimiters = new Map();
    const limitImageDownloads = (host, job) => {
        if (!imageLimiters.has(host)) {
            // Redirects aside, hosts are the media servers and a few known artwork hosts
            imageLimiters.set(host, createLimiter(IMAGE_DOWNLOADS_PER_HOST, IMAGE_MAX_WAIT_MS));
        }
        return imageLimiters.get(host)(job);
    };

    /** Put a downloaded image in the cache. Write-then-rename, so a cached file is complete. */
    async function storeImage(imageCacheDir, name, image) {
        const tempPath = path.join(
            imageCacheDir,
            `.${name}.${crypto.randomBytes(6).toString('hex')}.tmp`
        );
        try {
            await fsp.writeFile(tempPath, image.buffer);
            await fsp.rename(tempPath, path.join(imageCacheDir, `${name}${image.extension}`));
        } catch (error) {
            logger.warn('[Image Cache] Failed to write cache file', { error: error.message });
            await fsp.unlink(tempPath).catch(() => {});
            return;
        }
        cacheDiskManager?.noteWritten?.(image.buffer.length);
        tidyImageCache();
    }

    // Keep the image cache within its limits: one check at a time, that also covers the images
    // that are stored while it runs.
    let tidying = false;
    let tidyAgain = false;
    async function tidyImageCache() {
        tidyAgain = true;
        if (tidying) return;
        tidying = true;
        try {
            while (tidyAgain) {
                tidyAgain = false;
                const currentConfig = await readConfig();
                if (currentConfig.cache?.autoCleanup === false) return;
                // Ensure disk manager reflects the latest on-disk settings before cleanup
                cacheDiskManager?.updateConfig?.(currentConfig.cache || {});
                const cleanupResult = await cacheDiskManager.cleanupIfNeeded();
                if (cleanupResult.cleaned && cleanupResult.deletedFiles > 0) {
                    logger.info('Automatic cache cleanup performed', {
                        trigger: 'image_cache_write',
                        deletedFiles: cleanupResult.deletedFiles,
                        freedSpaceMB: cleanupResult.freedSpaceMB,
                    });
                }
            }
        } catch (cleanupError) {
            logger.warn('Automatic cache cleanup failed', {
                error: cleanupError.message,
                trigger: 'image_cache_write',
            });
        } finally {
            tidying = false;
        }
    }

    /**
     * @swagger
     * /image:
     *   get:
     *     summary: Image proxy
     *     description: Proxies image requests to the media server (Plex/Jellyfin) or external URLs to avoid exposing server details and tokens to the client.
     *     tags: ['Public API']
     *     parameters:
     *       - in: query
     *         name: server
     *         schema:
     *           type: string
     *           maxLength: 256
     *         description: The name of the server config from config.json (for Plex-style paths). Required if using path parameter.
     *       - in: query
     *         name: path
     *         schema:
     *           type: string
     *           maxLength: 1024
     *         description: The image path from the media item object (e.g., /library/metadata/12345/art/...). Required if using server parameter.
     *       - in: query
     *         name: url
     *         schema:
     *           type: string
     *           format: uri
     *           maxLength: 2048
     *         description: Direct URL to proxy. Only the configured media servers and known artwork hosts (TheTVDB, IGDB, ...) are allowed. Alternative to server+path parameters.
     *       - in: query
     *         name: width
     *         schema:
     *           type: integer
     *           minimum: 1
     *           maximum: 4000
     *         description: Smaller version of about this width, for server+path. Never enlarged. Default is the full size.
     *       - in: query
     *         name: height
     *         schema:
     *           type: integer
     *           minimum: 1
     *           maximum: 4000
     *         description: Together with width, the area the image has to cover. Default is 1.5 times the width, as for a poster.
     *       - in: query
     *         name: quality
     *         schema:
     *           type: integer
     *           minimum: 1
     *           maximum: 100
     *         description: Image quality. Below 50 gives a small preview.
     *       - in: query
     *         name: fallback
     *         schema:
     *           type: string
     *           enum: [none]
     *         description: With none, an image that cannot be fetched gives 404 instead of the fallback image.
     *     responses:
     *       200:
     *         description: The requested image.
     *         content:
     *           image/*: {}
     *       400:
     *         description: Bad request, missing parameters.
     *       302:
     *         description: Redirects to a fallback image on error.
     *       404:
     *         description: The image is not available (only with fallback=none).
     */
    router.get(
        '/image',
        // @ts-ignore - Express router overload issue with validation middleware
        validateImageQuery,
        asyncHandler(async (req, res) => {
            const imageCacheDir = path.join(process.cwd(), 'image_cache');
            const { server: serverName, path: imagePath, url: directUrl } = req.query;

            // Check if we have either server+path or direct URL
            if ((!serverName || !imagePath) && !directUrl) {
                return res
                    .status(400)
                    .send('Either (server name and image path) or direct URL is required');
            }

            const sendFallback = (reason, context = {}) => {
                trackFallback(
                    reason,
                    { serverName: serverName || 'direct', path: imagePath, ...context },
                    logger
                );
                if (req.query.fallback === 'none') {
                    return res.status(404).type('text/plain').send('Image not available');
                }
                return res.redirect('/fallback-poster.png');
            };
            const setImageHeaders = (extension, cacheState) => {
                res.setHeader('Content-Type', TYPE_BY_EXTENSION[extension]);
                res.setHeader('X-Content-Type-Options', 'nosniff');
                res.setHeader('Cache-Control', 'public, max-age=86400'); // 24 hours
                res.setHeader('X-Cache', cacheState);
            };

            // Work out where the image may come from before looking at the cache, so a URL that
            // is not allowed never gets an answer from an earlier request.
            const quality = parseInt(req.query.quality, 10) || 100;
            const width = parseInt(req.query.width, 10) || 0;
            const height = (width && parseInt(req.query.height, 10)) || 0;
            const servers = imageServers(config);
            let imageRequest;
            try {
                if (directUrl) {
                    imageRequest = buildDirectImageRequest(directUrl, servers);
                } else {
                    const serverConfig = servers.find(s => s.name === serverName);
                    if (!serverConfig) {
                        logger.error('[Image Proxy] Server configuration not found', {
                            serverName,
                            requestId: req.id,
                        });
                        return sendFallback('serverNotFound');
                    }
                    imageRequest = buildServerImageRequest(serverConfig, imagePath, {
                        quality,
                        width,
                        height,
                    });
                }
            } catch (error) {
                if (!(error instanceof ImageProxyError)) throw error;
                logger.warn(`[Image Proxy] ${error.message}`, {
                    reason: error.reason,
                    serverName: serverName || 'direct',
                    ...error.details,
                    requestId: req.id,
                });
                return sendFallback(error.reason, error.details);
            }

            // Quality/width are part of the cache key so high-res and low-res are cached separately
            const heightSuffix = height ? `-h${height}` : '';
            const qualitySuffix =
                quality < 50 || width > 0 ? `-q${quality}-w${width}${heightSuffix}` : '-hires';
            const cacheKey = directUrl
                ? `${directUrl}${qualitySuffix}`
                : `${serverName}-${imagePath}${qualitySuffix}`;
            const cacheHash = crypto.createHash('sha256').update(cacheKey).digest('hex');

            // 1. Serve from cache. The extension follows the real image type, which is not known
            // up front; other extensions (left by older versions) are never served.
            for (const extension of Object.keys(TYPE_BY_EXTENSION)) {
                const cachedFilePath = path.join(imageCacheDir, `${cacheHash}${extension}`);
                try {
                    await fsp.access(cachedFilePath);
                } catch (_) {
                    continue;
                }
                if (isDebug) logger.debug('[Image Cache] HIT', { file: cachedFilePath });
                setImageHeaders(extension, 'HIT');
                return res.sendFile(cachedFilePath);
            }

            // 2. Fetch the complete image from its origin. Requests for the same image share one
            // download, until it is in the cache.
            let image;
            try {
                let download = imageDownloads.get(cacheHash);
                if (!download) {
                    download = limitImageDownloads(new URL(imageRequest.url).host, () =>
                        fetchImage(imageRequest, {
                            servers,
                            // Hard timeout so bad DNS / hung connections don't stall the server
                            timeoutMs: Number(process.env.IMAGE_PROXY_FETCH_TIMEOUT_MS) || 15000,
                            fetch,
                        })
                    );
                    imageDownloads.set(cacheHash, download);
                    download
                        .then(result => storeImage(imageCacheDir, cacheHash, result))
                        .catch(() => {})
                        .finally(() => imageDownloads.delete(cacheHash));
                }
                image = await download;
            } catch (error) {
                const known = error instanceof ImageProxyError;
                logger[known ? 'warn' : 'error']('[Image Proxy] Request failed', {
                    serverName: serverName || 'direct',
                    path: imagePath,
                    errorName: error.name,
                    // Fetch errors repeat the URL, which can hold an API key
                    errorMessage: known ? error.message : error.code || error.type || error.name,
                    ...(known ? error.details : {}),
                    requestId: req.id,
                });
                return sendFallback(known ? error.reason : 'networkError', {
                    errorName: error.name,
                    ...(known ? error.details : {}),
                });
            }

            setImageHeaders(image.extension, 'MISS');
            res.send(image.buffer);
        })
    );

    // Metrics endpoint for monitoring image proxy fallback health

    /**
     * @swagger
     * /api/media/fallback-metrics:
     *   get:
     *     summary: Get image fallback metrics
     *     description: Returns metrics about image proxy fallbacks (used for monitoring image availability/health).
     *     tags: ['Metrics']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Fallback metrics
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *             example:
     *               success: true
     *               metrics:
     *                 total: 12
     *                 byReason:
     *                   upstream_error: 5
     *                   timeout: 7
     *                 recentEvents: []
     *               timestamp: "2025-01-01T00:00:00.000Z"
     *       401:
     *         description: Unauthorized
     */
    router.get('/api/media/fallback-metrics', isAuthenticated, (req, res) => {
        res.json({
            success: true,
            metrics: {
                total: fallbackMetrics.total,
                byReason: fallbackMetrics.byReason,
                recentEvents: fallbackMetrics.lastFallbacks.slice(0, 10),
            },
            timestamp: new Date().toISOString(),
        });
    });

    // Lightweight fallback image to prevent broken redirects from the image proxy
    // Always available even if no static asset is present on disk.
    router.get('/fallback-poster.png', (req, res) => {
        // Uses "Storm" theme colors:
        // Gradient: #252a3a -> #1a1d29
        // Icon Fill: #3a4553
        // Shadow: #0f111a
        // Stroke: #4a5568
        // Text Main: #b8bcc8
        // Text Sub: #8b92a5
        const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900" viewBox="0 0 600 900">
    <defs>
        <linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#252a3a"/>
            <stop offset="100%" stop-color="#1a1d29"/>
        </linearGradient>
    </defs>
    <rect width="600" height="900" fill="url(#g)"/>
    <g fill="#3a4553">
        <rect x="110" y="160" width="380" height="570" rx="8" fill="#0f111a" opacity="0.15"/>
        <circle cx="300" cy="360" r="90" stroke="#4a5568" stroke-width="10" fill="none"/>
        <rect x="200" y="550" width="200" height="16" rx="8"/>
    </g>
    <text x="50%" y="780" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="28" fill="#b8bcc8">
        Poster unavailable
    </text>
    <text x="50%" y="820" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="16" fill="#8b92a5">
        Source did not return an image
    </text>
    <metadata>posterrama-fallback</metadata>
    <desc>Fallback placeholder image used when the origin server returns an error or is unreachable.</desc>
    <title>Poster unavailable</title>
</svg>`;
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.type('image/svg+xml').send(svg);
    });

    /** So that the first film card needs no waiting */
    const prepareFilmCards = () =>
        plexFilms().catch(err => logger.debug(`[Film Cards Mode] Not ready ahead: ${err.message}`));

    return Object.assign(router, { prepareFilmCards });
};
