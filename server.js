// First: explains an unsupported Node.js version before a dependency fails on it
require('./lib/check-node-version').checkNodeVersion(process.version, console.error, process.exit);
const { DATA_DIR, CONFIG_FILE, IN_PROGRAM, useDataDir } = require('./config/paths');
useDataDir();

const logger = require('./utils/logger');
const fs = require('fs');
const path = require('path');
const {
    forceReloadEnv,
    initializeEnvironment,
    getAssetVersions,
    refreshAssetVersionsSync,
} = require('./lib/init');
const {
    readEnvFile,
    writeEnvFile,
    restartPM2ForEnvUpdate,
    readConfig,
    writeConfig,
    isAdminSetup,
} = require('./lib/config-helpers');
const { sseDbg, getLocalIPAddress, getAvatarPath } = require('./lib/utils-helpers');
const { cleanup: cleanupHelper } = require('./lib/server-helpers');
const { createShutdownHandler, stopWithProgram } = require('./lib/graceful-shutdown');
const { initializeWebSocketServer, initializeSSEServer } = require('./lib/realtime-server');
const {
    asyncHandler,
    createIsAuthenticated,
    createMetricsAuth,
    testSessionShim,
    createAdminAuth,
    createAdminAuthDevices,
    securityMiddleware,
    permissionsPolicyMiddleware,
    compressionMiddleware,
    corsMiddleware,
    crossSiteRequestGuard,
    applyTrustProxy,
    requestLoggingMiddleware,
} = require('./middleware');
const {
    createPlexClient,
    getPlexClient,
    getPlexLibraries,
    getPlexGenres,
    getPlexGenresWithCounts,
    getPlexQualitiesWithCounts,
    processPlexItem,
    clearPlexClients,
} = require('./lib/plex-helpers');
const {
    getJellyfinClient,
    fetchJellyfinLibraries,
    createJellyfinClient,
    getJellyfinLibraries,
    invalidateJellyfinClient,
    processJellyfinItem,
} = require('./lib/jellyfin-helpers');
const { testServerConnection } = require('./lib/server-test-helpers');
const {
    refreshPlaylistCache: refreshPlaylistCacheCore,
    onRefresh: onPlaylistRefresh,
    enableRefreshRetries,
    stopRefreshRetries,
    clearPlaylistRefreshInterval,
    schedulePlaylistBackgroundRefresh: schedulePlaylistBackgroundRefreshCore,
    getPlaylistCache,
    isPlaylistRefreshing,
    getRefreshStartTime,
    resetRefreshState,
} = require('./lib/playlist-cache');

// Force reload environment on startup to prevent PM2 cache issues
forceReloadEnv(DATA_DIR);

// Default to production when NODE_ENV is not set.
// NOTE: This runs AFTER dotenv has loaded .env, so setting NODE_ENV=development in .env still works.
if (!process.env.NODE_ENV || !String(process.env.NODE_ENV).trim()) {
    process.env.NODE_ENV = 'production';
}

// Initialize environment (directories, .env, config.json)
const { imageCacheDir, avatarDir } = initializeEnvironment(DATA_DIR, __dirname);

// Load env-derived configuration AFTER dotenv is loaded
const env = require('./config/environment');

const express = require('express');
const fetch = require('node-fetch');
const fsp = fs.promises;

// Always serve static assets directly from public/.
const publicDir = path.join(__dirname, 'public');

logger.info(`[Server] Static files served from: ${publicDir}`);

// Persist missing media server names before config.json is loaded and validated
try {
    const { migrateMediaServerNames } = require('./config/media-server-names');
    if (migrateMediaServerNames(CONFIG_FILE)) {
        logger.info('[Config Migration] Added missing "name" fields to mediaServers');
    }
} catch (e) {
    logger.warn('[Config Migration] Could not save updated config:', e.message);
}

// Only we may read the settings, displays and sessions; a killed process can leave half a file behind
const { protectPrivateFiles, removeLeftovers } = require('./utils/privateFiles');
const fileLocks = require('./utils/fileLocks');
if (!process.env.JEST_WORKER_ID) {
    protectPrivateFiles(DATA_DIR, {
        sessionsDir: process.env.SESSION_DIR || undefined,
        files: [process.env.DEVICES_STORE_PATH, process.env.PROFILES_STORE_PATH]
            .filter(Boolean)
            .map(file => path.resolve(DATA_DIR, String(file))),
    });
    const leftovers = removeLeftovers(DATA_DIR);
    if (leftovers.length) logger.info('[Startup] Removed half-written files', { files: leftovers });
}

// Import Config class instance (provides methods like getTimeout())
const config = require('./config/');
const configJson = require(CONFIG_FILE);

// Validate configuration at startup (Issue #10: Config Validation Runs Too Late)
// This ensures invalid configurations are caught before services initialize
const { validateConfig } = require('./config/validators');
const __isJestRun = !!process.env.JEST_WORKER_ID;
const __isMainModule = require.main === module;
const __shouldHardFailOnInvalidConfig = __isMainModule && !__isJestRun;
try {
    const validation = validateConfig(configJson);
    if (!validation.valid) {
        logger.error('Configuration validation failed:');
        validation.errors.forEach(err => {
            logger.error(`  - ${err.path}: ${err.message}`);
        });
        logger.error('Please fix the configuration errors in config.json and restart the server.');
        if (__shouldHardFailOnInvalidConfig) {
            process.exit(1);
        } else {
            logger.warn('[Test/Module Mode] Continuing despite invalid config.json');
        }
    }
    logger.info('Configuration validated successfully');
} catch (error) {
    logger.error('Configuration validation error:', error.message);
    logger.error('Please check your config.json file for syntax errors.');
    if (__shouldHardFailOnInvalidConfig) {
        process.exit(1);
    } else {
        logger.warn('[Test/Module Mode] Continuing despite config validation error');
    }
}

