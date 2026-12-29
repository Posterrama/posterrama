/**
 * Admin Configuration Routes
 * Server configuration management and connection testing endpoints
 */

const express = require('express');
const path = require('path');
const fs = require('fs');
const deepMerge = require('../utils/deep-merge');
const { replaceDays } = require('../utils/display-schedule');
const fileLocks = require('../utils/fileLocks');
const { findPortProblem } = require('../utils/portCheck');
const { findMissingLibraries } = require('../lib/source-utils');
const { RESTART_CONFIG_KEYS } = require('../lib/apply-restored-file');
const { connectionProblem } = require('../lib/connection-problem');
const ArrSource = require('../sources/arr');
const { normalizeCinematicTransitions } = require('../utils/cinema-transition-compat');
const {
    assertEnvValues,
    getServerConfig,
    getStoredSecret,
    isSecretPlaceholder,
    resolveSecret,
} = require('../lib/config-helpers');

const CONFIG_SCHEMA_PATH = path.join(__dirname, '..', 'config.schema.json');

// Checkbox in the admin UI -> category in config.json
const STREAMING_CATEGORIES = {
    netflix: 'streaming_netflix',
    disney: 'streaming_disney',
    prime: 'streaming_prime',
    hbo: 'streaming_hbo',
    hulu: 'streaming_hulu',
    apple: 'streaming_apple',
    paramount: 'streaming_paramount',
    crunchyroll: 'streaming_crunchyroll',
    newReleases: 'streaming_new_releases',
};

/**
 * Convert the admin UI's streaming settings to config.json entries. Switching the feature off
 * keeps the chosen providers, region and minimum rating as entries with enabled: false.
 */
function streamingObjectToArray(settings) {
    return Object.entries(STREAMING_CATEGORIES)
        .filter(([provider]) => settings[provider])
        .map(([, category]) => ({
            enabled: !!settings.enabled,
            category,
            watchRegion: settings.region || 'US',
            minRating: settings.minRating || 0,
        }));
}

/** Reverse of streamingObjectToArray, for the admin UI. */
function streamingArrayToObject(entries, maxItems) {
    const sources = entries.filter(s => s && typeof s === 'object');
    const active = sources.filter(s => s.enabled);
    // While the feature is on, only its enabled providers count. While it is off, the entries
    // are the choices to come back to.
    const relevant = active.length ? active : sources;
    const categories = new Set(relevant.map(s => s.category));
    return {
        enabled: active.length > 0,
        region: relevant[0]?.watchRegion || 'US',
        maxItems,
        minRating: relevant[0]?.minRating || 0,
        ...Object.fromEntries(
            Object.entries(STREAMING_CATEGORIES).map(([key, category]) => [
                key,
                categories.has(category),
            ])
        ),
    };
}

