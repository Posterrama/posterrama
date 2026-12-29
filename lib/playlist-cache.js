/**
 * Playlist Cache Management Module
 *
 * Manages in-memory playlist caching with automatic background refresh.
 * Provides locking mechanism to prevent concurrent refreshes and stuck state recovery.
 *
 * @module lib/playlist-cache
 */

const logger = require('../utils/logger');

// Module state
let playlistCache = null;
/** Sources that failed in the last refresh: {source, message, minor}; minor = only a few titles */
let sourceErrors = [];
/** Chosen libraries that no longer exist: {server, type, name} */
let missingLibraries = [];
/** Titles available and used per media server */
let libraryCounts = [];
let cacheTimestamp = 0;
let isRefreshing = false;
let refreshStartTime = null;
let refreshPromise = null; // Track active refresh promise for deduplication
let lastStarted = 0; // Sequence number of the refresh that owns the state above
let lastPublished = 0; // Sequence number of the refresh that produced the current playlist
let currentReason = null; // Why the running refresh was started
let runAgain = null; // Reason to refresh once more after the running refresh
let lastOptions = {}; // Dependencies of the last refresh, for callers that do not have them
const refreshCallbacks = new Set();

// Since when each source fails, for as long as it keeps failing
let failingSince = new Map();

/** Adds to every error since when that source fails: the time of the error itself is new every time */
function withStart(errors) {
    const before = failingSince;
    failingSince = new Map();
    return errors.map(error => {
        const key = `${error.type}:${error.source}`;
        const since = before.get(key) || error.timestamp || new Date().toISOString();
        failingSince.set(key, since);
        return { ...error, since };
    });
}

// Refreshing again after a source failed
const RETRY_FIRST_MS = 15 * 1000;
const RETRY_MAX_MS = 2 * 60 * 1000;
let retryCallback = null;
let retryTimer = null;
let retryDelay = RETRY_FIRST_MS;

// Every request to a source has its own time limit; a slow server with a large library can still
// need many minutes for all of them together
const STUCK_AFTER_MS = 30 * 60 * 1000;

/**
 * Register a callback that runs after every refresh that replaced the playlist.
 *
 * @param {Function} callback - Called with `{ items, timestamp, reason, changed }`: why it was
 *   refreshed and whether it has other titles than before. Errors are logged and ignored
 * @returns {Function} Unsubscribe function
 */
function onRefresh(callback) {
    refreshCallbacks.add(callback);
    return () => refreshCallbacks.delete(callback);
}

async function notifyRefreshed(reason, changed) {
    for (const callback of refreshCallbacks) {
        try {
            await callback({
                items: playlistCache.length,
                timestamp: cacheTimestamp,
                reason,
                changed,
            });
        } catch (error) {
            logger.warn('[PlaylistCache] Refresh callback failed', { error: error?.message });
        }
    }
}

/** Whether two playlists have the same titles, in any order */
function haveSameTitles(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    const idOf = item => item?.key || item?.id;
    const known = new Set(a.map(idOf));
    return b.every(item => known.has(idOf(item)));
}

/**
 * Refresh again after a refresh in which a source failed: after 15 seconds, then less and less
 * often, at least every 2 minutes, until every source answers. Off until this is called.
 *
 * @param {Function} callback - Starts the refresh, preferably of the failed sources only
 */
function enableRefreshRetries(callback) {
    retryCallback = callback;
    if (cacheTimestamp > 0 && !sourceErrors.every(e => e.minor)) planRetry();
}

/** Stop trying again (shutdown, tests). */
function stopRefreshRetries() {
    retryCallback = null;
    retryDelay = RETRY_FIRST_MS;
    clearTimeout(retryTimer);
    retryTimer = null;
}