// Make writeConfig available globally for MQTT capability handlers
// Wrapper function that passes the config object automatically
global.writeConfig = newConfig => writeConfig(newConfig, config);

// Defer internal/test routes mounting until after app is created and env inspected.
// They are only mounted automatically when EXPOSE_INTERNAL_ENDPOINTS === 'true'.
let testRoutes; // will be conditionally required later (after app initialization) to avoid side effects
const pkg = require('./package.json');
const {
    FILE_WHITELIST: CFG_FILES,
    createBackup: cfgCreateBackup,
    listBackups: cfgListBackups,
    cleanupOldBackups: cfgCleanupOld,
    restoreFile: cfgRestoreFile,
    deleteBackup: cfgDeleteBackup,
    updateBackupMetadata: cfgUpdateBackupMeta,
    readScheduleConfig: cfgReadSchedule,
    writeScheduleConfig: cfgWriteSchedule,
} = require('./utils/configBackup');
const { shuffleArray } = require('./utils/array-utils');

// Asset version (can later be replaced by build hash); fallback to package.json version
const ASSET_VERSION = pkg.version || '3.0.0';

// --- Fixed hardcoded limits (not user-configurable) ---
const FIXED_LIMITS = Object.freeze({
    TOTAL_CAP: 5000, // Max total items in final playlist (increased for large game collections)
});

const LocalDirectorySource = require('./sources/local');
const { getPlaylistMedia } = require('./lib/media-aggregator');
// INTENTIONAL-TODO(new-source): If you add a new source adapter under sources/<name>.js, require it here
// const MyNewSource = require('./sources/mynew');
// Device management stores and WebSocket hub
const deviceStore = require('./utils/deviceStore');
const wsHub = require('./utils/wsHub');

// MQTT bridge manager (supports reconnect without full process restart)
const { restartMqttBridge, stopMqttBridge } = require('./lib/mqtt-bridge-manager');
global.__restartMqttBridge = restartMqttBridge;
global.__stopMqttBridge = stopMqttBridge;

const { createAnnouncer } = require('./lib/announce');
const { startSessionPollers } = require('./lib/session-pollers');
const { startSiteServer } = require('./lib/site-server');
const { startSyncTicker } = require('./lib/sync-ticker');
const app = express();
// Which proxies may tell us the client address and protocol (TRUST_PROXY). Everything that uses
// req.ip or req.secure depends on this, so it comes first.
applyTrustProxy(app);
// Headers and compression also have to cover the pages and static files below
app.use(compressionMiddleware());
app.use(securityMiddleware());
app.use(permissionsPolicyMiddleware());
app.use(corsMiddleware());
const { ApiError, NotFoundError } = require('./utils/errors.js');
const ratingCache = require('./utils/rating-cache.js');
// Device management bypass (IP allow list)
const { deviceBypassMiddleware } = require('./middleware/deviceBypass');

// Without SERVER_PORT the port in config.json counts
// @ts-ignore - Config.serverPort exists at runtime
const port = Number(process.env.SERVER_PORT) || config.serverPort || 4000;
const isDebug = env.server.debug;

// Wrapper for isAuthenticated that passes isDebug
const isAuthenticated = /** @type {import('express').RequestHandler} */ (
    createIsAuthenticated({ isDebug })
);

// Auth middleware specifically for the Prometheus /metrics endpoint (no redirects).
const metricsAuth = /** @type {import('express').RequestHandler} */ (createMetricsAuth({ logger }));

// Cache the server IP address
const serverIPAddress = getLocalIPAddress();

// Caching system
const {
    cacheManager,
    cacheMiddleware,
    initializeCache,
    CacheDiskManager,
} = require('./utils/cache');

// Metrics system (needs to be initialized before cache for integration)
const metricsManager = require('./utils/metrics');

initializeCache(logger, metricsManager);

// --- Global pre-routing middleware ---
// Attach bypass flag ASAP so downstream handlers and config responses can react.
app.use(deviceBypassMiddleware);

// Initialize cache disk manager
// @ts-ignore - Config.cache exists at runtime
const cacheDiskManager = new CacheDiskManager(imageCacheDir, config.cache || {});

// Initialize local directory support (extracted to lib/local-directory-init.js)
const { initializeLocalDirectory } = require('./lib/local-directory-init');
const localDirInit = initializeLocalDirectory({
    config,
    logger,
    port,
    getPlexClient,
    processPlexItem,
    getJellyfinClient,
    processJellyfinItem,
});
const jobQueue = localDirInit.jobQueue;
const localDirectorySource = localDirInit.localDirectorySource;
const uploadMiddleware = localDirInit.uploadMiddleware;

// Metrics middleware
const { metricsMiddleware } = require('./middleware/metrics');

// GitHub integration
const githubService = require('./utils/github');

// Session middleware setup (must come BEFORE any middleware/routes that access req.session)
app.use(require('./middleware/session')({ isDebug }));

// Changing the password logs out all browsers
app.use(require('./middleware/password-session').dropOutdatedLogin);
// A login cookie may only change things from Posterrama's own pages
app.use(crossSiteRequestGuard());

const {
    installCookie,
    requestTracking,
    debugRequestLogging,
} = require('./middleware/request-tracking');
app.use(installCookie());

app.use(requestTracking());

app.use('/api', require('./middleware/api-version')({ version: pkg.version }));

// Version 1 of the API: other names for the routes below
app.use(require('./routes/api-v1')({ app }));

if (isDebug) logger.debug('--- DEBUG MODE IS ACTIVE ---');

const {
    assetVersionQuery,
    freshAdminFiles,
    publicFiles,
    blockNextJs,
} = require('./middleware/static-files');
app.use(assetVersionQuery());
// What the API says is for who asked and for now, unless a route says otherwise
app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
});

