/**
 * Public Configuration Routes
 * Handles the /get-config endpoint that provides non-sensitive configuration to frontend clients
 */

const express = require('express');
const { LRUCache } = require('lru-cache');
const logger = require('../utils/logger');
const deepMerge = require('../utils/deep-merge');
const { replaceDays } = require('../utils/display-schedule');
const { getBrowserIds } = require('../lib/device-operations');
const { normalizeCinematicTransitions } = require('../utils/cinema-transition-compat');
const { filmNight } = require('../lib/film-night-runner');
const { ownPostersForScreen } = require('../utils/own-posters');
const { chosenPlayers, playerServers } = require('../lib/players');
const { version } = require('../package.json');

/**
 * @typedef {Object} ConfigRequestExtensions
 * @property {boolean} [deviceBypass] - Device bypass mode enabled
 */

/**
 * @typedef {import('express').Request & ConfigRequestExtensions} ConfigRequest
 */

/**
 * What a display needs to know about Now playing: which players count, but not what people called
 * them, and whether there are more places to ask than Plex and Jellyfin
 */
const playingFor = (nowPlaying, config) => ({
    ...nowPlaying,
    ...(nowPlaying.players && { players: chosenPlayers(nowPlaying) }),
    ...(playerServers(config).length && { otherPlayers: true }),
});

/**
 * Create public config router with dependency injection
 * @param {Object} deps - Dependencies
 * @param {Object} deps.config - Global config object
 * @param {Function} deps.validateGetConfigQuery - Query validation middleware
 * @param {Function} deps.cacheMiddleware - Cache middleware factory
 * @param {boolean} deps.isDebug - Debug mode flag
 * @param {Object} deps.deviceStore - Device storage
 * @param {Object} [deps.profilesStore] - Profiles storage
 * @param {{forScreens: () => any}} [deps.frontRow] - The paid extras
 * @returns {express.Router} Configured router
 */