function planRetry() {
    if (!retryCallback || retryTimer || refreshPromise) return;
    logger.info('Some media sources failed - trying again soon', {
        action: 'playlist_refresh_retry',
        seconds: Math.round(retryDelay / 1000),
    });
    retryTimer = setTimeout(() => {
        retryTimer = null;
        Promise.resolve(retryCallback?.()).catch(() => {
            /* the refresh logs its own failures */
        });
    }, retryDelay);
    retryTimer.unref?.();
    retryDelay = Math.min(RETRY_MAX_MS, retryDelay * 2);
}

// FIXED_LIMITS.TOTAL_CAP will be injected via refreshPlaylistCache parameters

/**
 * Refreshes the playlist cache with fresh media data from all sources.
 * Includes concurrency protection, stuck state recovery, and performance monitoring.
 *
 * @param {Object} options - Refresh options
 * @param {Function} options.getPlaylistMediaWrapper - Function that returns media from all sources
 * @param {Function} options.shuffleArray - Function to shuffle array in-place
 * @param {number} options.totalCap - Maximum number of items to keep in cache (FIXED_LIMITS.TOTAL_CAP)
 * @param {string} [options.reason] - 'settings' when the settings changed: a refresh that already
 *   runs has the old ones, so another one follows it. 'retry' reads the failed sources only.
 *   The callbacks of onRefresh get it as well.
 * @returns {Promise<void>} Resolves when the refresh (this one, or the one already in progress) has
 *   finished. Never rejects: a failed refresh is logged and leaves the current playlist in place.
 *
 * @example
 * await refreshPlaylistCache({
 *   getPlaylistMediaWrapper: async () => [...items],
 *   shuffleArray: (arr) => arr.sort(() => Math.random() - 0.5),
 *   totalCap: 5000
 * });
 */