// === FRONTEND PAGES ===
// All HTML serving routes extracted to routes/frontend-pages.js
const createFrontendPagesRouter = require('./routes/frontend-pages');
const frontendPagesRouter = createFrontendPagesRouter({
    isAdminSetup,
    isAuthenticated,
    getAssetVersions,
    ASSET_VERSION,
    logger,
    publicDir,
    getConfig: () => config,
    hasMedia: () => (getPlaylistCache().cache || []).length > 0,
    ipAddress: serverIPAddress,
});
app.use('/', frontendPagesRouter);

app.use(require('./routes/prometheus')({ metricsManager, metricsAuth }));

// Lightweight route to serve the preview page (friendly URL)
// EXTRACTED to routes/frontend-pages.js

// Rate Limiting (Selective)
// Rate limiters removed from general endpoints (/api/*, /get-media, /image) as they caused
// 429 errors during normal usage. Posterrama is a private application with trusted clients.
// Retained only for critical device management endpoints to prevent abuse.
const { createRateLimiter, authLimiter } = require('./middleware/rateLimiter');

// Lightweight template injection for admin.html to stamp asset version
// EXTRACTED to routes/frontend-pages.js

/**
 * @swagger
 * /:
 *   get:
 *     summary: Serve main application HTML
 *     description: >
 *       Serves the main application HTML with asset version stamping for cache busting.
 *       Injects the ASSET_VERSION into the HTML template before serving.
 *     tags: ['Frontend']
 *     responses:
 *       200:
 *         description: Main application HTML
 *         content:
 *           text/html:
 *             schema:
 *               type: string
 * /index.html:
 *   get:
 *     summary: Serve main application HTML (alternative route)
 *     description: Alternative route for main application HTML with asset version stamping
 *     tags: ['Frontend']
 *     responses:
 *       200:
 *         description: Main application HTML
 *         content:
 *           text/html:
 *             schema:
 *               type: string
 */
// Serve main index.html with automatic asset versioning
// Add metrics collection middleware
app.use(metricsMiddleware);

// Add user context middleware for enhanced logging
const { userContextMiddleware } = require('./middleware/user-context');
app.use(userContextMiddleware);

// Input Validation Middleware and Endpoints
const {
    validateGetConfigQuery,
    validateGetMediaQuery,
    validateImageQuery,
    validateMediaKeyParam,
} = require('./middleware/validate');

// asyncHandler now imported from middleware/

/**
 * @swagger
 * /api/_internal/health-debug:
 *   get:
 *     summary: Internal health debug info
 *     description: Returns lightweight diagnostic info for internal tooling (excluded from public spec).
 *     x-internal: true
 *     tags: ['Testing']
 *     responses:
 *       200:
 *         description: Internal diagnostic info
 */
app.get('/api/_internal/health-debug', (req, res) => {
    res.json({ ok: true, ts: Date.now(), pid: process.pid });
});

// Loose images and videos in the local library, e.g. /local-media/posters/My%20Movie.jpg
app.use(
    require('./routes/local-media')({
        getSource: () => (config.localDirectory?.enabled ? localDirectorySource : null),
    })
);

// Pictures of the owner that come by once every so many titles
app.use(require('./routes/own-posters')({ config, isAuthenticated, asyncHandler, cacheManager }));

app.use(require('./routes/local-packs')({ config, localDirectorySource, asyncHandler }));

const adminFilterPreviewRouter = require('./routes/admin-filter-preview')({
    config,
    isAuthenticated,
    asyncHandler,
    isDebug,
    getPlexClient,
    getPlexLibraries,
    getJellyfinClient,
    getJellyfinLibraries,
});
app.use(adminFilterPreviewRouter);

app.use(require('./routes/admin-validate')());

// Apply query parameter validation to media endpoints

// === METRICS & TESTING ROUTES ===
// Extracted to routes/metrics-testing.js
const createMetricsTestingRouter = require('./routes/metrics-testing');
const metricsTestingRouter = createMetricsTestingRouter({ metricsManager, isAuthenticated });
app.use('/', metricsTestingRouter);

// Source error metrics routes (Issue #97)
const createSourceErrorMetricsRouter = require('./routes/source-error-metrics');
const sourceErrorMetricsRouter = createSourceErrorMetricsRouter({ isAuthenticated });
app.use('/', sourceErrorMetricsRouter);

app.use(require('./routes/admin-metrics-config')({ metricsManager, isAuthenticated }));

// Frontend legacy redirects and admin assets extracted to routes/frontend-pages.js

// Redirect routes for legacy HTML paths (setup.html, login.html, 2fa-verify.html)
// and cache-busted admin assets (admin.css, admin.js) extracted to routes/frontend-pages.js

const { cacheMiddleware: apiCacheMiddleware, apiCache } = require('./middleware/cache');

// Register apiCache globally for cleanup
global.apiCacheInstance = apiCache;

// logs.html redirect extracted to routes/frontend-pages.js

// Disable ALL caching for admin files - they must ALWAYS be fresh
app.use(freshAdminFiles());

// Serve static files from public/
// Some pages or browsers may request /favicon.png; redirect to the canonical favicon.ico
app.get('/favicon.png', (req, res) => {
    res.redirect(302, '/favicon.ico');
});

// iOS/Safari will probe these defaults even if we provide explicit <link rel="apple-touch-icon"> tags.
app.get(['/apple-touch-icon.png', '/apple-touch-icon-precomposed.png'], (req, res) => {
    res.redirect(302, '/icons/icon-192x192.png?v=2');
});
app.use(publicFiles(publicDir));

app.use(blockNextJs());

// NOTE: cache-busted static assets are handled via express.static setHeaders above.
app.use(express.urlencoded({ extended: true })); // For parsing form data
// What a screen sends is small, and anybody at home can send it
// The picture that a screen sends of itself; the rest of what screens send is small
app.use('/api/devices/picture', express.json({ limit: '6mb' }));
app.use('/api/devices', express.json({ limit: '200kb' }));
app.use('/csp-report', express.json({ limit: '50kb' }));
app.use(express.json({ limit: '10mb' })); // For parsing JSON payloads
app.use('/api/admin', require('./middleware/text-fields')());

