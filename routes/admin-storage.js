/**
 * What the server keeps: the size of the stored pictures and answers, cleaning them up, and when
 * each source was last read
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('../config/paths');
const { getCacheConfig: getCacheConfigUtil } = require('../lib/cache-utils');
const { ApiError } = require('../utils/errors');
const logger = require('../utils/logger');

const fsp = fs.promises;

/**
 * @param {Object} deps - Dependencies
 * @param {Object} deps.config - Config instance
 * @param {import('express').RequestHandler} deps.isAuthenticated - Admin login check
 * @param {Function} deps.asyncHandler - Async error wrapper
 * @param {boolean} deps.isDebug - Debug mode
 * @param {Function} deps.readConfig
 * @param {Object} deps.cacheManager - Answers in memory
 * @param {Object} deps.apiCache - Answers of the API in memory
 * @param {Object} deps.cacheDiskManager - Pictures on disk
 * @param {Function} deps.getPlaylistCache - What the last refresh read, and what failed
 * @returns {express.Router} Router
 */
module.exports = function createAdminStorageRouter({
    config,
    isAuthenticated,
    asyncHandler,
    isDebug,
    readConfig,
    cacheManager,
    apiCache,
    cacheDiskManager,
    getPlaylistCache,
}) {
    const router = express.Router();

    /**
     * @swagger
     * /api/admin/clear-image-cache:
     *   post:
     *     summary: Clear the server-side image cache
     *     description: >
     *       Deletes all cached images from the `image_cache` directory on the server.
     *       This forces the application to re-fetch all images from the origin media servers.
     *     tags: ['Cache']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: The image cache was successfully cleared.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/AdminApiResponse'
     */
    router.post(
        '/api/admin/clear-image-cache',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            if (isDebug) logger.debug('[Admin API] Received request to clear image cache.');
            const imageCacheDir = path.join(DATA_DIR, 'image_cache');
            let clearedCount = 0;

            try {
                const files = await fsp.readdir(imageCacheDir);
                const unlinkPromises = files.map(file =>
                    fsp.unlink(path.join(imageCacheDir, file))
                );
                await Promise.all(unlinkPromises);
                clearedCount = files.length;
                if (isDebug)
                    logger.debug(
                        `[Admin API] Successfully cleared ${clearedCount} files from the image cache.`
                    );
                res.json({
                    success: true,
                    message: `Successfully cleared ${clearedCount} cached images.`,
                });
            } catch (error) {
                logger.error('[Admin API] Error clearing image cache:', error);
                throw new ApiError(
                    500,
                    'Failed to clear image cache. Check server logs for details.'
                );
            }
        })
    );

    /**
     * @swagger
     * /api/admin/cache-stats:
     *   get:
     *     summary: Get cache statistics
     *     description: Returns cache size and disk usage information using session authentication
     *     tags: ['Admin']
     *     security:
     *       - sessionAuth: []
     *     responses:
     *       200:
     *         description: Cache statistics retrieved successfully
     */
    router.get(
        '/api/admin/cache-stats',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            if (isDebug) logger.debug('[Admin API] Received request for cache stats');

            try {
                // Get cache stats from cache manager
                const cacheStats = cacheManager.getStats();

                // Calculate disk usage
                const diskUsage = {
                    imageCache: 0,
                    logFiles: 0,
                    total: 0,
                };

                // Calculate image cache size
                try {
                    const imageCacheDir = path.join(DATA_DIR, 'image_cache');
                    const files = await fsp.readdir(imageCacheDir);
                    for (const file of files) {
                        try {
                            const stats = await fsp.stat(path.join(imageCacheDir, file));
                            diskUsage.imageCache += stats.size;
                        } catch (err) {
                            // Skip files that can't be read
                        }
                    }
                } catch (err) {
                    if (isDebug)
                        logger.debug(
                            '[Admin API] Image cache directory not accessible:',
                            err.message
                        );
                }

                // Calculate log files size
                try {
                    const logsDir = path.join(DATA_DIR, 'logs');
                    const files = await fsp.readdir(logsDir);
                    for (const file of files) {
                        try {
                            const stats = await fsp.stat(path.join(logsDir, file));
                            diskUsage.logFiles += stats.size;
                        } catch (err) {
                            // Skip files that can't be read
                        }
                    }
                } catch (err) {
                    if (isDebug)
                        logger.debug('[Admin API] Logs directory not accessible:', err.message);
                }

                diskUsage.total = diskUsage.imageCache + diskUsage.logFiles;

                // Count cached items by type
                const itemCount = {
                    media: 0,
                    config: 0,
                    image: 0,
                    total: cacheStats.size,
                };

                // Count items by prefix (basic categorization)
                for (const key of cacheManager.cache.keys()) {
                    // @ts-ignore - Cache keys are strings
                    const keyStr = String(key);
                    if (
                        keyStr.startsWith('media:') ||
                        keyStr.startsWith('plex:') ||
                        keyStr.startsWith('tmdb:') ||
                        false
                    ) {
                        itemCount.media++;
                    } else if (keyStr.startsWith('config:')) {
                        itemCount.config++;
                    } else if (keyStr.startsWith('image:')) {
                        itemCount.image++;
                    }
                }

                // Get API cache stats if available
                const apiCacheStats = apiCache ? apiCache.getStats() : null;

                // Calculate combined performance metrics
                const totalHits = cacheStats.hits + (apiCacheStats?.hits || 0);
                const totalMisses = cacheStats.misses + (apiCacheStats?.misses || 0);
                const totalRequests = totalHits + totalMisses;
                const combinedHitRatio = totalRequests > 0 ? (totalHits / totalRequests) * 100 : 0;

                /** @type {any} */
                const response = {
                    diskUsage,
                    itemCount,
                    cacheStats: {
                        hits: cacheStats.hits,
                        misses: cacheStats.misses,
                        hitRate: cacheStats.hitRate,
                    },
                    cachePerformance: {
                        totalHits,
                        totalMisses,
                        totalRequests,
                        combinedHitRatio,
                    },
                };

                // Include live free disk space + a dynamic upper bound for cache max size.
                // Rule: max cache size should not exceed (current free space - 1GB).
                try {
                    const freeBytes =
                        cacheDiskManager && typeof cacheDiskManager.getFreeDiskSpace === 'function'
                            ? await cacheDiskManager.getFreeDiskSpace()
                            : null;
                    if (
                        typeof freeBytes === 'number' &&
                        Number.isFinite(freeBytes) &&
                        freeBytes > 0
                    ) {
                        const gb = 1024 * 1024 * 1024;
                        const reservedBytes = 1 * gb;
                        const maxGb = Math.max(
                            0.1,
                            Math.floor((Math.max(0, freeBytes - reservedBytes) / gb) * 10) / 10
                        );
                        response.diskFreeBytes = Math.max(0, freeBytes);
                        response.cacheLimits = {
                            reservedBytes,
                            maxSizeGBFreeMinus1GB: maxGb,
                        };
                    }
                } catch (_) {
                    /* ignore */
                }

                // Include effective cache config for UI (max size, min free space)
                try {
                    response.cacheConfig = getCacheConfig();
                } catch (_) {
                    /* ignore */
                }

                if (isDebug) logger.debug('[Admin API] Cache stats calculated:', response);
                // Prevent any intermediary/browser caching of this dynamic data
                res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
                res.setHeader('Pragma', 'no-cache');
                res.json(response);
            } catch (error) {
                logger.error('[Admin API] Error getting cache stats:', error);
                throw new ApiError(
                    500,
                    'Failed to get cache statistics. Check server logs for details.'
                );
            }
        })
    );

    /**
     * @swagger
     * /api/admin/source-status:
     *   get:
     *     summary: Get per-source status for admin UI
     *     description: >
     *       Returns enabled/configured flags and lastFetch timestamps for Plex, Jellyfin / Emby and TMDB,
     *       and enabled/configured flags for RomM and local files. A source that could not be read in
     *       the last refresh also has lastError, lastErrorMs (since when) and failedServer (its name).
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Per-source status
     */
    router.get(
        '/api/admin/source-status',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (_req, res) => {
            try {
                const currentConfig = await readConfig();
                const servers = Array.isArray(currentConfig?.mediaServers)
                    ? currentConfig.mediaServers
                    : [];
                const plexCfg = servers.find(s => s?.type === 'plex') || {};
                const jfCfg = servers.find(s => s?.type === 'jellyfin') || {};
                const rommCfg = servers.find(s => s?.type === 'romm') || {};
                const tmdbCfg = currentConfig?.tmdbSource || {};

                const plexConfigured = !!(
                    plexCfg.hostname &&
                    typeof plexCfg.port !== 'undefined' &&
                    (plexCfg.token || process.env[plexCfg.tokenEnvVar])
                );
                const jfConfigured = !!(
                    jfCfg.hostname &&
                    typeof jfCfg.port !== 'undefined' &&
                    (jfCfg.token || process.env[jfCfg.tokenEnvVar])
                );
                const tmdbConfigured = !!tmdbCfg.apiKey && tmdbCfg.apiKey !== 'your-api-key-here';

                const lf = global.sourceLastFetch || {};
                const fetchedAt = source => lf[source]?.timestamp || null;
                const toIso = v => (v ? new Date(v).toISOString() : null);
                const { errors = [] } = getPlaylistCache();
                const failure = source => {
                    const error = errors.find(one => one.type === source && !one.minor);
                    return (
                        error && {
                            lastError: error.message,
                            lastErrorMs: Date.parse(error.since),
                            failedServer: error.source,
                        }
                    );
                };

                res.json({
                    plex: {
                        enabled: !!plexCfg.enabled,
                        configured: plexConfigured,
                        lastFetch: toIso(fetchedAt('plex')),
                        lastFetchMs: fetchedAt('plex'),
                        ...failure('plex'),
                    },
                    jellyfin: {
                        enabled: !!jfCfg.enabled,
                        configured: jfConfigured,
                        lastFetch: toIso(fetchedAt('jellyfin')),
                        lastFetchMs: fetchedAt('jellyfin'),
                        ...failure('jellyfin'),
                    },
                    tmdb: {
                        enabled: !!tmdbCfg.enabled,
                        configured: tmdbConfigured,
                        lastFetch: toIso(fetchedAt('tmdb')),
                        lastFetchMs: fetchedAt('tmdb'),
                        ...failure('tmdb'),
                    },
                    romm: { enabled: !!rommCfg.enabled, configured: !!rommCfg.url },
                    local: {
                        enabled: !!currentConfig?.localDirectory?.enabled,
                        configured: true,
                        ...failure('local'),
                    },
                });
            } catch (e) {
                res.status(500).json({
                    error: 'source_status_failed',
                    message: e?.message || 'error',
                });
            }
        })
    );

    /**
     * getCacheConfig moved to lib/cache-utils.js
     * Prefer live values from CacheDiskManager; fall back to loaded config.json defaults.
     */
    const getCacheConfig = () => getCacheConfigUtil({ config, cacheDiskManager });

    /**
     * @swagger
     * /api/admin/cleanup-cache:
     *   post:
     *     summary: Cleanup cache directories
     *     description: Performs cleanup of cache directories by removing old or expired files based on configuration
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Cache cleanup completed successfully
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 success:
     *                   type: boolean
     *                 message:
     *                   type: string
     *                 filesRemoved:
     *                   type: number
     *                 spaceSaved:
     *                   type: string
     *       401:
     *         description: Unauthorized
     *       500:
     *         description: Cache cleanup failed
     */
    router.post(
        '/api/admin/cleanup-cache',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            if (isDebug) logger.debug('[Admin API] Request received for cache cleanup.');

            try {
                const cacheConfig = getCacheConfig();
                const maxSizeGB = Number(cacheConfig.maxSizeGB);

                let totalFilesRemoved = 0;
                let totalSpaceSaved = 0;

                // Cache directories to clean
                const cacheDirectories = [
                    path.join(DATA_DIR, 'cache'),
                    path.join(DATA_DIR, 'image_cache'),
                ];

                if (isDebug)
                    logger.debug(
                        '[Admin API] Starting cache cleanup with maxSize:',
                        maxSizeGB,
                        'GB'
                    );

                for (const cacheDir of cacheDirectories) {
                    const fsp = fs.promises;
                    const cacheDirStat = await fsp.stat(cacheDir).catch(() => null);
                    if (cacheDirStat && cacheDirStat.isDirectory()) {
                        try {
                            const files = (await fsp.readdir(cacheDir)).filter(
                                file =>
                                    file.endsWith('.json') ||
                                    file.endsWith('.jpg') ||
                                    file.endsWith('.png') ||
                                    file.endsWith('.webp')
                            );

                            // Sort files by modification time (oldest first)
                            const fileStats = [];
                            for (const file of files) {
                                const filePath = path.join(cacheDir, file);
                                const stats = await fsp.stat(filePath).catch(() => null);
                                if (!stats || !stats.isFile()) continue;
                                fileStats.push({
                                    file,
                                    filePath,
                                    mtime: stats.mtime,
                                    size: stats.size,
                                });
                            }
                            fileStats.sort((a, b) => a.mtime.getTime() - b.mtime.getTime());

                            // Calculate current cache size
                            let currentSizeBytes = fileStats.reduce(
                                (total, item) => total + item.size,
                                0
                            );
                            const maxSizeBytes = maxSizeGB * 1024 * 1024 * 1024;

                            // Remove old files if cache exceeds max size
                            while (currentSizeBytes > maxSizeBytes && fileStats.length > 0) {
                                const oldestFile = fileStats.shift();
                                try {
                                    await fsp.unlink(oldestFile.filePath);
                                    totalFilesRemoved++;
                                    totalSpaceSaved += oldestFile.size;
                                    currentSizeBytes -= oldestFile.size;
                                    if (isDebug)
                                        logger.debug(
                                            '[Admin API] Removed old cache file:',
                                            oldestFile.file
                                        );
                                } catch (err) {
                                    if (isDebug)
                                        logger.warn(
                                            '[Admin API] Failed to remove file:',
                                            oldestFile.file,
                                            err.message
                                        );
                                }
                            }

                            // Remove files older than 30 days
                            const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
                            const oldFiles = fileStats.filter(item => item.mtime < thirtyDaysAgo);

                            for (const oldFile of oldFiles) {
                                try {
                                    await fsp.unlink(oldFile.filePath);
                                    totalFilesRemoved++;
                                    totalSpaceSaved += oldFile.size;
                                    if (isDebug)
                                        logger.debug(
                                            '[Admin API] Removed expired cache file:',
                                            oldFile.file
                                        );
                                } catch (err) {
                                    if (isDebug)
                                        logger.warn(
                                            '[Admin API] Failed to remove expired file:',
                                            oldFile.file,
                                            err.message
                                        );
                                }
                            }
                        } catch (err) {
                            if (isDebug)
                                logger.warn(
                                    '[Admin API] Error processing cache directory:',
                                    cacheDir,
                                    err.message
                                );
                        }
                    }
                }

                const spaceSavedMB = (totalSpaceSaved / (1024 * 1024)).toFixed(2);
                const message =
                    totalFilesRemoved > 0
                        ? `Cache cleanup completed. Removed ${totalFilesRemoved} files, saved ${spaceSavedMB} MB.`
                        : 'Cache cleanup completed. No files needed to be removed.';

                if (isDebug)
                    logger.debug('[Admin API] Cache cleanup completed:', {
                        totalFilesRemoved,
                        spaceSavedMB,
                    });

                res.json({
                    success: true,
                    message: message,
                    filesRemoved: totalFilesRemoved,
                    spaceSaved: `${spaceSavedMB} MB`,
                });
            } catch (error) {
                if (isDebug) logger.error('[Admin API] Error during cache cleanup:', error);
                throw new ApiError(500, 'Failed to cleanup cache. Check server logs for details.');
            }
        })
    );

    return router;
};