const rommProblem = (error, url) =>
    connectionProblem(error, {
        name: 'RomM',
        secret: 'username or the password',
        address: String(url || '').replace(/^https?:\/\//i, ''),
        canTrust: true,
    });

/**
 * Put stored secrets back where the client sent a mask, marker or boolean instead of one.
 * Mutates nextConfig.
 */
function restoreStoredSecrets(nextConfig, existingConfig) {
    const existingServers = Array.isArray(existingConfig.mediaServers)
        ? existingConfig.mediaServers
        : [];
    (Array.isArray(nextConfig.mediaServers) ? nextConfig.mediaServers : []).forEach(
        (server, index) => {
            if (!server || typeof server !== 'object') return;
            const sameType = existingServers.filter(s => s?.type === server.type);
            const existing =
                sameType.find(s => s.name === server.name) ||
                (existingServers[index]?.type === server.type ? existingServers[index] : null) ||
                (sameType.length === 1 ? sameType[0] : null);
            const field = server.type === 'romm' ? 'password' : 'token';
            // An empty string means the user cleared it; absent means the client left it out
            if (server[field] === '' || !isSecretPlaceholder(server[field])) return;
            if (typeof existing?.[field] === 'string') server[field] = existing[field];
            else delete server[field];
        }
    );
    const tmdb = nextConfig.tmdbSource;
    if (tmdb && tmdb.apiKey !== '' && tmdb.apiKey != null && isSecretPlaceholder(tmdb.apiKey)) {
        tmdb.apiKey = existingConfig.tmdbSource?.apiKey ?? '';
    }
    const storedArrs = existingConfig.comingSoon?.sources || [];
    const arrs = nextConfig.comingSoon?.sources;
    (Array.isArray(arrs) ? arrs : []).forEach((source, index) => {
        if (!source || source.apiKey === '' || !isSecretPlaceholder(source.apiKey)) return;
        const sameType = storedArrs.filter(s => s?.type === source.type);
        const stored =
            (sameType.length === 1 && sameType[0]) ||
            sameType.find(s => s.url === source.url) ||
            (storedArrs[index]?.type === source.type && storedArrs[index]);
        source.apiKey = (stored && stored.apiKey) || '';
    });
    const broker = nextConfig.mqtt?.broker;
    if (broker && broker.password !== '' && isSecretPlaceholder(broker.password)) {
        const stored = existingConfig.mqtt?.broker?.password;
        if (typeof stored === 'string') broker.password = stored;
        else delete broker.password;
    }
}

// Settings that decide which titles are in the playlist
const MEDIA_CONFIG_KEYS = [
    'mediaServers',
    'libraryLimits',
    'tmdbSource',
    'streamingSources',
    'comingSoon',
    'localDirectory',
    'rottenTomatoesMinimumScore',
];

/** Whether a save changes which titles are shown, or how to reach the servers that have them */
function changesMedia(before, after, env = {}) {
    if (MEDIA_CONFIG_KEYS.some(key => JSON.stringify(before[key]) !== JSON.stringify(after[key]))) {
        return true;
    }
    const secrets = (after.mediaServers || []).flatMap(s => [s?.tokenEnvVar, s?.passwordEnvVar]);
    return ['TMDB_API_KEY', ...secrets].some(key => key && key in env);
}

// Cache for RomM platform counts (30 minute TTL)
const rommPlatformCache = new Map();
const ROMM_CACHE_TTL = 30 * 60 * 1000; // 30 minutes

// Cache for Plex libraries (5 minute TTL)
const plexLibrariesCache = new Map();
const PLEX_LIBRARIES_CACHE_TTL = 5 * 60 * 1000; // 5 minutes

/**
 * Create admin configuration router
 * @param {Object} deps - Dependencies
 * @returns {express.Router} Configured router
 */
module.exports = function createAdminConfigRouter({
    config,
    logger,
    isDebug,
    FIXED_LIMITS,
    cacheDiskManager,
    readConfig,
    readEnvFile,
    writeConfig,
    writeEnvFile,
    restartPM2ForEnvUpdate,
    schedulePlaylistBackgroundRefresh,
    refreshMedia,
    wsHub,
    cacheManager,
    apiCache,
    ApiError,
    asyncHandler,
    isAuthenticated,
    createPlexClient,
    createJellyfinClient,
    getOwnPorts,
    serverIPAddress,
}) {
    const router = express.Router();

    const normalizeIntField = (obj, key, { min, max, fallback }) => {
        if (!Object.prototype.hasOwnProperty.call(obj, key)) return;

        const raw = obj[key];
        const num = Number(raw);
        if (!Number.isFinite(num)) {
            obj[key] = fallback;
            return;
        }

        let value = Math.trunc(num);
        if (Number.isFinite(min)) value = Math.max(min, value);
        if (Number.isFinite(max)) value = Math.min(max, value);
        obj[key] = value;
    };

    /**
     * @swagger
     * /api/admin/config:
     *   get:
     *     summary: Get the current configuration
     *     description: Returns config.json and the settings from .env. Tokens and passwords are left out; the response only tells whether they are set.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Current configuration
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 config:
     *                   type: object
     *                 env:
     *                   type: object
     */
    router.get(
        '/api/admin/config',
        isAuthenticated,
        asyncHandler(async (req, res) => {
            if (isDebug) logger.debug('[Admin API] Request received for /api/admin/config.');
            const currentConfig = await readConfig();
            if (isDebug) logger.debug('[Admin API] Successfully read config.json.');

            // Backward-compatible: migrate deprecated cinematic transition names in responses
            try {
                normalizeCinematicTransitions(currentConfig);
            } catch (_) {
                // best-effort
            }

            // Convert streaming sources array to object format for admin panel
            if (currentConfig.streamingSources && Array.isArray(currentConfig.streamingSources)) {
                currentConfig.streamingSources = streamingArrayToObject(
                    currentConfig.streamingSources,
                    // Reflect fixed per-provider limits in the admin view
                    FIXED_LIMITS.STREAMING_MOVIES_PER_PROVIDER +
                        FIXED_LIMITS.STREAMING_TV_PER_PROVIDER || 20
                );
            }

            // WARNING: Exposing environment variables to the client can be a security risk.
            // This is done based on an explicit user request.
            const envVarsToExpose = {
                SERVER_PORT: process.env.SERVER_PORT,
                DEBUG: process.env.DEBUG,
                JELLYFIN_INSECURE_HTTPS: process.env.JELLYFIN_INSECURE_HTTPS,
            };

            // TMDB key may be provided via environment; expose presence only (boolean).
            // This aligns with the existing "explicit user request" env exposure behavior.
            envVarsToExpose.TMDB_API_KEY = !!process.env.TMDB_API_KEY;

            // Create a deep copy of config for response (to avoid mutating original config)
            const configForResponse = JSON.parse(JSON.stringify(currentConfig));

            if (Array.isArray(configForResponse.mediaServers)) {
                configForResponse.mediaServers.forEach(server => {
                    // Ensure server is a valid object before processing to prevent crashes
                    if (server && typeof server === 'object') {
                        // Stored secrets stay on the server; true means "there is one"
                        if (server.password) server.password = true;
                        if (server.token) server.token = true;
                    }
                });
            }
            for (const source of configForResponse.comingSoon?.sources || []) {
                if (source?.apiKey) source.apiKey = true;
            }
            const broker = configForResponse.mqtt?.broker;
            if (broker?.password) broker.password = true;
            // The admin UI expects text here; this marker is recognized when it comes back
            const tmdb = configForResponse.tmdbSource;
            if (tmdb?.apiKey === 'your-api-key-here') tmdb.apiKey = '';
            if (tmdb?.apiKey) {
                tmdb.apiKey = 'EXISTING_TOKEN';
            }

            // Collect env vars from original config (not the response copy)
            if (Array.isArray(currentConfig.mediaServers)) {
                currentConfig.mediaServers.forEach(server => {
                    if (server && typeof server === 'object') {
                        // Find all keys ending in 'EnvVar' and get their values from process.env
                        Object.keys(server).forEach(key => {
                            if (key.endsWith('EnvVar')) {
                                const envVarName = server[key];
                                if (envVarName) {
                                    const isSensitive =
                                        key.toLowerCase().includes('token') ||
                                        key.toLowerCase().includes('password') ||
                                        key.toLowerCase().includes('apikey');
                                    if (isSensitive) {
                                        // For sensitive fields, just indicate if they are set or not.
                                        envVarsToExpose[envVarName] = !!process.env[envVarName];
                                    } else if (process.env[envVarName]) {
                                        envVarsToExpose[envVarName] = process.env[envVarName];
                                    }
                                }
                            }
                        });
                    }
                });
            }

            if (isDebug)
                logger.debug(
                    '[Admin API] Sending config and selected environment variables to client.'
                );
            res.json({
                config: configForResponse,
                env: envVarsToExpose,
                security: { is2FAEnabled: !!(process.env.ADMIN_2FA_SECRET || '').trim() },
                server: { ipAddress: serverIPAddress },
            });
        })
    );

    /**
     * @swagger
     * /api/admin/config:
     *   post:
     *     summary: Save configuration changes
     *     description: Updates config.json and .env with provided changes. Detects mode changes and broadcasts navigation commands to connected devices.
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
     *               config:
     *                 type: object
     *                 description: Partial configuration object to merge
     *               env:
     *                 type: object
     *                 description: Environment variables to update
     *     responses:
     *       200:
     *         description: >
     *           Configuration saved successfully. `mediaRefreshing` is true when the change affects
     *           which titles are shown: the playlist is then being refreshed. GET
     *           /api/admin/refresh-media tells when it is ready; POST waits for it.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 success:
     *                   type: boolean
     *                 message:
     *                   type: string
     *                 modeChanged:
     *                   type: boolean
     *                 targetMode:
     *                   type: string
     *                 restartRequired:
     *                   type: boolean
     *                 restartReasons:
     *                   type: array
     *                   items:
     *                     type: string
     *                 mediaRefreshing:
     *                   type: boolean
     *       400:
     *         description: Invalid request body, or a port that cannot be used (code port_unusable, with the setting in field). Nothing is saved.
     *       401:
     *         description: Unauthorized
     */
    // A save starts from the stored settings, so the next one waits until this one is done
    const oneAtATime = handler =>
        asyncHandler((req, res) => fileLocks.configFile.run(() => handler(req, res)));
    router.post(
        '/api/admin/config',
        isAuthenticated,
        express.json(),
        oneAtATime(async (req, res) => {
            const { config: newConfig, env: newEnv } = req.body || {};

            if (!newConfig || !newEnv) {
                throw new ApiError(
                    400,
                    'Invalid request body. "config" and "env" properties are required.'
                );
            }
            const isPlainObject = value => typeof value === 'object' && !Array.isArray(value);
            if (!isPlainObject(newConfig) || !isPlainObject(newEnv)) {
                throw new ApiError(400, '"config" and "env" must be objects.');
            }

            // Read existing config for merging and mode change detection
            const existingConfig = await readConfig();
            const mergedConfig = replaceDays(deepMerge({}, existingConfig, newConfig), newConfig);

            restoreStoredSecrets(mergedConfig, existingConfig);

            // Detect MQTT changes so we can reconnect the in-process bridge (no full restart required)
            let mqttChanged = false;
            try {
                mqttChanged =
                    JSON.stringify(existingConfig?.mqtt || null) !==
                    JSON.stringify(mergedConfig?.mqtt || null);
            } catch (_) {
                mqttChanged = false;
            }

            // Guardrails: prevent invalid numeric values from being persisted.
            // Root cause of "transitionIntervalSeconds: 0" was empty/invalid UI number inputs coercing to 0.
            normalizeIntField(mergedConfig, 'transitionIntervalSeconds', {
                min: 5,
                max: 3600,
                fallback: Number(existingConfig.transitionIntervalSeconds ?? 10),
            });
            // 0 turns background refresh off
            if (mergedConfig.backgroundRefreshMinutes !== 0) {
                normalizeIntField(mergedConfig, 'backgroundRefreshMinutes', {
                    min: 5,
                    max: 1440,
                    fallback: Number(existingConfig.backgroundRefreshMinutes ?? 60),
                });
            }

            // null removes the key: the entry route then follows the active display mode
            if (mergedConfig.rootRoute?.defaultMode === null) {
                delete mergedConfig.rootRoute.defaultMode;
            }

            // Convert streamingSources object back to array if needed (admin UI sends object)
            if (mergedConfig.streamingSources && !Array.isArray(mergedConfig.streamingSources)) {
                mergedConfig.streamingSources = streamingObjectToArray(
                    mergedConfig.streamingSources
                );
            }

            // TMDB API key handling:
            // The admin UI uses `null` to mean "leave existing key unchanged".
            // Preserve existing config value instead of wiping it.
            if (
                newConfig?.tmdbSource &&
                Object.prototype.hasOwnProperty.call(newConfig.tmdbSource, 'apiKey') &&
                newConfig.tmdbSource.apiKey === null
            ) {
                mergedConfig.tmdbSource = mergedConfig.tmdbSource || {};
                mergedConfig.tmdbSource.apiKey = existingConfig.tmdbSource?.apiKey ?? '';
                logger.debug('[TMDB Debug] Preserved existing apiKey (null treated as unchanged)');
            }

            // Ensure schema compliance: tmdbSource.apiKey must be a string if present.
            if (mergedConfig.tmdbSource && mergedConfig.tmdbSource.apiKey == null) {
                mergedConfig.tmdbSource.apiKey = '';
                logger.debug('[TMDB Debug] Normalized missing apiKey to empty string');
            }

            // Backward-compatible: migrate deprecated cinematic transition names before persisting
            try {
                normalizeCinematicTransitions(mergedConfig);
            } catch (_) {
                // best-effort
            }

            // Dynamic guardrail: cache.maxSizeGB must not exceed current free disk space minus 1GB.
            // Free space can change, so enforce at save time on the server.
            try {
                const touchedCacheMax =
                    newConfig?.cache &&
                    Object.prototype.hasOwnProperty.call(newConfig.cache, 'maxSizeGB');
                if (
                    touchedCacheMax &&
                    cacheDiskManager &&
                    typeof cacheDiskManager.getFreeDiskSpace === 'function'
                ) {
                    const requestedGb = Number(mergedConfig?.cache?.maxSizeGB);
                    if (Number.isFinite(requestedGb) && requestedGb > 0) {
                        const freeBytes = await cacheDiskManager.getFreeDiskSpace();
                        if (
                            typeof freeBytes === 'number' &&
                            Number.isFinite(freeBytes) &&
                            freeBytes > 0
                        ) {
                            const gb = 1024 * 1024 * 1024;
                            const reservedBytes = 1 * gb;
                            const maxGb =
                                Math.floor((Math.max(0, freeBytes - reservedBytes) / gb) * 10) / 10;
                            const maxAllowedGb = Math.max(0.1, maxGb);

                            if (requestedGb > maxAllowedGb + 1e-9) {
                                throw new ApiError(
                                    400,
                                    `Cache max size too large. Max allowed is ${maxAllowedGb} GB (current free disk space minus 1GB).`
                                );
                            }
                        }
                    }
                }
            } catch (e) {
                // If it's an ApiError, surface it; otherwise keep config saves working.
                if (e instanceof ApiError) throw e;
                logger.warn('[Admin API] Cache size limit check failed', {
                    error: e?.message || String(e),
                });
            }

            // Detect mode changes for broadcast to devices
            let broadcastModeChange = null;
            let isEntryModeChange = false;
            try {
                // Check Display Settings mode changes (cinemaMode, wallartMode.enabled)
                const oldCinema = !!existingConfig.cinemaMode;
                const newCinema = !!mergedConfig.cinemaMode;
                const oldWallart = !!(
                    existingConfig.wallartMode && existingConfig.wallartMode.enabled
                );
                const newWallart = !!(mergedConfig.wallartMode && mergedConfig.wallartMode.enabled);

                const oldMode = oldCinema ? 'cinema' : oldWallart ? 'wallart' : 'screensaver';
                const newMode = newCinema ? 'cinema' : newWallart ? 'wallart' : 'screensaver';

                // Debug logging for mode detection
                logger.debug('[Admin API] Mode change detection', {
                    oldCinema,
                    newCinema,
                    oldWallart,
                    newWallart,
                    oldMode,
                    newMode,
                    changed: oldMode !== newMode,
                });

                if (oldMode !== newMode) {
                    broadcastModeChange = newMode;
                    logger.info('[Admin API] Display mode changed, will broadcast navigation', {
                        from: oldMode,
                        to: newMode,
                    });
                } else {
                    logger.debug('[Admin API] No mode change detected', {
                        mode: oldMode,
                    });
                }

                // Also check rootRoute.defaultMode changes (Entry Route setting)
                const oldDefaultMode = existingConfig.rootRoute?.defaultMode || '';
                const newDefaultMode = mergedConfig.rootRoute?.defaultMode || '';
                const behavior = mergedConfig.rootRoute?.behavior || 'landing';

                if (
                    behavior === 'redirect' &&
                    oldDefaultMode &&
                    newDefaultMode &&
                    oldDefaultMode !== newDefaultMode &&
                    ['screensaver', 'wallart', 'cinema'].includes(newDefaultMode)
                ) {
                    broadcastModeChange = newDefaultMode;
                    isEntryModeChange = true;
                    logger.info(
                        '[Admin API] Entry Route defaultMode changed, will broadcast navigation',
                        {
                            from: oldDefaultMode,
                            to: newDefaultMode,
                        }
                    );
                }
            } catch (e) {
                logger.warn('[Admin API] Mode change detection failed:', e?.message || e);
            }

            // Prepare env variables for writing (sanitize and validate)
            const sanitizedEnv = {};
            Object.entries(newEnv).forEach(([key, value]) => {
                if (key === 'NODE_ENV') {
                    logger.warn('[Admin API] Skipping NODE_ENV write (managed by PM2)');
                    return;
                }
                if (
                    typeof value === 'string' ||
                    typeof value === 'number' ||
                    typeof value === 'boolean'
                ) {
                    // Never write a mask or marker over a stored secret (empty clears it)
                    if (
                        /token|password|secret|api_?key/i.test(key) &&
                        value !== '' &&
                        isSecretPlaceholder(value)
                    ) {
                        logger.debug(`[Admin API] Keeping stored value of ${key}`);
                        return;
                    }
                    sanitizedEnv[key] = String(value);
                } else if (value === null || value === undefined) {
                    // Skip null/undefined values (don't write to .env)
                    logger.debug(`[Admin API] Skipping null/undefined env value for ${key}`);
                }
            });

            // Refuse now: after config.json is written, half of the change would be saved
            assertEnvValues(sanitizedEnv);

            // A port that is taken would keep the server from starting, also to correct it
            const portProblem = await findPortProblem({
                before: existingConfig,
                after: mergedConfig,
                envPort: sanitizedEnv.SERVER_PORT,
                ownPorts: getOwnPorts?.(),
            });
            if (portProblem) {
                const { field, message } = portProblem;
                res.status(400).json({ error: message, code: 'port_unusable', field });
                return;
            }

            const restartReasons = RESTART_CONFIG_KEYS.filter(
                key => JSON.stringify(existingConfig[key]) !== JSON.stringify(mergedConfig[key])
            );

            // Write config.json
            await writeConfig(mergedConfig, config);
            logger.info('[Admin API] Successfully wrote config.json');

            // Apply background refresh schedule changes immediately (no restart required)
            try {
                if (typeof schedulePlaylistBackgroundRefresh === 'function') {
                    schedulePlaylistBackgroundRefresh();
                }
            } catch (e) {
                logger.warn('[Admin API] Failed to reschedule playlist background refresh', {
                    error: e?.message || String(e),
                });
            }

            // Write .env if there are changes
            if (Object.keys(sanitizedEnv).length > 0) {
                await writeEnvFile(sanitizedEnv);
                logger.info('[Admin API] Successfully wrote .env file', {
                    keys: Object.keys(sanitizedEnv),
                });
            }

            // Broadcast mode.navigate command to all connected devices
            if (broadcastModeChange && isEntryModeChange && wsHub) {
                try {
                    const mode = broadcastModeChange;
                    const connectedDevices = wsHub.getConnectedDeviceCount
                        ? wsHub.getConnectedDeviceCount()
                        : 'unknown';
                    logger.info('[WS] Broadcasting mode.navigate', {
                        mode,
                        connectedDevices,
                    });
                    const ok = wsHub.broadcast({
                        kind: 'command',
                        type: 'mode.navigate',
                        payload: { mode },
                    });
                    logger.info('[WS] Broadcast mode.navigate completed', {
                        mode,
                        success: ok,
                        connectedDevices,
                    });
                } catch (e) {
                    logger.warn('[WS] mode.navigate broadcast failed:', e?.message || e);
                }
            } else if (broadcastModeChange && !wsHub) {
                logger.warn('[WS] Cannot broadcast mode.navigate - wsHub not available', {
                    mode: broadcastModeChange,
                });
            } else if (!broadcastModeChange) {
                logger.debug('[WS] No mode change to broadcast');
            }

            // Update in-memory config so routes see latest values
            // config is a Config class instance, reload to update all private fields
            config.reload();

            // Apply MQTT changes immediately by restarting the MQTT bridge in-process
            if (mqttChanged && typeof global.__restartMqttBridge === 'function') {
                setTimeout(() => {
                    try {
                        global.__restartMqttBridge('config-save');
                    } catch (e) {
                        logger.warn('[Admin API] MQTT reconnect failed', {
                            error: e?.message || String(e),
                        });
                    }
                }, 0);
            }

            // Drop cached responses so the new settings are visible immediately
            try {
                // /get-config lives in the shared cache manager. clear() takes the part of the key
                // before the first ":", and these keys look like "GET:/get-config?...".
                cacheManager?.clear?.('GET');
                // /get-media lives in the API cache
                apiCache?.clear?.();
            } catch (cacheErr) {
                logger.warn('Cache invalidation failed', { error: cacheErr?.message });
            }

            // Another mode under Look: every screen asks for its settings again, now that the new
            // ones are there. A screen with a mode of its own then stays where it is.
            if (broadcastModeChange && !isEntryModeChange) {
                try {
                    wsHub?.broadcast({ kind: 'config-updated', payload: {} });
                } catch (e) {
                    logger.warn('[WS] config-updated broadcast failed:', e?.message || e);
                }
            }

            // Other titles: fetch them now instead of at the next scheduled refresh. Nobody has
            // to wait for it; refreshes report their own failures.
            const mediaRefreshing =
                Boolean(refreshMedia) && changesMedia(existingConfig, mergedConfig, sanitizedEnv);
            if (mediaRefreshing) Promise.resolve(refreshMedia()).catch(() => {});

            // Send response BEFORE PM2 restart to prevent 502 errors
            res.json({
                success: true,
                message: 'Configuration saved successfully',
                modeChanged: !!broadcastModeChange,
                targetMode: broadcastModeChange || undefined,
                restartRequired: restartReasons.length > 0,
                restartReasons,
                mediaRefreshing,
            });

            // Restart PM2 after response if environment variables changed
            // Delayed slightly to ensure response is sent
            if (Object.keys(sanitizedEnv).length > 0) {
                setTimeout(() => {
                    restartPM2ForEnvUpdate('configuration saved');
                }, 100);
            }
        })
    );

    /**
     * @swagger
     * /api/config/schema:
     *   get:
     *     summary: Retrieve configuration JSON schema
     *     description: Returns the config.schema.json used for validating configuration. Admin-only.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: The JSON schema document
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *       401:
     *         description: Unauthorized.
     */
    router.get(
        '/api/config/schema',
        isAuthenticated,
        asyncHandler(async (_req, res) => {
            try {
                const raw = await fs.promises.readFile(CONFIG_SCHEMA_PATH, 'utf8');
                res.type('application/json').send(raw);
            } catch (e) {
                logger.error('[Admin API] Failed to read config.schema.json:', e && e.message);
                res.status(500).json({ error: 'schema_read_failed' });
            }
        })
    );

    // Back-compat/admin-prefixed alias so proxies that gate admin endpoints under /api/admin continue to work
    /**
     * @swagger
     * /api/admin/config/schema:
     *   get:
     *     summary: Retrieve configuration JSON schema (admin alias)
     *     description: Alias of /api/config/schema for environments routing admin traffic under /api/admin.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: The JSON schema document
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *       401:
     *         description: Unauthorized.
     */
    router.get(
        '/api/admin/config/schema',
        isAuthenticated,
        asyncHandler(async (_req, res) => {
            try {
                const raw = await fs.promises.readFile(CONFIG_SCHEMA_PATH, 'utf8');
                res.type('application/json').send(raw);
            } catch (e) {
                logger.error(
                    '[Admin API] Failed to read config.schema.json (admin alias):',
                    e && e.message
                );
                res.status(500).json({ error: 'schema_read_failed' });
            }
        })
    );

    /**
     * @swagger
     * /api/admin/config-schema:
     *   get:
     *     summary: Retrieve configuration JSON schema (alias)
     *     description: Alias of /api/admin/config/schema returning config.schema.json for autocomplete tooling in the admin UI.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: The JSON schema document
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *       401:
     *         description: Unauthorized.
     */
    router.get(
        '/api/admin/config-schema',
        isAuthenticated,
        asyncHandler(async (_req, res) => {
            try {
                const raw = await fs.promises.readFile(CONFIG_SCHEMA_PATH, 'utf8');
                res.type('application/json').send(raw);
            } catch (e) {
                logger.error(
                    '[Admin API] Failed to read config.schema.json (admin config-schema alias):',
                    e && e.message
                );
                res.status(500).json({ error: 'schema_read_failed' });
            }
        })
    );

    /**
     * @swagger
     * /api/admin/test-plex:
     *   post:
     *     summary: Test connection to a Plex server
     *     description: >
     *       Checks if the application can connect to a Plex server with the provided
     *       hostname, port, and token. This is a lightweight check that queries the server root.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             $ref: '#/components/schemas/PlexConnectionRequest'
     *     responses:
     *       200:
     *         description: Connection successful.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/AdminApiResponse'
     *       400:
     *         description: Connection error (e.g., incorrect credentials, timeout).
     */
    router.post(
        '/api/admin/test-plex',
        isAuthenticated,
        express.json(),
        asyncHandler(async (req, res) => {
            if (isDebug) logger.debug('[Admin API] Received request to test Plex connection.');
            let { hostname } = req.body;
            const { port: portValue } = req.body;

            if (!hostname || !portValue) {
                throw new ApiError(400, 'Type the address and the port first');
            }

            // Sanitize hostname to remove http(s):// prefix
            hostname = String(hostname)
                .trim()
                .replace(/^https?:\/\//, '');

            // Without a new token, test with the stored one (server enabled or disabled)
            const token = resolveSecret(
                req.body.token,
                getStoredSecret(config.mediaServers.find(s => s.type === 'plex'))
            );
            if (!token) {
                throw new ApiError(400, 'Type the token first');
            }

            try {
                const testClient = await createPlexClient({
                    hostname,
                    port: portValue,
                    token,
                    timeout: config.getTimeout('externalApiQuickTest'),
                });
                // Querying the root is a lightweight way to check credentials and reachability.
                const result = await testClient.query('/');
                const serverName = result?.friendlyName || result?.MediaContainer?.friendlyName;

                if (serverName) {
                    res.json({
                        success: true,
                        message: `Successfully connected to Plex server: ${serverName}`,
                    });
                } else {
                    // This case is unlikely if the query succeeds, but good to handle.
                    res.json({
                        success: true,
                        message: 'Connection successful, but could not retrieve the server name.',
                    });
                }
            } catch (error) {
                if (isDebug)
                    logger.error('[Plex Test] Connection failed', {
                        error: error.message,
                        hostname,
                        port: portValue,
                    });
                throw new ApiError(
                    400,
                    connectionProblem(error, {
                        name: 'Plex',
                        secret: 'token',
                        address: hostname,
                        port: portValue,
                    })
                );
            }
        })
    );

    // Plex server status endpoint (retrieves server name)

    /**
     * @swagger
     * /api/admin/plex-server-status:
     *   get:
     *     summary: Get Plex server status
     *     description: Returns whether Plex is enabled/configured and whether a connection can be established.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Plex server status
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 enabled:
     *                   type: boolean
     *                 configured:
     *                   type: boolean
     *                 connected:
     *                   type: boolean
     *                 serverName:
     *                   type: string
     *                   nullable: true
     *                 error:
     *                   type: string
     *                   nullable: true
     *             example:
     *               enabled: true
     *               configured: true
     *               connected: true
     *               serverName: "My Plex"
     */
    router.get(
        '/api/admin/plex-server-status',
        isAuthenticated,
        asyncHandler(async (req, res) => {
            const config = await readConfig();
            const plexServer = config.mediaServers?.find(s => s.type === 'plex');

            if (!plexServer || !plexServer.enabled) {
                return res.json({
                    enabled: false,
                });
            }

            const { hostname, port } = plexServer;
            const token = getStoredSecret(plexServer);

            if (!hostname || !token) {
                return res.json({
                    enabled: true,
                    configured: false,
                });
            }

            try {
                const testClient = await createPlexClient({
                    hostname,
                    port: port || 32400,
                    token,
                    timeout: 5000,
                    retryMaxRetries: 0,
                });

                const result = await testClient.query('/');
                const serverName = result?.friendlyName || result?.MediaContainer?.friendlyName;
                res.json({
                    enabled: true,
                    configured: true,
                    connected: true,
                    serverName: serverName,
                });
            } catch (error) {
                logger.warn('[Plex Status] Failed to check server status:', error.message);
                res.json({
                    enabled: true,
                    configured: true,
                    connected: false,
                    error: connectionProblem(error, {
                        name: 'Plex',
                        secret: 'token',
                        address: hostname,
                        port: port || 32400,
                    }),
                });
            }
        })
    );

    /**
     * @swagger
     * /api/admin/plex-libraries:
     *   post:
     *     summary: Retrieve Plex libraries
     *     description: >
     *       Retrieves a list of all available libraries (such as 'Movies', 'TV Shows')
     *       from the configured Plex server.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       description: Optional connection details. If not provided, the configured values will be used.
     *       content:
     *         application/json:
     *           schema:
     *             $ref: '#/components/schemas/PlexConnectionRequest'
     *     responses:
     *       200:
     *         description: A list of found libraries.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/PlexLibrariesResponse'
     *       400:
     *         description: Could not fetch libraries (e.g., incorrect credentials).
     */
    router.post(
        '/api/admin/plex-libraries',
        isAuthenticated,
        asyncHandler(async (req, res) => {
            if (isDebug) logger.debug('[Admin API] Received request to fetch Plex libraries.');

            const { hostname, port, token } = getServerConfig({
                config,
                serverType: 'plex',
                requestBody: req.body || {},
            });
            const answer = (libraries, cached) => ({
                success: true,
                libraries,
                cached,
                missingLibraries: findMissingLibraries(
                    config,
                    { type: 'plex', hostname, port },
                    libraries.map(library => library.name)
                ),
            });

            // Final validation: ensure we have all required connection details
            if (!hostname || !port || !token) {
                throw new ApiError(
                    400,
                    'Plex connection details (hostname, port, token) are missing. ' +
                        'Either provide them in the request or configure Plex in config.json.'
                );
            }

            // Check cache first (use hostname+port+token as key)
            const cacheKey = `${hostname}:${port}:${token}`;
            const cached = plexLibrariesCache.get(cacheKey);
            if (cached && Date.now() - cached.timestamp < PLEX_LIBRARIES_CACHE_TTL) {
                if (isDebug) logger.debug('[Plex Libraries] Returning cached result');
                return res.json(answer(cached.data, true));
            }

            try {
                const client = await createPlexClient({
                    hostname,
                    port,
                    token,
                    timeout: config.getTimeout('externalApiTestConnection'),
                });
                const sectionsResponse = await client.query('/library/sections');
                const allSections = sectionsResponse?.MediaContainer?.Directory || [];

                // Fetch item counts for each library with timeout and parallel execution
                const libraries = await Promise.all(
                    allSections.map(async dir => {
                        let itemCount = 0;

                        // Music libraries ('artist') are counted in albums, which is what is shown
                        if (['movie', 'show', 'artist'].includes(dir.type)) {
                            try {
                                // Add timeout wrapper for individual library count queries (5 seconds per library)
                                const countPromise = client.query(
                                    `/library/sections/${dir.key}/${dir.type === 'artist' ? 'albums' : 'all'}?X-Plex-Container-Start=0&X-Plex-Container-Size=1`
                                );

                                const timeoutPromise = new Promise((_, reject) =>
                                    setTimeout(
                                        () => reject(new Error('Library count timeout')),
                                        5000
                                    )
                                );

                                const sectionResponse = await Promise.race([
                                    countPromise,
                                    timeoutPromise,
                                ]);

                                itemCount = parseInt(
                                    sectionResponse?.MediaContainer?.totalSize || 0
                                );
                            } catch (countError) {
                                if (isDebug)
                                    logger.debug(
                                        `[Plex Lib Count] Failed to get count for ${dir.title}:`,
                                        countError.message
                                    );
                                // Continue without count - this is non-critical
                            }
                        }

                        return {
                            key: dir.key,
                            name: dir.title,
                            type: dir.type, // 'movie', 'show', etc.
                            itemCount: itemCount,
                        };
                    })
                );

                if (isDebug) {
                    logger.debug(
                        `[Plex Lib Fetch] Returning ${libraries.length} libraries with counts:`,
                        {
                            libraries: libraries.map(l => ({
                                name: l.name,
                                type: l.type,
                                count: l.itemCount,
                            })),
                        }
                    );
                }

                // Cache the result
                plexLibrariesCache.set(cacheKey, {
                    data: libraries,
                    timestamp: Date.now(),
                });

                res.json(answer(libraries, false));
            } catch (error) {
                if (isDebug) console.error('[Plex Lib Fetch] Failed:', error.message);
                throw new ApiError(
                    400,
                    connectionProblem(error, {
                        name: 'Plex',
                        secret: 'token',
                        address: hostname,
                        port,
                    })
                );
            }
        })
    );

    /**
     * @swagger
     * /api/admin/test-jellyfin:
     *   post:
     *     summary: Test connection to a Jellyfin server
     *     description: >
     *       Checks if the application can connect to a Jellyfin server with the provided
     *       hostname, port, and API key. This is a lightweight check that queries the system info.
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
     *                 description: Jellyfin server port (typically 8096)
     *               apiKey:
     *                 type: string
     *                 description: Jellyfin API key
     *     responses:
     *       200:
     *         description: Connection successful.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/AdminApiResponse'
     *       400:
     *         description: Connection error (e.g., incorrect credentials, timeout).
     */
    router.post(
        '/api/admin/test-jellyfin',
        isAuthenticated,
        asyncHandler(async (req, res) => {
            if (isDebug) logger.debug('[Admin API] Received request to test Jellyfin connection.');
            let { hostname } = req.body;
            const { port: portValue, insecureHttps } = req.body;

            if (!hostname || !portValue) {
                throw new ApiError(400, 'Type the address and the port first');
            }

            // Sanitize hostname to remove http(s):// prefix
            if (hostname) {
                hostname = hostname.trim().replace(/^https?:\/\//, '');
            }

            // Without a new API key, test with the stored one (server enabled or disabled)
            const jellyfinServer = config.mediaServers.find(s => s.type === 'jellyfin');
            let storedKey = getStoredSecret(jellyfinServer);
            if (!storedKey && jellyfinServer?.tokenEnvVar) {
                // process.env can lag behind when .env was edited by hand
                try {
                    storedKey = require('dotenv').parse(await readEnvFile())[
                        jellyfinServer.tokenEnvVar
                    ];
                } catch (e) {
                    logger.debug('[Jellyfin Test] Could not read .env:', e.message);
                }
            }
            const apiKey = resolveSecret(req.body.apiKey, storedKey);
            if (!apiKey) {
                throw new ApiError(400, 'Type the API key first');
            }

            const port = parseInt(portValue, 10);
            if (isNaN(port) || port < 1 || port > 65535) {
                throw new ApiError(400, 'Port must be a valid number between 1 and 65535.');
            }

            try {
                const client = await createJellyfinClient({
                    hostname,
                    port,
                    apiKey,
                    timeout: 6000,
                    insecureHttps:
                        typeof insecureHttps !== 'undefined'
                            ? !!insecureHttps
                            : process.env.JELLYFIN_INSECURE_HTTPS === 'true',
                    retryMaxRetries: 0,
                    retryBaseDelay: 300,
                });

                // Test connection with our HTTP client
                const info = await client.testConnection();

                res.json({
                    success: true,
                    message: 'Jellyfin connection successful.',
                    serverInfo: {
                        name: info.serverName,
                        version: info.version,
                    },
                });
            } catch (error) {
                if (isDebug) console.error('[Jellyfin Test] Failed:', error.message);
                throw new ApiError(
                    400,
                    connectionProblem(error, {
                        name: 'Jellyfin',
                        secret: 'API key',
                        address: hostname,
                        port,
                        canTrust: true,
                    })
                );
            }
        })
    );

    /**
     * @swagger
     * /api/admin/test-romm:
     *   post:
     *     summary: Test RomM connection
     *     description: Validates RomM server credentials and connectivity
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required:
     *               - url
     *               - username
     *               - password
     *             properties:
     *               url:
     *                 type: string
     *               username:
     *                 type: string
     *               password:
     *                 type: string
     *               insecureHttps:
     *                 type: boolean
     *     responses:
     *       200:
     *         description: RomM connection successful
     *       400:
     *         description: Connection failed
     */

    // Jellyfin server status endpoint (checks if restart is pending)

    /**
     * @swagger
     * /api/admin/jellyfin-server-status:
     *   get:
     *     summary: Get Jellyfin server status
     *     description: Returns whether Jellyfin is enabled/configured and whether a connection can be established.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Jellyfin server status
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 enabled:
     *                   type: boolean
     *                 configured:
     *                   type: boolean
     *                 connected:
     *                   type: boolean
     *                 hasPendingRestart:
     *                   type: boolean
     *                 serverName:
     *                   type: string
     *                   nullable: true
     *                 version:
     *                   type: string
     *                   nullable: true
     *                 error:
     *                   type: string
     *                   nullable: true
     *             example:
     *               enabled: true
     *               configured: true
     *               connected: true
     *               hasPendingRestart: false
     *               serverName: "My Jellyfin"
     *               version: "10.9.1"
     */
    router.get(
        '/api/admin/jellyfin-server-status',
        isAuthenticated,
        asyncHandler(async (req, res) => {
            const config = await readConfig();
            const jellyfinServer = config.mediaServers?.find(s => s.type === 'jellyfin');

            if (!jellyfinServer || !jellyfinServer.enabled) {
                return res.json({
                    enabled: false,
                    hasPendingRestart: false,
                });
            }

            const { hostname, port, insecureHttps } = jellyfinServer;
            const actualApiKey = getStoredSecret(jellyfinServer);

            if (!hostname || !actualApiKey) {
                return res.json({
                    enabled: true,
                    configured: false,
                    hasPendingRestart: false,
                });
            }

            try {
                const client = await createJellyfinClient({
                    hostname,
                    port: port || 443,
                    apiKey: actualApiKey,
                    timeout: 5000,
                    insecureHttps: insecureHttps || process.env.JELLYFIN_INSECURE_HTTPS === 'true',
                    retryMaxRetries: 0,
                });

                const info = await client.testConnection();

                res.json({
                    enabled: true,
                    configured: true,
                    connected: true,
                    hasPendingRestart: info.hasPendingRestart || false,
                    serverName: info.serverName,
                    version: info.version,
                });
            } catch (error) {
                logger.warn('[Jellyfin Status] Failed to check server status:', error.message);
                res.json({
                    enabled: true,
                    configured: true,
                    connected: false,
                    hasPendingRestart: false,
                    error: connectionProblem(error, {
                        name: 'Jellyfin',
                        secret: 'API key',
                        address: hostname,
                        port: port || 443,
                        canTrust: true,
                    }),
                });
            }
        })
    );

    router.post(
        '/api/admin/test-romm',
        isAuthenticated,
        asyncHandler(async (req, res) => {
            let { url, username, insecureHttps } = req.body;

            // Fallback to configured values if not provided in the request
            const config = await readConfig();
            const rommServerConfig = config.mediaServers?.find(s => s.type === 'romm');

            if (!url && rommServerConfig?.url) {
                url = rommServerConfig.url;
            }
            if (!username && rommServerConfig?.username) {
                username = rommServerConfig.username;
            }

            const password = resolveSecret(req.body.password, getStoredSecret(rommServerConfig));
            if (typeof insecureHttps === 'undefined' && rommServerConfig?.insecureHttps) {
                insecureHttps = rommServerConfig.insecureHttps;
            }

            logger.info('[RomM Test] Request received:', {
                url,
                username: username ? '***' : undefined,
                insecureHttps,
            });

            if (!url || !username || !password) {
                logger.warn('[RomM Test] Missing required fields even after config fallback');
                throw new ApiError(400, 'Type the address, the username and the password first');
            }

            try {
                const RommHttpClient = require('../utils/romm-http-client');
                logger.debug('[RomM Test] RommHttpClient loaded');

                // Parse URL to extract hostname and port
                const urlObj = new URL(url);
                const hostname = urlObj.hostname;
                const port = urlObj.port || (urlObj.protocol === 'https:' ? 443 : 80);
                const basePath = urlObj.pathname !== '/' ? urlObj.pathname : '';

                logger.debug('[RomM Test] Parsed URL:', {
                    hostname,
                    port,
                    basePath,
                    protocol: urlObj.protocol,
                });

                const client = new RommHttpClient({
                    hostname,
                    port: parseInt(String(port), 10),
                    username,
                    password,
                    basePath,
                    protocol: urlObj.protocol.replace(':', ''),
                    insecureHttps: !!insecureHttps,
                    timeout: 15000,
                });
                logger.debug('[RomM Test] Client created, attempting authentication...');

                // Test connection by authenticating
                await client.authenticate();
                logger.debug('[RomM Test] Authentication successful');

                // Fetch a small sample to verify access
                const platforms = await client.getPlatforms();
                logger.debug(`[RomM Test] Fetched ${platforms?.length || 0} platforms`);

                res.json({
                    success: true,
                    message: 'RomM connection successful',
                });
            } catch (error) {
                logger.error('[RomM Test] Failed:', {
                    message: error.message,
                    stack: error.stack,
                    code: error.code,
                });

                throw new ApiError(400, rommProblem(error, url));
            }
        })
    );

    /**
     * @swagger
     * /api/admin/test-arr:
     *   post:
     *     summary: Test the connection with Radarr or Sonarr
     *     description: >
     *       Asks Radarr or Sonarr for its status. What is left out is taken from the stored
     *       settings, so a stored API key does not have to be sent again. Nothing is changed.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required:
     *               - type
     *             properties:
     *               type:
     *                 type: string
     *                 enum: [radarr, sonarr]
     *               url:
     *                 type: string
     *                 example: http://192.168.1.10:7878
     *               apiKey:
     *                 type: string
     *               insecureHttps:
     *                 type: boolean
     *     responses:
     *       200:
     *         description: It answers
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 success:
     *                   type: boolean
     *                 message:
     *                   type: string
     *                   example: Radarr 5.1.0 answers
     *                 version:
     *                   type: string
     *       400:
     *         description: Something is missing or the connection failed; the message says what
     *       401:
     *         description: Unauthorized
     */
    router.post(
        '/api/admin/test-arr',
        isAuthenticated,
        express.json(),
        asyncHandler(async (req, res) => {
            const { type } = req.body || {};
            const name = type === 'radarr' ? 'Radarr' : type === 'sonarr' ? 'Sonarr' : '';
            if (!name) throw new ApiError(400, 'Choose Radarr or Sonarr');

            const config = await readConfig();
            const stored = (config.comingSoon?.sources || []).find(s => s?.type === type);
            const url = String(req.body.url || stored?.url || '').trim();
            const apiKey = resolveSecret(req.body.apiKey, stored?.apiKey);
            const insecureHttps = req.body.insecureHttps ?? stored?.insecureHttps;
            if (!url) throw new ApiError(400, 'Type the address first');
            if (!apiKey) throw new ApiError(400, 'Type the API key first');

            const server = { type, url, apiKey, insecureHttps: insecureHttps === true };
            try {
                const { version } = await new ArrSource(server).testConnection();
                res.json({
                    success: true,
                    message: `${[name, version].filter(Boolean).join(' ')} answers`,
                    version,
                });
            } catch (error) {
                logger.warn(`[${name} Test] Failed: ${error.message}`);
                throw new ApiError(
                    400,
                    error.appName
                        ? `This is ${error.appName}, not ${name}. Is the port right?`
                        : connectionProblem(error, {
                              name,
                              secret: 'API key',
                              address: url.replace(/^https?:\/\//i, ''),
                              canTrust: true,
                          })
                );
            }
        })
    );

    /**
     * @swagger
     * /api/admin/romm-platforms:
     *   post:
     *     summary: Fetch available platforms from RomM
     *     description: Returns list of gaming platforms available in RomM server
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required:
     *               - url
     *               - username
     *               - password
     *             properties:
     *               url:
     *                 type: string
     *               username:
     *                 type: string
     *               password:
     *                 type: string
     *               insecureHttps:
     *                 type: boolean
     *     responses:
     *       200:
     *         description: Platform list fetched successfully
     *       400:
     *         description: Failed to fetch platforms
     */
    router.post(
        '/api/admin/romm-platforms',
        isAuthenticated,
        asyncHandler(async (req, res) => {
            let { url, username, insecureHttps } = req.body;

            // Fallback to configured values if not provided in the request
            const config = await readConfig();
            const rommServerConfig = config.mediaServers?.find(s => s.type === 'romm');

            if (!url && rommServerConfig?.url) {
                url = rommServerConfig.url;
            }
            if (!username && rommServerConfig?.username) {
                username = rommServerConfig.username;
            }

            const password = resolveSecret(req.body.password, getStoredSecret(rommServerConfig));
            if (typeof insecureHttps === 'undefined' && rommServerConfig?.insecureHttps) {
                insecureHttps = rommServerConfig.insecureHttps;
            }

            logger.info('[RomM Platforms] Request received:', {
                url,
                username: username ? '***' : undefined,
                insecureHttps,
            });

            if (!url || !username || !password) {
                logger.warn('[RomM Platforms] Missing required fields even after config fallback');
                throw new ApiError(400, 'Type the address, the username and the password first');
            }

            try {
                const RommHttpClient = require('../utils/romm-http-client');
                logger.debug('[RomM Platforms] RommHttpClient loaded');

                // Parse URL to extract hostname and port
                const urlObj = new URL(url);
                const hostname = urlObj.hostname;
                const port = urlObj.port || (urlObj.protocol === 'https:' ? 443 : 80);
                const basePath = urlObj.pathname !== '/' ? urlObj.pathname : '';

                logger.debug('[RomM Platforms] Parsed URL:', {
                    hostname,
                    port,
                    basePath,
                    protocol: urlObj.protocol,
                });

                const client = new RommHttpClient({
                    hostname,
                    port: parseInt(String(port), 10),
                    username,
                    password,
                    basePath,
                    protocol: urlObj.protocol.replace(':', ''),
                    insecureHttps: !!insecureHttps,
                    timeout: 15000,
                });
                logger.debug('[RomM Platforms] Client created, attempting authentication...');

                // Authenticate first
                await client.authenticate();
                logger.debug('[RomM Platforms] Authentication successful');

                // Create cache key from server URL
                const cacheKey = `${hostname}:${port}`;
                const now = Date.now();
                const cached = rommPlatformCache.get(cacheKey);

                // Use cached data if available and fresh (< 30 minutes old)
                if (cached && now - cached.timestamp < ROMM_CACHE_TTL) {
                    logger.info(
                        `[RomM Platforms] Using cached data (${Math.round((now - cached.timestamp) / 1000 / 60)}min old)`
                    );
                    const platformsWithCounts = cached.platforms || [];
                    return res.json({ success: true, platforms: platformsWithCounts });
                }

                // Fetch platforms (only if cache miss or expired)
                const platforms = await client.getPlatforms();
                logger.debug(`[RomM Platforms] Fetched ${platforms?.length || 0} platforms`);

                // Fetch ROM count for each platform with batching (5 concurrent max)
                const batchSize = 5;
                const counts = {};
                const platformsWithCounts = [];

                for (let i = 0; i < platforms.length; i += batchSize) {
                    const batch = platforms.slice(i, i + batchSize);
                    const batchResults = await Promise.all(
                        batch.map(async p => {
                            try {
                                // Fetch just the count by getting first page with limit 1
                                const romsResponse = await client.getRoms({
                                    platform_id: p.id,
                                    limit: 1,
                                });
                                const count = romsResponse?.total || 0;
                                counts[p.id] = count;
                                return {
                                    value: String(p.id),
                                    slug: p.slug,
                                    label: p.name,
                                    count,
                                };
                            } catch (error) {
                                // If count fails, still include platform without count
                                logger.warn(
                                    `[RomM Platforms] Failed to get count for ${p.name}:`,
                                    error.message
                                );
                                counts[p.id] = 0;
                                return {
                                    value: String(p.id),
                                    slug: p.slug,
                                    label: p.name,
                                    count: 0,
                                };
                            }
                        })
                    );
                    platformsWithCounts.push(...batchResults);
                }

                // Sort by game count descending (most games first)
                platformsWithCounts.sort((a, b) => b.count - a.count);

                // Cache the complete platforms data for next time
                rommPlatformCache.set(cacheKey, {
                    timestamp: now,
                    platforms: platformsWithCounts, // Cache the complete platform data
                    counts, // Keep counts for backwards compatibility if needed
                });
                logger.debug(
                    `[RomM Platforms] Cached ${platformsWithCounts.length} platforms with counts`
                );

                res.json({
                    success: true,
                    platforms: platformsWithCounts,
                    count: platformsWithCounts.length,
                });
            } catch (error) {
                logger.error('[RomM Platforms] Failed:', {
                    message: error.message,
                    stack: error.stack,
                    code: error.code,
                });
                throw new ApiError(400, rommProblem(error, url));
            }
        })
    );

    // @ts-ignore - Custom method on router: forget the libraries of the servers
    router.clearLibrariesCache = () => plexLibrariesCache.clear();

    return router;
};