app.use(requestLoggingMiddleware());
// Admin guard alias (module-scope so routes outside feature blocks can use it)
const adminAuth = /** @type {import('express').RequestHandler} */ (
    createAdminAuth({ isAuthenticated })
);
const adminAuthDevices = createAdminAuthDevices({ adminAuth });

// --- Profile Photo (Avatar) Routes ---
// Modularized profile photo upload/retrieval/deletion
const createProfilePhotoRouter = require('./routes/profile-photo');
const profilePhotoRouter = createProfilePhotoRouter({
    adminAuth,
    getAvatarPath,
    avatarDir,
});
app.use('/', profilePhotoRouter);

// === RATING & QUALITY HELPERS ===
// Helper functions for admin endpoints that use ratings utilities
const ratingsUtil = require('./utils/ratings');

async function getJellyfinQualitiesWithCounts(serverConfig) {
    return ratingsUtil.getJellyfinQualitiesWithCounts({
        serverConfig,
        getJellyfinClient,
        getJellyfinLibraries,
        isDebug,
        logger,
    });
}

// === PUBLIC API ROUTES ===
// Extracted to routes/public-api.js
const createPublicApiRouter = require('./routes/public-api');
const publicApiRouter = createPublicApiRouter({
    config,
    logger,
    ratingCache,
    githubService,
    asyncHandler,
    isAuthenticated,
    ratingsUtil: require('./utils/ratings'),
    getJellyfinClient,
    getJellyfinLibraries,
    getPlexClient,
    readConfig,
    isDebug,
});
app.use('/', publicApiRouter);

// === ADMIN CONFIG ROUTES ===
// Extracted to routes/admin-config.js
const createAdminConfigRouter = require('./routes/admin-config');
const adminConfigRouter = createAdminConfigRouter({
    config,
    logger,
    isDebug,
    cacheDiskManager,
    readConfig,
    readEnvFile,
    writeConfig,
    writeEnvFile,
    restartPM2ForEnvUpdate,
    schedulePlaylistBackgroundRefresh,
    refreshMedia: () => {
        clearMediaCounts();
        return refreshPlaylistCache({ reason: 'settings' });
    },
    wsHub,
    cacheManager,
    apiCache,
    ApiError,
    asyncHandler,
    isAuthenticated,
    createPlexClient,
    createJellyfinClient,
    getOwnPorts: () =>
        runningServers.map(one => /** @type {any} */ (one.address())?.port).filter(Boolean),
    // Made further down
    broadcastAdminEvent: (event, payload) => broadcastAdminEvent(event, payload),
    serverIPAddress,
    port,
});
app.use('/', adminConfigRouter);

// === QUALITY & RATINGS ROUTES ===
// Extracted to routes/quality-ratings.js
const createQualityRatingsRouter = require('./routes/quality-ratings');
const qualityRatingsRouter = createQualityRatingsRouter({
    logger,
    isDebug,
    readConfig,
    asyncHandler,
    isAuthenticated,
    getPlexQualitiesWithCounts,
    getJellyfinQualitiesWithCounts,
});
app.use('/', qualityRatingsRouter);

// === ADMIN LIBRARY ROUTES ===
// Extracted to routes/admin-libraries.js
const createAdminLibrariesRouter = require('./routes/admin-libraries');
const adminLibrariesRouter = createAdminLibrariesRouter({
    logger,
    isDebug,
    readConfig,
    asyncHandler,
    isAuthenticated,
    ApiError,
    createJellyfinClient,
    fetchJellyfinLibraries,
    getPlexGenres,
    getPlexGenresWithCounts,
});
app.use('/', adminLibrariesRouter);

// === ADMIN CACHE ROUTES ===
// Extracted to routes/admin-cache.js
const createAdminCacheRouter = require('./routes/admin-cache');
const adminCacheRouter = createAdminCacheRouter({
    logger,
    asyncHandler,
    adminAuth,
});
app.use('/', adminCacheRouter);
// Initialize cache references (must be done after apiCache is created)
// @ts-ignore - Custom method on router
adminCacheRouter.initCacheReferences(cacheManager, apiCache);

// === ADMIN LOGS ROUTES ===
// Extracted to routes/admin-logs.js
const adminLogsRouter = require('./routes/admin-logs');
// @ts-ignore - Express router overload with middleware
app.use('/api/admin', isAuthenticated, adminLogsRouter);

// === ADMIN PERFORMANCE ROUTES ===
// Extracted to routes/admin-performance.js
const createAdminPerformanceRouter = require('./routes/admin-performance');
const adminPerformanceRouter = createAdminPerformanceRouter({
    logger,
    metricsManager,
    cacheManager,
    apiCache, // API response cache (for hit rate metrics)
    wsHub,
    config,
    asyncHandler,
    adminAuth,
});
app.use('/', adminPerformanceRouter);

app.use(require('./routes/plex-music')({ config, adminAuth }));

app.use(require('./routes/csp-report')());

app.use(require('./routes/admin-api-cache')({ isAuthenticated }));

app.use(require('./routes/api-docs')({ publicDir }));

// General request logger for debugging
if (isDebug) {
    app.use(debugRequestLogging());
}

// Browser error reports
app.use(require('./routes/telemetry')());

/** Forget the counts that the admin shows with the libraries and filters */
function clearMediaCounts() {
    // @ts-ignore - Custom method on router
    adminFilterPreviewRouter.clearCounts();
    // @ts-ignore - Custom method on router
    adminConfigRouter.clearLibrariesCache();
    // @ts-ignore - Custom method on router
    publicApiRouter.clearRatings().catch(error => {
        logger.warn('Could not drop the stored age ratings', { error: error?.message });
    });
}