module.exports = function createConfigPublicRouter({
    config,
    validateGetConfigQuery,
    cacheMiddleware,
    isDebug,
    deviceStore,
    profilesStore,
    frontRow,
}) {
    const router = express.Router();

    // Throttle high-frequency logs (e.g. /get-config polling) to avoid PM2 log flooding.
    // Keyed by a stable identifier to allow per-device/IP suppression windows.
    /** @type {LRUCache<string, number>} */
    const throttledLogState = new LRUCache({ max: 500 });
    const logThrottled = (level, key, message, meta, windowMs) => {
        const now = Date.now();
        const last = throttledLogState.get(key) || 0;
        if (now - last < windowMs) return;
        throttledLogState.set(key, now);
        const fn = logger[level] || logger.info;
        fn.call(logger, message, meta);
    };

    /**
     * @swagger
     * /get-config:
     *   get:
     *     summary: Retrieve the public application configuration (legacy)
     *     description: |
     *       **Legacy endpoint** - Use \`/api/v1/config\` instead.
     *
     *       Fetches the non-sensitive configuration needed by the frontend for display logic.
     *       This endpoint is maintained for backwards compatibility.
     *     x-internal: true
     *     tags: ['Legacy API']
     *     x-codeSamples:
     *       - lang: 'curl'
     *         label: 'cURL'
     *         source: |
     *           curl http://localhost:4000/get-config
     *       - lang: 'JavaScript'
     *         label: 'JavaScript (fetch)'
     *         source: |
     *           fetch('http://localhost:4000/get-config')
     *             .then(response => response.json())
     *             .then(config => console.log('Screensaver interval:', config.transitionIntervalSeconds));
     *       - lang: 'Python'
     *         label: 'Python (requests)'
     *         source: |
     *           import requests
     *           config = requests.get('http://localhost:4000/get-config').json()
     *           print(f"Screensaver interval: {config['transitionIntervalSeconds']}")
     *     responses:
     *       200:
     *         description: The public configuration object.
     *         content:
     *           application/json:
     *             schema:
     *               \$ref: '#/components/schemas/Config'
     *       500:
     *         description: Internal server error
     *         content:
     *           application/json:
     *             schema:
     *               \$ref: '#/components/schemas/StandardErrorResponse'
     *             example:
     *               error: 'Internal server error'
     *               message: 'Failed to retrieve configuration'
     *               statusCode: 500
     */
    const NO_STORE = 'no-store, no-cache, must-revalidate, proxy-revalidate';

    // Never serve cached config when the client explicitly asks to bypass caching
    // (bootstraps and devices often set these to avoid stale mode/pin flashes).
    const wantsFreshConfig = req => {
        const nocache = req.query?.nocache;
        const hasNoCacheQuery = nocache === '1' || nocache === 'true' || nocache === true;
        const cc = String(req.headers['cache-control'] || '').toLowerCase();
        const pragma = String(req.headers.pragma || '').toLowerCase();
        const hasNoCacheHeader =
            cc.includes('no-store') || cc.includes('no-cache') || pragma.includes('no-cache');
        // Common cache-busters used by the frontend to guarantee freshness
        const hasCacheBuster = req.query?._t !== undefined || req.query?.cb !== undefined;
        return hasNoCacheQuery || hasNoCacheHeader || hasCacheBuster;
    };

    /** Which device is asking: by header, or in the address for whoever cannot send headers */
    const asId = value => (value ? String(value).slice(0, 200) : undefined);
    const identify = req => ({
        deviceId: asId(req.get('X-Device-Id') || req.query.deviceId),
        installIds: [...new Set([...getBrowserIds(req.headers).reverse(), req.query.installId])]
            .map(asId)
            .filter(Boolean),
        hardwareId: asId(req.get('X-Hardware-Id') || req.query.hardwareId),
    });

    const serveCached = cacheMiddleware({
        ttl: 30000, // 30 seconds
        // Only the server may keep a copy; browsers and proxies always ask again
        cacheControl: NO_STORE,
        skipIf: wantsFreshConfig,
        // Vary on device-identifying headers so cache doesn't bleed across devices
        varyHeaders: [
            'Accept-Encoding',
            'User-Agent',
            'X-Device-Id',
            'X-Install-Id',
            'X-Hardware-Id',
        ],
        // Everything that decides which device this is, or what it gets
        keyGenerator: req => {
            const { deviceId, installIds, hardwareId } = identify(req);
            return `GET:/get-config#${JSON.stringify([
                deviceId || '',
                installIds,
                // This id only counts for the address of the device
                hardwareId ? [hardwareId, req.ip] : '',
                // The answer tells a device on the allow list that it is on there
                !!req.deviceBypass,
                isDebug ? req.get('user-agent') : '',
            ])}`;
        },
    });

    router.get(
        '/',
        // @ts-ignore - Express router overload issue with cacheMiddleware
        validateGetConfigQuery,
        serveCached,
        async (/** @type {ConfigRequest} */ req, res) => {
            // /get-config is dynamic per device/profile and should never be cached by the browser
            // or intermediary proxies. We may still do short server-side caching when allowed.
            res.set('Cache-Control', NO_STORE);
            res.set('Pragma', 'no-cache');
            res.set('Expires', '0');

            // Helper: normalize to a JSON-safe plain structure (drop functions/symbols, handle BigInt, Dates, NaN/Infinity)
            function toPlainJSONSafe(value, seen = new WeakSet()) {
                const t = typeof value;
                if (
                    value == null ||
                    t === 'string' ||
                    t === 'boolean' ||
                    (t === 'number' && Number.isFinite(value))
                )
                    return value;
                if (t === 'number') return 0; // normalize NaN/Infinity
                if (t === 'bigint') {
                    const num = Number(value);
                    return Number.isFinite(num) ? num : value.toString();
                }
                if (value instanceof Date) return value.toISOString();
                if (Array.isArray(value)) return value.map(v => toPlainJSONSafe(v, seen));
                if (t === 'function' || t === 'symbol') return undefined; // drop
                if (t === 'object') {
                    if (seen.has(value)) return undefined; // break cycles
                    seen.add(value);
                    const isPlain = Object.prototype.toString.call(value) === '[object Object]';
                    if (!isPlain) return undefined; // drop exotic objects (Map, Set, Buffer, etc.)
                    const out = {};
                    for (const [k, v] of Object.entries(value)) {
                        const pv = toPlainJSONSafe(v, seen);
                        if (pv !== undefined) out[k] = pv;
                    }
                    return out;
                }
                return undefined;
            }

            const userAgent = req.get('user-agent') || '';
            const isMobile = /Mobile|Android|iPhone|iPad/i.test(userAgent);

            if (isDebug) {
                logger.debug(
                    `[get-config] Request from ${isMobile ? 'mobile' : 'desktop'} device: ${userAgent.substring(0, 50)}...`
                );
            }

            // Base public config
            const wallartDefaults = {
                enabled: false,
                itemsPerScreen: 30,
                columns: 6,
                transitionInterval: 30,
                density: 'medium',
                refreshRate: 6,
                randomness: 3,
                animationType: 'fade',
                layoutVariant: 'heroGrid',
                ambientGradient: false,
                autoRefresh: true,
                layoutSettings: {
                    heroGrid: {
                        heroSide: 'left',
                        heroRotationMinutes: 10,
                        biasAmbientToHero: true,
                    },
                },
            };
            const baseConfig = {
                clockWidget: config.clockWidget !== false,
                clockTimezone: config.clockTimezone || 'auto',
                clockFormat: config.clockFormat || '24h',
                displayRotation: config.displayRotation || 0,
                syncEnabled: config.syncEnabled ?? true, // Or 'different'
                syncAlignMaxDelayMs: Number.isFinite(Number(config.syncAlignMaxDelayMs))
                    ? Number(config.syncAlignMaxDelayMs)
                    : 1200,
                cinemaMode: config.cinemaMode || false,
                cinemaOrientation: config.cinema?.orientation || config.cinemaOrientation || 'auto',
                cinema: config.cinema || {},
                screensaverMode: config.screensaverMode || { orientation: 'auto' },
                wallartMode: { ...wallartDefaults, ...(config.wallartMode || {}) },
                transitionIntervalSeconds: config.transitionIntervalSeconds || 15,
                backgroundRefreshMinutes: Number.isFinite(Number(config.backgroundRefreshMinutes))
                    ? Number(config.backgroundRefreshMinutes)
                    : 60,
                showClearLogo: config.showClearLogo !== false,
                showPoster: config.showPoster !== false,
                showMetadata: config.showMetadata === true,
                showRottenTomatoes: config.showRottenTomatoes !== false,
                rottenTomatoesMinimumScore: config.rottenTomatoesMinimumScore || 0,
                transitionEffect: config.transitionEffect || 'kenburns',
                guessTheFilm: config.guessTheFilm || 'off',
                effectPauseTime: config.effectPauseTime || 2,
                kenBurnsEffect: config.kenBurnsEffect || { enabled: true, durationSeconds: 20 },
                uiScaling: config.uiScaling || {
                    content: 100,
                    clearlogo: 100,
                    clock: 100,
                    global: 100,
                },
                // This answer is public: no addresses, user names or passwords
                mediaServers: Array.isArray(config.mediaServers)
                    ? config.mediaServers.map(({ name, type, enabled }) => ({
                          name,
                          type,
                          enabled: enabled === true,
                      }))
                    : null,
                localDirectory: config.localDirectory
                    ? {
                          enabled: config.localDirectory.enabled || false,
                      }
                    : null,
                pauseIndicator: config.pauseIndicator || { enabled: true },
                screenMenu: config.screenMenu || { enabled: true },
                burnInPrevention: config.burnInPrevention || null,
                ownPosters: config.ownPosters || null,
                displaySchedule: config.displaySchedule || { enabled: false },
            };

            // Try to identify device and merge settings from profile (Global < Profile)
            let merged = baseConfig;
            let askedBy = null; // The device, when it is a known one
            try {
                const { deviceId, installIds, hardwareId } = identify(req);
                const installId = installIds[0];

                // Every browser has an install id cookie, also one that is no display
                const hasAnyId = !!(
                    deviceId ||
                    req.get('X-Install-Id') ||
                    req.query.installId ||
                    hardwareId
                );
                const deviceLogKey = [
                    req.ip || 'unknown-ip',
                    deviceId || '',
                    installId || '',
                    hardwareId || '',
                ].join('|');

                if (isDebug) {
                    logThrottled(
                        'debug',
                        `get-config:ident:${deviceLogKey}`,
                        '[get-config] Device identification attempt',
                        {
                            deviceId: deviceId || null,
                            installId: installId || null,
                            hardwareId: hardwareId || null,
                            hasAnyId,
                        },
                        60_000
                    );
                }

                let device = null;
                if (deviceId) {
                    device = await deviceStore.getById(deviceId);
                }
                for (const id of installIds) {
                    device ||= await deviceStore.findByInstallId?.(id);
                }
                if (!device && hardwareId && deviceStore.findByHardwareId) {
                    device = await deviceStore.findByHardwareId(hardwareId, req.ip);
                }

                askedBy = device;

                if (!device && hasAnyId) {
                    // Normal for a screen that is not connected, or a preview
                    logThrottled(
                        'debug',
                        `get-config:not-found:${deviceLogKey}`,
                        '[get-config] Device lookup result',
                        {
                            deviceFound: false,
                            deviceId: null,
                            profileId: null,
                            installId: installId || null,
                            hardwareId: hardwareId || null,
                        },
                        300_000
                    );
                } else if (isDebug) {
                    logThrottled(
                        'debug',
                        `get-config:found:${deviceLogKey}:${device?.id || 'none'}`,
                        '[get-config] Device lookup result',
                        {
                            deviceFound: !!device,
                            deviceId: device?.id || null,
                            profileId: device?.profileId || null,
                        },
                        60_000
                    );
                }

                // Apply profile settings if device has profileId
                let fromProfile = {};
                try {
                    if (device && device.profileId && profilesStore) {
                        const profile = await profilesStore.getById(device.profileId);
                        if (isDebug) {
                            logger.debug('[get-config] Profile lookup', {
                                profileId: device.profileId,
                                profileFound: !!profile,
                                hasSettings: !!profile?.settings,
                                cinemaMode: profile?.settings?.cinemaMode,
                                wallartEnabled: profile?.settings?.wallartMode?.enabled,
                            });
                        }
                        if (profile && profile.settings && typeof profile.settings === 'object') {
                            fromProfile = profile.settings;
                            if (isDebug) {
                                logger.debug('[get-config] Applied profile settings', {
                                    deviceId: device.id,
                                    profileId: device.profileId,
                                });
                            }
                        }
                    }
                } catch (pe) {
                    if (isDebug)
                        logger.debug('[get-config] Profile merge failed', {
                            error: pe?.message,
                        });
                }

                // Merge order: Global < Profile (profile settings override global)
                merged = replaceDays(deepMerge({}, baseConfig, fromProfile || {}), fromProfile);
                if (isDebug) {
                    const pKeys = Object.keys(fromProfile || {});
                    if (pKeys.length) {
                        logger.debug('[get-config] Applied profile overrides', {
                            deviceId: device?.id,
                            profileId: device?.profileId || null,
                            profileKeys: pKeys,
                        });
                    }
                }

                // Map root-level profile settings into nested cinema object
                // Profile Builder stores settings at root level, but cinema-display.js expects them nested
                if (fromProfile && Object.keys(fromProfile).length > 0) {
                    merged.cinema = merged.cinema || {};

                    // Orientation
                    if (fromProfile.cinemaOrientation) {
                        merged.cinema.orientation = fromProfile.cinemaOrientation;
                    }

                    // Rotation interval
                    if (fromProfile.cinemaRotationInterval !== undefined) {
                        merged.cinema.rotationIntervalMinutes = fromProfile.cinemaRotationInterval;
                    }

                    // Header settings (full merge including typography and contextHeaders)
                    if (fromProfile.cinemaHeader) {
                        merged.cinema.header = merged.cinema.header || {};
                        if (fromProfile.cinemaHeader.enabled !== undefined) {
                            merged.cinema.header.enabled = fromProfile.cinemaHeader.enabled;
                        }
                        if (fromProfile.cinemaHeader.text !== undefined) {
                            merged.cinema.header.text = fromProfile.cinemaHeader.text;
                        }
                        // Handle contextHeaders - can be boolean (legacy) or object (new)
                        if (typeof fromProfile.cinemaHeader.contextHeaders === 'boolean') {
                            merged.cinema.header.contextHeaders =
                                merged.cinema.header.contextHeaders || {};
                            merged.cinema.header.contextHeaders.enabled =
                                fromProfile.cinemaHeader.contextHeaders;
                        } else if (
                            typeof fromProfile.cinemaHeader.contextHeaders === 'object' &&
                            fromProfile.cinemaHeader.contextHeaders
                        ) {
                            merged.cinema.header.contextHeaders = deepMerge(
                                {},
                                merged.cinema.header.contextHeaders || {},
                                fromProfile.cinemaHeader.contextHeaders
                            );
                        }
                        // Merge typography settings
                        if (fromProfile.cinemaHeader.typography) {
                            merged.cinema.header.typography = deepMerge(
                                {},
                                merged.cinema.header.typography || {},
                                fromProfile.cinemaHeader.typography
                            );
                        }
                    }

                    // Footer settings (full merge including typography)
                    if (fromProfile.cinemaFooter) {
                        merged.cinema.footer = merged.cinema.footer || {};
                        if (fromProfile.cinemaFooter.enabled !== undefined) {
                            merged.cinema.footer.enabled = fromProfile.cinemaFooter.enabled;
                        }
                        if (fromProfile.cinemaFooter.type !== undefined) {
                            merged.cinema.footer.type = fromProfile.cinemaFooter.type;
                        }
                        if (fromProfile.cinemaFooter.marqueeText !== undefined) {
                            merged.cinema.footer.marqueeText = fromProfile.cinemaFooter.marqueeText;
                        }
                        if (fromProfile.cinemaFooter.taglineMarquee !== undefined) {
                            merged.cinema.footer.taglineMarquee =
                                fromProfile.cinemaFooter.taglineMarquee;
                        }
                        // Merge typography settings
                        if (fromProfile.cinemaFooter.typography) {
                            merged.cinema.footer.typography = deepMerge(
                                {},
                                merged.cinema.footer.typography || {},
                                fromProfile.cinemaFooter.typography
                            );
                        }
                    }

                    // Now Playing settings
                    if (fromProfile.cinemaNowPlaying) {
                        merged.cinema.nowPlaying = deepMerge(
                            {},
                            merged.cinema.nowPlaying || {},
                            fromProfile.cinemaNowPlaying
                        );
                    }

                    // Timeline border (goes into nowPlaying.timelineBorder)
                    if (fromProfile.cinemaTimelineBorder) {
                        merged.cinema.nowPlaying = merged.cinema.nowPlaying || {};
                        merged.cinema.nowPlaying.timelineBorder = deepMerge(
                            {},
                            merged.cinema.nowPlaying.timelineBorder || {},
                            fromProfile.cinemaTimelineBorder
                        );
                    }

                    // Background settings (new structure with mode, solidColor, blurAmount, vignette)
                    if (fromProfile.cinemaBackground) {
                        merged.cinema.background = deepMerge(
                            {},
                            merged.cinema.background || {},
                            fromProfile.cinemaBackground
                        );
                        // Also handle legacy 'style' -> 'mode' and 'blur' -> 'blurAmount' mapping
                        if (
                            fromProfile.cinemaBackground.style &&
                            !fromProfile.cinemaBackground.mode
                        ) {
                            merged.cinema.background.mode = fromProfile.cinemaBackground.style;
                        }
                        if (
                            fromProfile.cinemaBackground.blur !== undefined &&
                            fromProfile.cinemaBackground.blurAmount === undefined
                        ) {
                            merged.cinema.background.blurAmount = fromProfile.cinemaBackground.blur;
                        }
                    }

                    // Poster settings (new structure: cinemaPoster with all settings)
                    if (fromProfile.cinemaPoster) {
                        merged.cinema.poster = deepMerge(
                            {},
                            merged.cinema.poster || {},
                            fromProfile.cinemaPoster
                        );
                        // Map transitionMode/singleTransition to cinematicTransitions
                        if (
                            fromProfile.cinemaPoster.transitionMode ||
                            fromProfile.cinemaPoster.singleTransition
                        ) {
                            merged.cinema.poster.cinematicTransitions =
                                merged.cinema.poster.cinematicTransitions || {};
                            if (fromProfile.cinemaPoster.transitionMode) {
                                merged.cinema.poster.cinematicTransitions.selectionMode =
                                    fromProfile.cinemaPoster.transitionMode;
                            }
                            if (fromProfile.cinemaPoster.singleTransition) {
                                merged.cinema.poster.cinematicTransitions.singleTransition =
                                    fromProfile.cinemaPoster.singleTransition;
                            }
                        }
                    }

                    // Legacy: cinemaPosterStyle (old profile format)
                    if (fromProfile.cinemaPosterStyle && !fromProfile.cinemaPoster) {
                        merged.cinema.poster = merged.cinema.poster || {};
                        if (fromProfile.cinemaPosterStyle.layout) {
                            merged.cinema.poster.style = fromProfile.cinemaPosterStyle.layout;
                        }
                        if (fromProfile.cinemaPosterStyle.transition) {
                            merged.cinema.poster.cinematicTransitions =
                                merged.cinema.poster.cinematicTransitions || {};
                            merged.cinema.poster.cinematicTransitions.singleTransition =
                                fromProfile.cinemaPosterStyle.transition;
                        }
                    }

                    // Metadata settings (new separate object)
                    if (fromProfile.cinemaMetadata) {
                        merged.cinema.metadata = deepMerge(
                            {},
                            merged.cinema.metadata || {},
                            fromProfile.cinemaMetadata
                        );
                        // Map specs settings
                        if (
                            fromProfile.cinemaMetadata.specsStyle ||
                            fromProfile.cinemaMetadata.specsIconSet
                        ) {
                            merged.cinema.metadata.specs = merged.cinema.metadata.specs || {};
                            if (fromProfile.cinemaMetadata.specsStyle) {
                                merged.cinema.metadata.specs.style =
                                    fromProfile.cinemaMetadata.specsStyle;
                            }
                            if (fromProfile.cinemaMetadata.specsIconSet) {
                                merged.cinema.metadata.specs.iconSet =
                                    fromProfile.cinemaMetadata.specsIconSet;
                            }
                        }
                        // Map individual show* to specs object
                        if (fromProfile.cinemaMetadata.showResolution !== undefined) {
                            merged.cinema.metadata.specs = merged.cinema.metadata.specs || {};
                            merged.cinema.metadata.specs.showResolution =
                                fromProfile.cinemaMetadata.showResolution;
                        }
                        if (fromProfile.cinemaMetadata.showAudio !== undefined) {
                            merged.cinema.metadata.specs = merged.cinema.metadata.specs || {};
                            merged.cinema.metadata.specs.showAudio =
                                fromProfile.cinemaMetadata.showAudio;
                        }
                        if (fromProfile.cinemaMetadata.showHDR !== undefined) {
                            merged.cinema.metadata.specs = merged.cinema.metadata.specs || {};
                            merged.cinema.metadata.specs.showHDR =
                                fromProfile.cinemaMetadata.showHDR;
                        }
                        if (fromProfile.cinemaMetadata.showAspectRatio !== undefined) {
                            merged.cinema.metadata.specs = merged.cinema.metadata.specs || {};
                            merged.cinema.metadata.specs.showAspectRatio =
                                fromProfile.cinemaMetadata.showAspectRatio;
                        }
                    }

                    // Promotional settings (deep merge with nested trailer/qrCode)
                    if (fromProfile.cinemaPromotional) {
                        merged.cinema.promotional = deepMerge(
                            {},
                            merged.cinema.promotional || {},
                            fromProfile.cinemaPromotional
                        );
                    }

                    // Global effects (all settings including contrast, brightness, tint, etc.)
                    if (fromProfile.cinemaGlobalEffects) {
                        merged.cinema.globalEffects = deepMerge(
                            {},
                            merged.cinema.globalEffects || {},
                            fromProfile.cinemaGlobalEffects
                        );
                        // Legacy mapping: 'font' -> 'fontFamily'
                        if (
                            fromProfile.cinemaGlobalEffects.font &&
                            !fromProfile.cinemaGlobalEffects.fontFamily
                        ) {
                            merged.cinema.globalEffects.fontFamily =
                                fromProfile.cinemaGlobalEffects.font;
                        }
                        // Legacy mapping: 'colorScheme' -> 'textColorMode'
                        if (
                            fromProfile.cinemaGlobalEffects.colorScheme &&
                            !fromProfile.cinemaGlobalEffects.textColorMode
                        ) {
                            merged.cinema.globalEffects.textColorMode =
                                fromProfile.cinemaGlobalEffects.colorScheme;
                        }
                    }

                    // Ambilight settings
                    if (fromProfile.cinemaAmbilight) {
                        merged.cinema.ambilight = deepMerge(
                            {},
                            merged.cinema.ambilight || {},
                            fromProfile.cinemaAmbilight
                        );
                    }

                    // Screensaver orientation
                    if (fromProfile.screensaverOrientation) {
                        merged.screensaverMode = merged.screensaverMode || {};
                        merged.screensaverMode.orientation = fromProfile.screensaverOrientation;
                    }

                    // Wallart orientation (if stored separately)
                    if (fromProfile.wallartOrientation) {
                        merged.wallartMode = merged.wallartMode || {};
                        merged.wallartMode.orientation = fromProfile.wallartOrientation;
                    }
                }

                // Merge per-device settings override last (Global < Profile < DeviceOverride)
                // These overrides are expected to already be in the public config shape
                // (e.g. { cinema: { nowPlaying: { ... } } }).
                try {
                    const deviceOverride =
                        device &&
                        device.settingsOverride &&
                        typeof device.settingsOverride === 'object'
                            ? device.settingsOverride
                            : null;
                    if (deviceOverride) {
                        merged = replaceDays(deepMerge({}, merged, deviceOverride), deviceOverride);
                        if (isDebug) {
                            logger.debug('[get-config] Applied device settingsOverride', {
                                deviceId: device?.id || null,
                                overrideKeys: Object.keys(deviceOverride || {}),
                            });
                        }
                    }
                } catch (de) {
                    if (isDebug)
                        logger.debug('[get-config] Device override merge failed', {
                            error: de?.message,
                        });
                }
            } catch (e) {
                if (isDebug) {
                    logger.debug('[get-config] Override merge failed', { error: e?.message });
                }
            }

            // An evening of film night goes over everything, and only for as long as it takes
            merged = filmNight()?.settingsFor(askedBy, merged) || merged;

            // Backward-compatible: migrate deprecated cinematic transition names in the outgoing payload
            try {
                normalizeCinematicTransitions(merged);
            } catch (_) {
                // best-effort; never block /get-config
            }

            // Whether there are extras of Front Row for this screen to load
            const extras = frontRow?.forScreens();
            if (extras) merged = { ...merged, frontRow: extras };

            merged.ownPosters = await ownPostersForScreen(config, merged.ownPosters);

            const nowPlaying = merged.cinema?.nowPlaying;
            if (nowPlaying)
                merged.cinema = { ...merged.cinema, nowPlaying: playingFor(nowPlaying, config) };

            // Build final payload and ensure it's safe to stringify
            const finalPayload = {
                ...merged,
                version, // A screen with the scripts of another version loads its page again
                _debug: isDebug
                    ? {
                          isMobile,
                          userAgent: userAgent.substring(0, 100),
                          configTimestamp: Date.now(),
                      }
                    : undefined,
            };

            let safeObjToSend = finalPayload;
            try {
                JSON.stringify(finalPayload);
            } catch (_) {
                try {
                    safeObjToSend = toPlainJSONSafe(finalPayload);
                    JSON.stringify(safeObjToSend);
                    if (isDebug)
                        logger.debug('[get-config] Response normalized via safe serializer');
                } catch (err) {
                    safeObjToSend = toPlainJSONSafe({ ...merged, _debug: undefined }) || {};
                    if (isDebug)
                        logger.debug(
                            '[get-config] Failed to serialize full config, returned minimal',
                            { error: err?.message }
                        );
                }
            }

            // If device bypass is active, surface flag
            try {
                if (req.deviceBypass) {
                    /** @type {any} */ (safeObjToSend).deviceMgmt =
                        /** @type {any} */ (safeObjToSend).deviceMgmt || {};
                    /** @type {any} */ (safeObjToSend).deviceMgmt.bypassActive = true;
                }
            } catch (_) {
                // ignore
            }
            // Prevent caching of config (important for profile-based settings)
            res.set('Cache-Control', NO_STORE);
            res.set('Pragma', 'no-cache');
            res.set('Expires', '0');
            res.json(safeObjToSend);
        }
    );

    return router;
};