async function refreshPlaylistCache(options = /** @type {any} */ ({})) {
    const { getPlaylistMediaWrapper, shuffleArray, totalCap, reason } = {
        ...lastOptions,
        reason: 'refresh',
        ...options,
    };
    lastOptions = { getPlaylistMediaWrapper, shuffleArray, totalCap };

    // Deduplication: return existing promise if refresh in progress
    // CRITICAL: Check refreshPromise first to avoid race conditions
    if (refreshPromise) {
        logger.debug('Playlist refresh already in progress - returning existing promise');
        const isPartial = currentReason === 'retry' && reason !== 'retry';
        if (reason === 'settings' || (isPartial && !runAgain)) runAgain = reason;
        else if (reason === 'manual') currentReason = reason;
        return refreshPromise;
    }
    clearTimeout(retryTimer);
    retryTimer = null;
    if (reason === 'settings') retryDelay = RETRY_FIRST_MS;

    // Set flag and create promise atomically
    isRefreshing = true;
    refreshStartTime = Date.now();

    logger.info('Starting playlist refresh', {
        action: 'playlist_refresh_start',
        timestamp: new Date().toISOString(),
    });

    // A refresh that was given up on (see isPlaylistRefreshing) can still finish later. Its result
    // is welcome, unless a refresh that started after it was faster.
    const sequence = ++lastStarted;

    /** @returns {Promise<boolean>} Whether every source answered */
    const refreshOnce = async why => {
        const startTime = process.hrtime();
        try {
            // Track memory usage before fetch
            const memBefore = process.memoryUsage();

            const result = await getPlaylistMediaWrapper({ onlyFailed: why === 'retry' });
            if (sequence < lastPublished) {
                logger.warn('[PlaylistCache] Ignoring the result of an outdated refresh');
                return true;
            }

            // Handle new format: {media: Array, errors: Array}
            let allMedia = Array.isArray(result) ? result : result.media || [];
            const aggregationErrors = Array.isArray(result) ? [] : result.errors || [];

            sourceErrors = withStart(aggregationErrors);
            missingLibraries = result?.missingLibraries || [];
            libraryCounts = result?.counts || [];

            // Log any aggregation errors
            if (aggregationErrors.length > 0) {
                logger.warn(
                    `Playlist refresh completed with ${aggregationErrors.length} source error(s)`,
                    {
                        action: 'playlist_refresh_partial_failure',
                        errors: aggregationErrors.map(e => `${e.source}: ${e.message}`),
                    }
                );
            }

            // Shuffle before applying the global cap, so it trims every source evenly
            allMedia = shuffleArray(allMedia);
            if (allMedia.length > totalCap) {
                logger.debug(
                    `[Limits] Applying global cap: trimming ${allMedia.length} -> ${totalCap}`
                );
                allMedia = allMedia.slice(0, totalCap);
            }
            const changed = !haveSameTitles(playlistCache, allMedia);
            playlistCache = allMedia;
            cacheTimestamp = Date.now();
            lastPublished = sequence;
            await notifyRefreshed(currentReason, changed);

            // Track memory usage after fetch
            const memAfter = process.memoryUsage();
            const [seconds, nanoseconds] = process.hrtime(startTime);
            const duration = seconds * 1000 + nanoseconds / 1000000;

            // Calculate memory delta
            const heapDeltaMB = Math.round((memAfter.heapUsed - memBefore.heapUsed) / 1024 / 1024);
            const rssDeltaMB = Math.round((memAfter.rss - memBefore.rss) / 1024 / 1024);

            // Log success with performance metrics
            logger.info('Playlist refresh completed', {
                action: 'playlist_refresh_complete',
                metrics: {
                    duration: `${duration.toFixed(2)}ms`,
                    itemCount: playlistCache.length,
                    memoryDelta: {
                        heapUsed: `${heapDeltaMB}MB`,
                        rss: `${rssDeltaMB}MB`,
                    },
                },
            });

            // Alert on excessive memory growth (>200MB heap delta)
            if (heapDeltaMB > 200) {
                logger.warn('Excessive memory growth during playlist refresh', {
                    action: 'playlist_memory_alert',
                    heapDeltaMB,
                    rssDeltaMB,
                    itemCount: playlistCache.length,
                    avgBytesPerItem: Math.round((heapDeltaMB * 1024 * 1024) / playlistCache.length),
                });
            }

            // Log warning if refresh was slow
            if (duration > 25000) {
                // 25 seconds threshold - realistic for large libraries with multiple servers
                logger.warn('Slow playlist refresh detected', {
                    action: 'playlist_refresh_slow',
                    duration: `${duration.toFixed(2)}ms`,
                    itemCount: playlistCache.length,
                });
            }
            return aggregationErrors.every(e => e.minor);
        } catch (error) {
            logger.error('Playlist refresh failed', {
                action: 'playlist_refresh_error',
                error: error.message,
                stack: error.stack,
            });
            // We keep the old cache in case of an error
            sourceErrors = [{ source: 'the media sources', message: error.message }];
            return false;
        }
    };

    // Create the refresh promise that others can wait for
    refreshPromise = (async () => {
        let complete = false;
        try {
            let why = reason;
            do {
                runAgain = null;
                currentReason = why;
                complete = await refreshOnce(why);
                why = runAgain;
            } while (why && sequence === lastStarted);
        } finally {
            // Always reset state, unless a newer refresh has taken over
            if (sequence === lastStarted) {
                clearRefreshState();
                logger.debug('[PlaylistCache] Refresh state cleared', {
                    cacheItems: playlistCache ? playlistCache.length : 0,
                });
                if (complete) retryDelay = RETRY_FIRST_MS;
                else planRetry();
            }
        }
    })();

    // Wait for the refresh to complete before returning
    await refreshPromise;
}

function clearRefreshState() {
    isRefreshing = false;
    refreshStartTime = null;
    refreshPromise = null;
}

/**
 * Schedules or reschedules background playlist refresh based on config.
 * Clears any existing interval before creating new one.
 *
 * @param {Object} options - Scheduling options
 * @param {number} options.intervalMinutes - Refresh interval in minutes (0 to disable)
 * @param {Function} options.refreshCallback - Function to call on each refresh cycle
 *
 * @example
 * schedulePlaylistBackgroundRefresh({
 *   intervalMinutes: 60,
 *   refreshCallback: () => refreshPlaylistCache({...})
 * });
 */