onPlaylistRefresh(({ reason, changed }) => {
    // Cached /get-media answers describe the previous playlist
    apiCache.clear();
    clearMediaCounts();
    // Screens look for new titles once per refresh interval. Do not let them wait that long when
    // the admin chose other titles, or when a source that was away is back.
    if (reason === 'settings' || reason === 'manual' || (reason === 'retry' && changed)) {
        wsHub.broadcast({ kind: 'media-updated', payload: {} });
    }
});

// --- Main Data Aggregation ---

/**
 * Legacy wrapper for getPlaylistMedia that injects dependencies.
 * This maintains backward compatibility while using the extracted module.
 * @param {{onlyFailed?: boolean}} [options] - onlyFailed: read only the sources that failed
 * @returns {Promise<Array>} Array of media items from all sources
 */
async function getPlaylistMediaWrapper({ onlyFailed = false } = {}) {
    // @ts-ignore - Returns {media, errors} object, not array
    return getPlaylistMedia({
        config,
        processPlexItem,
        shuffleArray,
        localDirectorySource,
        logger,
        isDebug,
        onlyFailed,
    });
}

/**
 * Wrapper for refreshPlaylistCache that injects dependencies.
 * @param {{reason?: 'refresh'|'settings'|'files'|'manual'|'retry'}} [options]
 */
async function refreshPlaylistCache({ reason = 'refresh' } = {}) {
    return refreshPlaylistCacheCore({
        reason,
        getPlaylistMediaWrapper,
        shuffleArray,
        totalCap: FIXED_LIMITS.TOTAL_CAP,
    });
}

/**
 * Wrapper for schedulePlaylistBackgroundRefresh that injects dependencies.
 */
function schedulePlaylistBackgroundRefresh() {
    return schedulePlaylistBackgroundRefreshCore({
        // @ts-ignore - Config.backgroundRefreshMinutes exists at runtime
        intervalMinutes: config.backgroundRefreshMinutes,
        refreshCallback: () => refreshPlaylistCache(),
    });
}

// --- Admin Panel Logic ---

// --- Admin Panel Routes ---

// Note: Admin v2 is now served exclusively at /admin; legacy /admin2 routes removed

app.use(require('./routes/admin-redirects')({ isAuthenticated }));

// --- API Endpoints ---

// Health check routes (modularized)
app.use('/', require('./routes/health'));

// Device Profiles management routes
const createProfilesRouter = require('./routes/profiles');
app.use('/api/profiles', createProfilesRouter({ adminAuth, cacheManager }));

// An evening at the cinema on the chosen screens
app.use(
    require('./routes/film-night')({
        config,
        isAuthenticated,
        asyncHandler,
        cacheManager,
        turnOn: async id => {
            const server = require('./lib/players').homeAssistantServer(config);
            if (!server) throw new Error('Home Assistant is not connected');
            await require('./services/homeAssistant').turnOnScene(server, id);
        },
    })
);
app.use(require('./routes/film-night-lights')({ config, isAuthenticated, asyncHandler }));

// For the app on the phone: guests vote for a film, and the films for the diary
app.use(require('./routes/ballot')({ isAuthenticated }));
// And to start a film on a player, or ask Radarr for one that is not there
app.use(
    require('./routes/play')({
        config,
        isAuthenticated,
        asyncHandler,
        getJellyfinClient,
        getTitles: () => getPlaylistCache().cache,
    })
);
app.use(require('./routes/wanted')({ config, isAuthenticated }));
// Who plays in a film, and the films that were stopped halfway
app.use(
    require('./routes/cast')({
        config,
        isAuthenticated,
        asyncHandler,
        getJellyfinClient,
        getTitles: () => getPlaylistCache().cache,
    })
);

// Posterrama Front Row: extras in a signed file of their own, for who has a licence
const frontRow = require('./lib/front-row/start')({
    config,
    isAuthenticated,
    cacheManager,
    getTitles: () => getPlaylistCache().cache,
    onRefresh: onPlaylistRefresh,
    getPort: () => port,
});
app.use(require('./routes/front-row')({ frontRow, isAuthenticated }));
app.use(frontRow.router);

// Public configuration route (modularized)
const createConfigPublicRouter = require('./routes/config-public');
const profilesStore = require('./utils/profilesStore');
// And for its settings
app.use(
    require('./routes/settings-form')({
        isAuthenticated,
        asyncHandler,
        readConfig,
        deviceStore,
        profilesStore,
        hasLiving: () => frontRow.hasPage('living-page.js'),
    })
);
app.use(
    '/get-config',
    createConfigPublicRouter({
        config,
        validateGetConfigQuery,
        cacheMiddleware,
        isDebug,
        deviceStore,
        profilesStore,
        frontRow,
    })
);

// Authentication routes (modularized)
const createAuthRouter = require('./routes/auth');
const authRouter = createAuthRouter({
    isAdminSetup,
    isInUse: () => (config.mediaServers || []).some(server => server?.enabled),
    writeEnvFile,
    restartPM2ForEnvUpdate,
    isDebug,
    isAuthenticated,
    authLimiter,
    asyncHandler,
    ApiError,
});
// Mount auth pages under /admin and API routes at root
app.use('/admin', authRouter);
app.use('/', authRouter);

// Device management routes (modularized, feature-flagged)
// Device management is always enabled.
// Bypass behavior is handled separately via IP allow list and client-side skip flows.
// All screens of a house can share one address, and come on together after a power cut
const deviceRegisterLimiter = createRateLimiter(
    60 * 1000,
    60,
    'Too many device registrations from this IP, please try again later.'
);
const devicePairClaimLimiter = createRateLimiter(
    60 * 1000,
    10,
    'Too many pairing attempts from this IP, please try again later.'
);
// Second line of defence that ignores X-Forwarded-For, which anybody at home can make up: counts wrong
// codes per network connection. All screens behind one proxy share it, so it is wide and soon over.
const failedPairLimiter = createRateLimiter(
    60 * 1000,
    30,
    'Too many wrong pairing codes, please try again in a minute.',
    {
        skipSuccessfulRequests: true,
        standardHeaders: false,
        keyGenerator: req => String(req.socket?.remoteAddress || 'unknown'),
    }
);

