/**
 * TMDB in the admin: trying a key, the genres and how many titles there are
 */

const express = require('express');
const fetch = require('node-fetch');
const { isSecretPlaceholder, resolveSecret } = require('../lib/config-helpers');
const TMDBSource = require('../sources/tmdb');
const { shuffleArray } = require('../utils/array-utils');
const { ApiError } = require('../utils/errors');
const logger = require('../utils/logger');
const { tmdbRequest, KEY_REFUSED } = require('../utils/tmdb-request');

/**
 * @param {Object} deps - Dependencies
 * @param {import('express').RequestHandler} deps.isAuthenticated - Admin login check
 * @param {Function} deps.asyncHandler - Async error wrapper
 * @param {boolean} deps.isDebug - Debug mode
 * @param {Function} deps.readConfig
 * @returns {express.Router} Router
 */
module.exports = function createAdminTmdbRouter({
    isAuthenticated,
    asyncHandler,
    isDebug,
    readConfig,
}) {
    const router = express.Router();

    /**
     * @swagger
     * /api/admin/jellyfin-libraries:
     *   post:
     *     summary: Fetch Jellyfin media libraries
     *     description: >
     *       Retrieves the list of media libraries from a Jellyfin server.
     *       Returns libraries with their types (movie, show, etc.).
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               hostname:
     *                 type: string
     *                 description: Jellyfin server hostname or IP address
     *               port:
     *                 type: number
     *                 description: Jellyfin server port
     *               apiKey:
     *                 type: string
     *                 description: Jellyfin API key
     *     responses:
     *       200:
     *         description: Libraries fetched successfully.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 success:
     *                   type: boolean
     *                 libraries:
     *                   type: array
     *                   items:
     *                     type: object
     *                     properties:
     *                       key:
     *                         type: string
     *                       name:
     *                         type: string
     *                       type:
     *                         type: string
     *       400:
     *         description: Could not fetch libraries (e.g., incorrect credentials).
     */

    /**
     * @swagger
     * /api/admin/test-tmdb:
     *   post:
     *     summary: Test TMDB API connection
     *     description: Tests the connection to TMDB API with provided credentials.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               apiKey:
     *                 type: string
     *                 description: TMDB API key
     *               category:
     *                 type: string
     *                 description: Content category to test
     *             required:
     *               - apiKey
     *     responses:
     *       200:
     *         description: TMDB connection test result.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 success:
     *                   type: boolean
     *                 count:
     *                   type: number
     *                 error:
     *                   type: string
     *       401:
     *         description: Unauthorized
     */
    router.post(
        '/api/admin/test-tmdb',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        express.json(),
        asyncHandler(async (req, res) => {
            if (isDebug) logger.debug('[Admin API] Request received for /api/admin/test-tmdb.');

            const {
                apiKey: rawApiKey,
                category = 'popular',
                testType = 'normal',
                region = 'US',
            } = req.body;
            const usesStoredKey = isSecretPlaceholder(rawApiKey);
            const apiKey = usesStoredKey
                ? resolveSecret(
                      null,
                      (await readConfig()).tmdbSource?.apiKey || process.env.TMDB_API_KEY
                  )
                : resolveSecret(rawApiKey);

            if (!apiKey) {
                return res.json({
                    success: false,
                    error: 'No stored API key found. Please enter a new API key.',
                });
            }

            try {
                // Create a temporary TMDB source for testing
                const testConfig = {
                    apiKey: apiKey,
                    category: category,
                    enabled: true,
                    name: testType === 'streaming' ? 'TMDB-Streaming-Test' : 'TMDB-Test',
                };

                const tmdbSource = new TMDBSource(testConfig, shuffleArray, isDebug);

                if (testType === 'streaming') {
                    // Test streaming functionality
                    try {
                        // Test streaming discover endpoint - build full URL manually
                        const baseUrl = 'https://api.themoviedb.org/3';
                        const testUrl = `${baseUrl}/discover/movie?api_key=${encodeURIComponent(apiKey)}&with_watch_providers=8&watch_region=${encodeURIComponent(String(region))}&page=1&sort_by=popularity.desc`;

                        const response = await fetch(...tmdbRequest(testUrl));
                        if (response.status === 401) throw new Error(KEY_REFUSED);
                        if (!response.ok) {
                            throw new Error(`TMDB API responded with status ${response.status}`);
                        }

                        const data = await response.json();

                        res.json({
                            success: true,
                            message: `Streaming API test successful for region ${region}`,
                            region: region,
                            providersSupported: true,
                            totalResults: data.total_results || 0,
                        });
                    } catch (error) {
                        res.json({
                            success: false,
                            error:
                                error.message === KEY_REFUSED
                                    ? KEY_REFUSED
                                    : `Streaming test failed: ${error.message}`,
                        });
                    }
                } else {
                    // Regular TMDB test
                    const inferTypeFromCategory = cat => {
                        if (!cat) return 'movie';
                        const c = String(cat);
                        if (c.startsWith('tv_')) return 'tv';
                        if (c.includes('_tv')) return 'tv';
                        if (c === 'tv' || c === 'tv_latest') return 'tv';
                        return 'movie';
                    };

                    let mediaType = inferTypeFromCategory(category);
                    let testItems = await tmdbSource.fetchMedia(mediaType, 5);

                    // For trending_all_* categories, try the alternate type if nothing returned
                    if (testItems.length === 0 && String(category).startsWith('trending_all_')) {
                        const altType = mediaType === 'movie' ? 'tv' : 'movie';
                        try {
                            testItems = await tmdbSource.fetchMedia(altType, 5);
                            if (testItems.length > 0) mediaType = altType;
                        } catch (_) {
                            // ignore and fall through to error handling
                        }
                    }

                    if (testItems.length > 0) {
                        const label = mediaType === 'tv' ? 'TV shows' : 'movies';
                        res.json({
                            success: true,
                            count: testItems.length,
                            message: `Successfully connected to TMDB and fetched ${category} ${label}`,
                        });
                    } else {
                        const label = mediaType === 'tv' ? 'TV shows' : 'movies';
                        const problem = tmdbSource.fetchErrors?.[0]?.message;
                        let error = `Connected to TMDB but no ${label} found. Check your category.`;
                        if (problem) error = problem.replace(/api_key=[^&\s]+/g, 'api_key=…');
                        res.json({ success: false, error });
                    }
                }
            } catch (error) {
                if (isDebug) logger.error('[Admin API] TMDB test failed:', error);
                res.json({
                    success: false,
                    error: error.message || 'Failed to connect to TMDB API',
                });
            }
        })
    );

    /**
     * @swagger
     * /api/admin/tmdb-genres:
     *   get:
     *     summary: Get available TMDB genres
     *     description: Fetches the list of available genres from TMDB API for filtering.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: List of TMDB genres.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 genres:
     *                   type: array
     *                   items:
     *                     type: string
     *       401:
     *         description: Unauthorized
     */
    router.get(
        '/api/admin/tmdb-genres',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            if (isDebug) logger.debug('[Admin API] Request received for /api/admin/tmdb-genres.');

            const currentConfig = await readConfig();

            if (
                !currentConfig.tmdbSource ||
                !currentConfig.tmdbSource.enabled ||
                !currentConfig.tmdbSource.apiKey
            ) {
                return res.json({ genres: [] });
            }

            try {
                const tmdbSourceConfig = { ...currentConfig.tmdbSource, name: 'TMDB-Genres' };
                const tmdbSource = new TMDBSource(tmdbSourceConfig, shuffleArray, isDebug);
                const genres = await tmdbSource.getAvailableGenres();

                if (isDebug) logger.debug(`[Admin API] Found ${genres.length} TMDB genres.`);
                res.json({ genres: genres });
            } catch (error) {
                logger.error(`[Admin API] Failed to get TMDB genres: ${error.message}`);
                res.json({ genres: [], error: error.message });
            }
        })
    );

    /**
     * @swagger
     * /api/admin/tmdb-genres-test:
     *   post:
     *     summary: Get TMDB genres for testing (with connection parameters)
     *     description: Retrieves all available genres from TMDB using provided API key.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               apiKey:
     *                 type: string
     *                 description: TMDB API key
     *               category:
     *                 type: string
     *                 description: TMDB category (popular, top_rated, etc.)
     *     responses:
     *       200:
     *         description: List of genres successfully retrieved
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 genres:
     *                   type: array
     *                   items:
     *                     type: string
     *       400:
     *         description: Invalid request parameters
     *       401:
     *         description: Unauthorized
     */
    router.post(
        '/api/admin/tmdb-genres-test',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        express.json(),
        asyncHandler(async (req, res) => {
            if (isDebug)
                logger.debug('[Admin API] Request received for /api/admin/tmdb-genres-test.');

            const { apiKey, category } = req.body;

            if (!apiKey) {
                throw new ApiError(400, 'API key is required for testing.');
            }

            try {
                // Create a temporary TMDB config for testing
                const testTMDBConfig = {
                    name: 'TMDB-Test',
                    enabled: true, // Temporarily enabled for testing
                    apiKey,
                    category: category || 'popular',
                    movieCount: 50,
                    showCount: 25,
                    minRating: 0,
                    yearFilter: null,
                    genreFilter: '',
                };

                const tmdbSource = new TMDBSource(testTMDBConfig, shuffleArray, isDebug);
                const genres = await tmdbSource.getAvailableGenres();

                if (isDebug)
                    logger.debug(`[Admin API] Found ${genres.length} genres from test TMDB.`);

                res.json({ genres: genres });
            } catch (error) {
                if (isDebug)
                    logger.error('[Admin API] Error getting genres from test TMDB:', error.message);
                throw new ApiError(400, `Failed to get TMDB genres: ${error.message}`);
            }
        })
    );

    /**
     * @swagger
     * /api/admin/tmdb-total:
     *   get:
     *     summary: Get uncapped TMDB totals for current configuration
     *     description: Returns the approximate total number of movies and shows available from TMDB for the configured category/region (not limited to the 150 cached in the playlist).
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: TMDB totals
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 enabled:
     *                   type: boolean
     *                 movies:
     *                   type: number
     *                 shows:
     *                   type: number
     *                 total:
     *                   type: number
     *                 note:
     *                   type: string
     */
    router.get(
        '/api/admin/tmdb-total',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            const cfg = await readConfig();
            if (!cfg.tmdbSource || !cfg.tmdbSource.enabled || !cfg.tmdbSource.apiKey) {
                return res.json({ enabled: false, movies: 0, shows: 0, total: 0 });
            }

            // Brief in-memory cache to avoid rate limiting
            global.__tmdbTotalsCache = global.__tmdbTotalsCache || { ts: 0, value: null };
            const ttlMs = 5 * 60 * 1000; // 5 minutes
            if (
                global.__tmdbTotalsCache.value &&
                Date.now() - global.__tmdbTotalsCache.ts < ttlMs
            ) {
                return res.json(global.__tmdbTotalsCache.value);
            }

            const tmdbSource = new TMDBSource(
                { ...cfg.tmdbSource, name: 'TMDB-Totals' },
                shuffleArray,
                isDebug
            );
            const category = (cfg.tmdbSource.category || '').toString();
            // Helper to ask TMDB for first page and read total_results; fall back to 0/unknown
            const fetchTotalFor = async type => {
                try {
                    let endpoint;
                    if (category.startsWith('trending_')) {
                        // trending_{all|movie|tv}_{day|week}
                        const parts = category.split('_');
                        const timeWindow = parts[2] || 'day';
                        const mediaType = type === 'tv' ? 'tv' : type === 'movie' ? 'movie' : 'all';
                        endpoint = `/trending/${mediaType}/${timeWindow}?page=1`;
                    } else {
                        endpoint = tmdbSource.getEndpoint(type, 1);
                    }
                    // Some categories like 'latest' return a single object and no totals
                    const url = `${tmdbSource.baseUrl}${endpoint}&api_key=${cfg.tmdbSource.apiKey}`;
                    const data = await tmdbSource.cachedApiRequest(url);
                    const total =
                        typeof data?.total_results === 'number' ? data.total_results : null;
                    if (total == null) {
                        // Heuristic: for latest endpoints, return 1; otherwise 0
                        if (endpoint.includes('/latest')) return 1;
                        return 0;
                    }
                    return total;
                } catch (e) {
                    if (isDebug)
                        logger.debug('[Admin API] TMDB totals fetch failed', {
                            error: e?.message,
                            type,
                        });
                    return 0;
                }
            };

            // For trending_all_<window>, compute movie+tv separately
            const cat = category;
            let movies = 0;
            let shows = 0;
            if (cat.startsWith('trending_all')) {
                movies = await fetchTotalFor('movie');
                shows = await fetchTotalFor('tv');
            } else if (cat.startsWith('tv_')) {
                shows = await fetchTotalFor('tv');
                movies = 0;
            } else if (cat === 'tv' || cat === 'tv') {
                shows = await fetchTotalFor('tv');
                movies = 0;
            } else if (cat.startsWith('discover_tv')) {
                shows = await fetchTotalFor('tv');
                movies = 0;
            } else if (cat.startsWith('discover_movie')) {
                movies = await fetchTotalFor('movie');
                shows = 0;
            } else {
                // Default: compute both movie and tv totals
                [movies, shows] = await Promise.all([fetchTotalFor('movie'), fetchTotalFor('tv')]);
            }

            const value = {
                enabled: true,
                movies,
                shows,
                total: (Number(movies) || 0) + (Number(shows) || 0),
                note: 'Totals reflect TMDB API total_results and may be capped by TMDB pagination limits.',
            };
            global.__tmdbTotalsCache = { ts: Date.now(), value };
            res.json(value);
        })
    );

    //

    /**
     * @swagger
     * /api/admin/tmdb-cache-stats:
     *   get:
     *     summary: Get TMDB cache statistics
     *     description: Returns cache statistics for debugging TMDB performance.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: TMDB cache statistics.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 cacheStats:
     *                   type: object
     *                 enabled:
     *                   type: boolean
     *       401:
     *         description: Unauthorized
     */
    router.get(
        '/api/admin/tmdb-cache-stats',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            if (isDebug)
                logger.debug('[Admin API] Request received for /api/admin/tmdb-cache-stats.');

            if (global.tmdbSourceInstance) {
                const stats = global.tmdbSourceInstance.getCacheStats();
                res.json({
                    enabled: true,
                    cacheStats: stats,
                });
            } else {
                res.json({
                    enabled: false,
                    message: 'TMDB source not initialized',
                });
            }
        })
    );

    return router;
};