function schedulePlaylistBackgroundRefresh({ intervalMinutes, refreshCallback }) {
    try {
        const minutes = Number(intervalMinutes ?? 60);
        const intervalMs = Math.max(0, Math.round(minutes)) * 60 * 1000;

        // Clear any existing interval first
        if (global.playlistRefreshInterval) {
            try {
                clearInterval(global.playlistRefreshInterval);
            } catch (_) {
                /* ignore */
            }
            global.playlistRefreshInterval = null;
        }

        if (intervalMs > 0) {
            global.playlistRefreshInterval = setInterval(() => {
                try {
                    refreshCallback();
                } catch (_) {
                    /* fire-and-forget */
                }
            }, intervalMs);
            global.playlistRefreshInterval.unref?.();
            logger.debug(
                `Playlist background refresh scheduled every ${Math.round(minutes)} minutes.`
            );
        } else {
            logger.info('Playlist background refresh disabled (interval set to 0).');
        }
    } catch (e) {
        logger.warn('Failed to (re)schedule playlist background refresh', { error: e?.message });
    }
}

/**
 * Gets the current playlist cache and timestamp.
 * Returns null if cache hasn't been initialized yet.
 *
 * @returns {{cache: Array|null, timestamp: number, errors: Array<{source: string, message: string, type?: string, since?: string, minor?: boolean}>, missingLibraries: Array<{server: string, type: string, name: string}>, libraryCounts: Array<object>}}
 */
function getPlaylistCache() {
    return {
        cache: playlistCache,
        timestamp: cacheTimestamp,
        errors: sourceErrors,
        missingLibraries,
        libraryCounts,
    };
}

/**
 * Checks if a playlist refresh is currently in progress.
 *
 * @returns {boolean} True if refresh is in progress
 */
function isPlaylistRefreshing() {
    // Timeout-based stuck detection, see STUCK_AFTER_MS
    if (isRefreshing && refreshStartTime) {
        const refreshDuration = Date.now() - refreshStartTime;
        if (refreshDuration > STUCK_AFTER_MS) {
            logger.error(
                '[PlaylistCache] Refresh stuck for over 30 minutes - clearing stuck state',
                {
                    action: 'playlist_refresh_timeout',
                    duration: `${Math.round(refreshDuration / 1000)}s`,
                    cacheItems: playlistCache ? playlistCache.length : 0,
                }
            );
            clearRefreshState();
        }
    }

    return isRefreshing;
}

/**
 * Clears the refresh interval (useful for shutdown or testing).
 */
function clearPlaylistRefreshInterval() {
    if (global.playlistRefreshInterval) {
        try {
            clearInterval(global.playlistRefreshInterval);
        } catch (_) {
            /* ignore */
        }
        global.playlistRefreshInterval = null;
    }
}

/**
 * Gets the refresh start time (for stuck state detection).
 * @returns {number|null} Timestamp when refresh started, or null if not refreshing
 */
function getRefreshStartTime() {
    return refreshStartTime;
}

/**
 * Resets the stuck refresh state (emergency recovery).
 * Use only when you're certain a refresh is actually stuck.
 * This also clears the refresh promise to prevent waiters from hanging.
 */
function resetRefreshState() {
    logger.warn('Manual refresh state reset triggered', {
        action: 'manual_reset_refresh_state',
        wasRefreshing: isRefreshing,
        hadPromise: !!refreshPromise,
    });
    clearRefreshState();
}

/**
 * Clears the playlist cache (forces re-fetch on next request).
 * Use when configuration changes require fresh data.
 */
function clearPlaylistCache() {
    playlistCache = null;
    cacheTimestamp = 0;
}

module.exports = {
    refreshPlaylistCache,
    onRefresh,
    enableRefreshRetries,
    stopRefreshRetries,
    schedulePlaylistBackgroundRefresh,
    getPlaylistCache,
    isPlaylistRefreshing,
    clearPlaylistRefreshInterval,
    getRefreshStartTime,
    resetRefreshState,
    clearPlaylistCache,
};