// Somebody who holds a button of the remote control down sends many, and no more than this
const ownLookLimiter = createRateLimiter(
    60 * 1000,
    240,
    'Too many changes at once, please try again in a minute.'
);

const createDevicesRouter = require('./routes/devices');
/** For the film cards, before somebody chooses them */
function prepareFilmCards() {
    void mediaRouter.prepareFilmCards();
}
app.use(
    '/api/devices',
    createDevicesRouter({
        deviceStore,
        wsHub,
        adminAuth,
        adminAuthDevices,
        testSessionShim,
        deviceBypassMiddleware,
        deviceRegisterLimiter,
        devicePairClaimLimiter: [devicePairClaimLimiter, failedPairLimiter],
        ownLookLimiter,
        onMenu: prepareFilmCards,
        replaceScreen: frontRow.replaceScreen,
        asyncHandler,
        ApiError,
        logger,
        isDebug,
        config,
    })
);

// Media routes (modularized)
const createMediaRouter = require('./routes/media');
const mediaRouter = createMediaRouter({
    config,
    isChosen: async key => {
        const own = (await deviceStore.getAll()).map(device => device.settingsOverride);
        return JSON.stringify([config.config, own, await profilesStore.getAll()]).includes(
            JSON.stringify(key)
        );
    },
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
    getRefreshStartTime,
    resetRefreshState,
    refreshPlaylistCache,
    readConfig,
    cacheDiskManager,
    validateGetMediaQuery,
    validateMediaKeyParam,
    validateImageQuery,
    apiCacheMiddleware,
});
app.use('/', mediaRouter);
// Reading every film takes seconds, so screens with film cards find them ready
onPlaylistRefresh(async () => {
    const own = (await deviceStore.getAll()).map(device => device.settingsOverride);
    const everywhere = JSON.stringify([config.wallartMode, own, await profilesStore.getAll()]);
    if (everywhere.includes('"layoutVariant":"filmCards"')) prepareFilmCards();
});

app.use(require('./routes/trailer')({ config, logger, getPlexClient }));

// QR code generation route (modularized)
const createQRRouter = require('./routes/qr');
app.use('/', createQRRouter({ isAuthenticated }));

// Admin observable routes (logs, events/SSE, notifications, test utilities) - modularized
const createAdminObservableRouter = require('./routes/admin-observable');
const adminObservable = createAdminObservableRouter({
    isAuthenticated,
    asyncHandler,
    logger,
    writeEnvFile,
    broadcastAdminEvent: null, // Will be set after initialization
    sseDbg,
});
const { router: adminObservableRouter, adminSseClients, broadcastAdminEvent } = adminObservable;
// Store globally for backward compatibility with SSE broadcaster
global.adminSseClients = adminSseClients;
app.use('/', adminObservableRouter);

// Config backups routes (modularized)
const createConfigBackupsRouter = require('./routes/config-backups');
const { createRestorePreparer } = require('./lib/apply-restored-file');
const prepareRestore = createRestorePreparer({
    rootDir: DATA_DIR,
    config,
    logger,
    clearCaches: () => {
        cacheManager.clear();
        apiCache.clear();
        clearPlexClients();
        invalidateJellyfinClient();
    },
    schedulePlaylistRefresh: schedulePlaylistBackgroundRefresh,
    refreshPlaylist: () => refreshPlaylistCache({ reason: 'settings' }),
    restartMqtt: restartMqttBridge,
    restartFrontRow: () => frontRow.begin({ atStart: false }),
    reloadDisplays: () =>
        wsHub.broadcast({ kind: 'command', type: 'core.mgmt.reload', payload: {} }),
});
const configBackupsRouter = createConfigBackupsRouter({
    prepareRestore,
    isAuthenticated,
    logger,
    CFG_FILES,
    cfgListBackups,
    cfgCreateBackup,
    cfgCleanupOld,
    cfgRestoreFile,
    cfgDeleteBackup,
    cfgUpdateBackupMeta,
    cfgReadSchedule,
    cfgWriteSchedule,
    broadcastAdminEvent,
    deviceStore,
    profilesStore,
    cacheManager,
});
app.use('/', configBackupsRouter);

app.use(require('./routes/app-info')({ app, assetVersion: ASSET_VERSION }));

app.use(require('./routes/admin-restart')({ adminAuth }));

// === LOCAL DIRECTORY ROUTES ===
// Extracted to routes/local-directory.js
const createLocalDirectoryRouter = require('./routes/local-directory');
const localDirectoryRouter = createLocalDirectoryRouter({
    logger,
    config,
    express,
    asyncHandler,
    isAuthenticated,
    isDebug,
    localDirectorySource,
    jobQueue,
    uploadMiddleware,
    cacheManager,
    refreshPlaylistCache,
    fs,
    path,
    getPlexClient,
    getJellyfinClient,
});
app.use('/', localDirectoryRouter);

// --- Device bypass status endpoint (public) ---
// Lightweight probe so clients can quickly decide to skip device management boot sequence.

// ============================================================================
// ADMIN API ENDPOINTS
// ============================================================================

app.use(
    require('./routes/admin-password')({
        isAuthenticated,
        asyncHandler,
        isDebug,
        writeEnvFile,
    })
);

app.use(require('./routes/admin-status')({ isAuthenticated, asyncHandler, cacheManager }));

app.use(require('./routes/admin-updates')({ isAuthenticated, asyncHandler, isDebug }));

app.use(require('./routes/admin-system-load')({ isAuthenticated, asyncHandler, metricsManager }));

app.use(
    require('./routes/admin-refresh-media')({
        isAuthenticated,
        asyncHandler,
        isDebug,
        cacheManager,
        getPlaylistCache,
        isPlaylistRefreshing,
        refreshPlaylistCache,
    })
);

app.use(
    require('./routes/admin-mqtt')({
        config,
        isAuthenticated,
        asyncHandler,
        isDebug,
        deviceStore,
    })
);

app.use(
    require('./routes/admin-refresh-state')({
        config,
        isAuthenticated,
        asyncHandler,
        getPlaylistCache,
        isPlaylistRefreshing,
        getRefreshStartTime,
        resetRefreshState,
    })
);

app.use(
    require('./routes/admin-storage')({
        config,
        isAuthenticated,
        asyncHandler,
        isDebug,
        readConfig,
        cacheManager,
        apiCache,
        cacheDiskManager,
    })
);

app.use(
    require('./routes/admin-api-key')({ isAuthenticated, asyncHandler, isDebug, writeEnvFile })
);

// Admin observable routes (logs, events/SSE, notifications) - modularized: see routes/admin-observable.js

// What is playing now: full details for admins, a reduced version for displays
app.use(
    require('./routes/sessions')({
        config,
        isAuthenticated,
        asyncHandler,
        deviceStore,
        profilesStore,
        getPoller: source =>
            ({
                plex: global.__posterramaSessionsPoller,
                jellyfin: global.__posterramaJellyfinSessionsPoller,
                players: global.__posterramaPlayerSessions,
            })[source],
    })
);

app.use(
    require('./routes/plex-users')({
        config,
        isAuthenticated,
        asyncHandler,
        getPlexClient,
        getJellyfinClient,
    })
);

app.use(
    require('./routes/players')({
        config,
        isAuthenticated,
        asyncHandler,
        getPlexClient,
        getJellyfinClient,
    })
);

app.use(
    require('./routes/admin-debug')({ isAuthenticated, asyncHandler, isDebug, getPlaylistCache })
);

/** HTTP servers to stop on shutdown */
const runningServers = [];
/** Tells the apps for TVs where this Posterrama is */
let announcer = null;

// Start the server only if this script is run directly (e.g., `node server.js`)
// and not when it's imported by another script (like our tests).
if (require.main === module) {
    // Pre-load asset versions synchronously on startup to ensure they're available immediately
    logger.info('Pre-loading asset versions...');
    try {
        refreshAssetVersionsSync(__dirname);
        logger.info(`Asset versions pre-loaded`);
    } catch (err) {
        logger.warn('Failed to pre-load asset versions:', err.message);
    }

    // Pre-populate cache before starting the server to prevent race conditions
    logger.info('Performing initial playlist fetch before server startup...');

    // A source that is not up yet gets another chance long before the next scheduled refresh
    enableRefreshRetries(() => refreshPlaylistCache({ reason: 'retry' }));

    const STARTUP_FETCH_TIMEOUT_MS = Math.max(5000, env.performance.startupFetchTimeoutMs);

    const startupFetch = Promise.race([
        refreshPlaylistCache()
            .then(() => 'ok')
            .catch(err => ({ error: err })),
        new Promise(resolve => setTimeout(() => resolve('timeout'), STARTUP_FETCH_TIMEOUT_MS)),
    ]);

    startupFetch.then(result => {
        const { cache: playlistCache } = getPlaylistCache();
        if (result === 'ok') {
            if (playlistCache && playlistCache.length > 0) {
                logger.info(
                    `Initial playlist fetch complete. ${playlistCache.length} items loaded.`
                );
            } else {
                logger.warn(
                    'Initial playlist fetch returned no media. The app will run and populate after the next refresh.'
                );
            }
        } else if (result === 'timeout') {
            logger.warn(
                `Initial playlist fetch is taking too long (> ${STARTUP_FETCH_TIMEOUT_MS}ms). Starting server now and continuing refresh in background.`
            );
        } else if (result && result.error) {
            logger.error('Initial playlist fetch failed during startup:', result.error);
        }

        // Start the server regardless of the initial fetch outcome
        const httpServer = app.listen(port, async () => {
            // Before anything that takes time, or screens that connect at once are turned away
            initializeWebSocketServer({ httpServer, wsHub, deviceStore, logger });
            logger.info(`posterrama.app is listening on http://localhost:${port}`);
            if (isDebug)
                logger.debug(`Debug endpoint is available at http://localhost:${port}/admin/debug`);

            logger.info('Server startup complete - media cache is ready');

            // Ensure local media directory structure exists on startup
            // This is critical - we should ALWAYS have these directories, even if local source is disabled
            // Create a temporary instance just for directory creation if needed
            try {
                if (!localDirectorySource) {
                    // Local source disabled, but we still need the directory structure
                    // @ts-ignore - LocalDirectorySource expects specific config structure
                    const tempSource = new LocalDirectorySource(
                        config.localDirectory || { rootPath: 'media', enabled: false }
                    );
                    await tempSource.createDirectoryStructure();
                    logger.info(
                        'Local media directory structure ensured on startup (source disabled)',
                        {
                            rootPath: tempSource.rootPath,
                        }
                    );
                } else {
                    await localDirectorySource.createDirectoryStructure();
                    // Files that are put in the folder by hand show up by themselves
                    await localDirectorySource.startFileWatcher();
                    logger.info('Local media directory structure ensured on startup', {
                        rootPath: localDirectorySource.rootPath,
                    });
                }
            } catch (e) {
                logger.error('Failed to ensure local media directory structure on startup:', {
                    error: e?.message,
                    stack: e?.stack,
                });
            }

            // Schedule background refresh based on config
            schedulePlaylistBackgroundRefresh();

            // Schedule automated config backups
            try {
                // @ts-ignore - Custom method on router
                await configBackupsRouter.scheduleConfigBackups();
            } catch (e) {
                logger.warn('Failed to initialize config backup scheduler:', e?.message || e);
            }

            // Files that updates up to version 4.9.0 left writable for every user
            require('./utils/updater')
                .repairPermissions()
                .catch(error =>
                    logger.warn('Permissions of the app files not repaired', {
                        error: error.message,
                    })
                );

            // Set up automatic cache cleanup - use configurable interval
            // @ts-ignore - Config.cache exists at runtime
            if (config.cache?.autoCleanup !== false) {
                // @ts-ignore - Config.cache exists at runtime
                const cleanupIntervalMinutes = config.cache?.cleanupIntervalMinutes || 15;
                const cacheCleanupInterval = cleanupIntervalMinutes * 60 * 1000;
                global.cacheCleanupInterval = setInterval(async () => {
                    try {
                        const cleanupResult = await cacheDiskManager.cleanupCache();
                        if (cleanupResult.cleaned && cleanupResult.deletedFiles > 0) {
                            logger.info('Scheduled cache cleanup performed', {
                                trigger: 'scheduled',
                                deletedFiles: cleanupResult.deletedFiles,
                                freedSpaceMB: cleanupResult.freedSpaceMB,
                            });
                        }
                    } catch (cleanupError) {
                        logger.warn('Scheduled cache cleanup failed', {
                            error: cleanupError.message,
                            trigger: 'scheduled',
                        });
                    }
                }, cacheCleanupInterval);
                logger.debug(
                    `Automatic cache cleanup scheduled every ${cleanupIntervalMinutes} minutes.`
                );
            }
        });
        runningServers.push(httpServer);
        // Right away: the 'listening' callback above never runs when the port is taken
        httpServer.on('error', err => {
            const { code, message, stack } = /** @type {NodeJS.ErrnoException} */ (err);
            if (code === 'EADDRINUSE') {
                logger.error('Failed to start server: port already in use', {
                    port,
                    code,
                    message,
                    hint: 'Another process is already listening on this port. Stop it or change SERVER_PORT in .env or serverPort in config.json.',
                });
            } else {
                logger.error('Failed to start server: listen error', {
                    port,
                    code,
                    message,
                    stack,
                });
            }

            // Exit so process managers (PM2/systemd) can handle restart/backoff
            process.exit(1);
        });
        // SSE route is registered earlier (before 404 handler)

        // Initialize MQTT bridge if enabled
        (async () => {
            try {
                if (typeof global.__restartMqttBridge === 'function') {
                    await global.__restartMqttBridge('startup');
                }
            } catch (e) {
                logger.error('Failed to initialize MQTT bridge:', e);
            }
        })();

        startSessionPollers({
            config,
            getPlexClient,
            getJellyfinClient,
            getTitles: () => getPlaylistCache().cache,
        });

        // Start sync-tick broadcaster even if initial fetch failed
        startSyncTicker({ config, profilesStore });
    });

    // Note: The rest of the startup logic (intervals, cleanup) will be moved inside the app.listen callback

    frontRow.begin();
    process.on('uncaughtException', error => {
        if (frontRow.blame(error)) return;
        // As Node.js does without this handler
        console.error(error);
        process.exit(1);
    });

    startSiteServer({ config, port, publicDir, isDebug, runningServers });

    announcer = createAnnouncer({
        isOn: () => config.toJSON()?.announce?.enabled !== false,
        port,
        version: pkg.version,
        logger,
    });
    void announcer.start();
}

// Cleanup function for proper shutdown and test cleanup
function cleanup() {
    cleanupHelper({ logger, cacheManager, cacheDiskManager, metricsManager });
}

// Export cleanup function for tests
// @ts-ignore - Custom property on Express app
app.cleanup = cleanup;

// Handle process termination (only when running as the entrypoint, not when imported by Jest)
if (!__isJestRun && require.main === module) {
    const shutdown = createShutdownHandler({
        logger,
        getServers: () => runningServers,
        stop: [
            () => global.__posterramaSessionsPoller?.stop(),
            () => global.__posterramaJellyfinSessionsPoller?.stop(),
            () => global.__posterramaPlayerSessions?.stop(),
            () => clearInterval(global.__posterramaSyncTicker),
            stopRefreshRetries,
            clearPlaylistRefreshInterval,
            () => localDirectorySource?.stopFileWatcher(),
            () => frontRow.stop(),
            () => announcer?.stop(),
        ],
        flush: [
            () => deviceStore.flush?.(),
            () => profilesStore.flush?.(),
            () => fileLocks.configFile.idle(),
            () => fileLocks.envFile.idle(),
        ],
        disconnect: [() => global.__stopMqttBridge?.('shutdown')],
        cleanup,
    });
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
    if (IN_PROGRAM) stopWithProgram(shutdown);
}

// --- Admin SSE: /api/admin/events (logs + alerts) ---
// Register BEFORE the 404 handler so it isn't shadowed.
try {
    initializeSSEServer();
} catch (e) {
    logger.warn('[SSE] init failed', e?.message || e);
}

// Conditionally mount internal test routes late (after all core middleware) to avoid affecting production
if (env.server.exposeInternalEndpoints) {
    try {
        // Lazy require only when needed
        testRoutes = require('./test-support/test-endpoints');
        app.use(testRoutes);
        logger.debug?.('[init] internal test routes mounted (EXPOSE_INTERNAL_ENDPOINTS)');
    } catch (e) {
        logger.warn('[init] failed to mount internal test routes', { error: e.message });
    }
}

// Error handling middleware (must be last)
const { errorHandler, notFoundHandler } = require('./middleware/errorHandler');

// Handle 404 for unmatched routes
app.use(notFoundHandler);

// Centralized error handler
app.use(errorHandler);

// Export the app instance so that it can be imported and used by Supertest in our tests.
module.exports = app;
module.exports.testServerConnection = testServerConnection;
