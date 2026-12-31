/**
 * Frontend Pages Routes
 * Serves HTML pages for admin panel and display modes with asset versioning
 */

const express = require('express');
const { requestLimiter } = require('../middleware/rateLimiter');
const { DISPLAY_WITH_SLASH, withoutSlash } = require('../middleware/static-files');
const { rememberDevice } = require('../lib/pending-device');
const fs = require('fs');
const path = require('path');

/**
 * @typedef {Object} SessionData
 * @property {Object} [user] - Authenticated user
 * @property {boolean} [tfa_required] - 2FA verification required
 */

/**
 * @typedef {Object} FrontendRequestExtensions
 * @property {SessionData} [session] - Express session
 * @property {boolean} [deviceBypass] - Device bypass mode enabled
 */

/**
 * @typedef {import('express').Request & FrontendRequestExtensions} FrontendRequest
 */

/**
 * Create frontend pages router
 * @param {Object} deps - Dependencies
 * @param {Function} deps.isAdminSetup - Check if admin is set up
 * @param {Function} deps.isAuthenticated - Authentication middleware
 * @param {Function} deps.getAssetVersions - Get asset version map
 * @param {string} deps.ASSET_VERSION - Fallback version string
 * @param {Object} deps.logger - Logger instance
 * @param {string} deps.publicDir - Public directory path
 * @param {Function} deps.getConfig - Get current server config
 * @param {() => boolean} [deps.hasMedia] - Whether there are titles to show
 * @param {string} [deps.ipAddress] - Address of this computer in the home network
 * @returns {express.Router} Configured router
 */
module.exports = function createFrontendPagesRouter({
    isAdminSetup,
    isAuthenticated,
    getAssetVersions,
    ASSET_VERSION,
    logger,
    publicDir,
    getConfig,
    hasMedia = () => false,
    ipAddress,
}) {
    const router = express.Router();
    const appVersion = require('../package.json').version;

    /** The folder a reverse proxy puts before every address, or nothing */
    const prefixOf = req => {
        const prefix = String(req.headers['x-forwarded-prefix'] || '');
        // Local paths only: '//host' or '/\\host' would lead to another site
        return /^(\/[\w.~-]+)+\/?$/.test(prefix) ? prefix.replace(/\/$/, '') : '';
    };

    /**
     * Before there is an admin account a screen would load forever. Say where to go instead,
     * unless somebody wrote the settings by hand and there are posters already.
     */
    const finishFirst = (req, res, next) => {
        if (isAdminSetup() || hasMedia()) return next();
        const [, name = '', port = ''] =
            /^([\w.-]+|\[[\da-f:]+\])(:\d+)?$/i.exec(req.get('host') || '') || [];
        const own = !name || /^(localhost|127\.|\[::1\])/i.test(name);
        // Opened on this computer itself: from elsewhere it has another address
        const host = own && ipAddress && ipAddress !== '127.0.0.1' ? ipAddress : name;
        const address = `${req.protocol === 'https' ? 'https://' : ''}${host}${port}${prefixOf(req)}/admin`;
        fs.readFile(path.join(publicDir, 'unfinished.html'), 'utf8', (err, contents) => {
            if (err) return next(err);
            res.setHeader('Cache-Control', 'no-store');
            res.send(contents.replace('{{ADDRESS}}', () => address));
        });
    };

    /**
     * Give every file of a display page an address that changes with the file itself. With only the
     * version of Posterrama in it, a browser can go on using an old file in a new page.
     */
    const stampFiles = (html, versions) =>
        html.replace(/([\w./-]+)\?v=\{\{ASSET_VERSION\}\}/g, (all, file) => {
            const changed = versions[file.replace(/^\.?\//, '')];
            return changed ? `${file}?v=${ASSET_VERSION}-${changed}` : all;
        });

    // One version for all files of the operating pages; the files themselves are never cached
    const adminAssetVersion = () =>
        getAssetVersions(path.dirname(publicDir))['app.css'] || ASSET_VERSION;

    const debugViewerPresence = {
        value: null,
        atMs: 0,
        inFlight: null,
        ttlMs: 60_000,
    };

    const debugViewerOnDisk = path.join(publicDir, 'debug-viewer.js');

    function refreshDebugViewerPresence() {
        const now = Date.now();
        if (debugViewerPresence.inFlight) return;
        if (
            debugViewerPresence.value !== null &&
            now - debugViewerPresence.atMs < debugViewerPresence.ttlMs
        )
            return;

        debugViewerPresence.inFlight = fs.promises
            .access(debugViewerOnDisk, fs.constants.F_OK)
            .then(() => {
                debugViewerPresence.value = true;
                debugViewerPresence.atMs = Date.now();
            })
            .catch(() => {
                debugViewerPresence.value = false;
                debugViewerPresence.atMs = Date.now();
            })
            .finally(() => {
                debugViewerPresence.inFlight = null;
            });
    }
    // Known before the first screen asks for its page
    refreshDebugViewerPresence();

    /**
     * Helper: Inject debug viewer script if enabled in config
     * @param {string} html - HTML content
     * @param {Object} config - Server config
     * @returns {string} HTML with debug viewer injected (if enabled)
     */
    function injectDebugViewer(html, config) {
        // Debug logging
        logger.debug('[DebugViewer] Inject check:', {
            hasConfig: !!config,
            hasClientDebugViewer: !!(config && config.clientDebugViewer),
            enabled: !!(config && config.clientDebugViewer && config.clientDebugViewer.enabled),
        });

        if (!config || !config.clientDebugViewer || !config.clientDebugViewer.enabled) {
            return html;
        }

        // Never block the request path: refresh in background and inject only if the
        // cached presence says the file exists.
        refreshDebugViewerPresence();
        if (debugViewerPresence.value !== true) {
            return html;
        }

        const versions = getAssetVersions(path.resolve(publicDir, '..'));
        const debugViewerScript = `\n    <script src="/debug-viewer.js?v=${versions['debug-viewer.js'] || ASSET_VERSION}"></script>`;

        logger.debug('[DebugViewer] Injecting debug-viewer.js script');

        // Inject before closing </head> tag
        return html.replace('</head>', `${debugViewerScript}\n</head>`);
    }

    /**
     * @swagger
     * /setup.html:
     *   get:
     *     summary: Redirect to admin setup
     *     description: Redirects legacy setup.html requests to the unified admin setup route
     *     tags: ['Frontend']
     *     responses:
     *       302:
     *         description: Redirect to /admin/setup
     */
    router.get('/setup.html', (req, res) => {
        // Preserve any query string (e.g., ?complete=1) so the setup completion logic can run
        const originalUrl = req.originalUrl || req.url || '/setup.html';
        const queryIndex = originalUrl.indexOf('?');
        const query = queryIndex !== -1 ? originalUrl.substring(queryIndex) : '';
        res.redirect(`/admin/setup${query}`);
    });

    /**
     * @swagger
     * /login.html:
     *   get:
     *     summary: Redirect to admin login
     *     description: Redirects legacy login.html requests to the unified admin login route
     *     tags: ['Frontend']
     *     responses:
     *       302:
     *         description: Redirect to /admin/login
     */
    router.get('/login.html', (req, res) => {
        res.redirect('/admin/login');
    });

    /**
     * @swagger
     * /2fa-verify.html:
     *   get:
     *     summary: Serve 2FA verification page or redirect
     *     description: >
     *       Serves the 2FA verification page if user is in an active 2FA flow,
     *       otherwise redirects to login page for security.
     *     tags: ['Frontend']
     *     responses:
     *       200:
     *         description: 2FA verification page HTML
     *         content:
     *           text/html:
     *             schema:
     *               type: string
     *       302:
     *         description: Redirect to /admin/login if not in 2FA flow
     */
    router.get('/2fa-verify.html', requestLimiter, (/** @type {FrontendRequest} */ req, res) => {
        // Only allow access to 2FA page if user is in the middle of 2FA verification
        if (req.session && req.session.tfa_required) {
            res.sendFile(path.join(publicDir, '2fa-verify.html'));
        } else {
            res.redirect('/admin/login');
        }
    });

    /**
     * @swagger
     * /logs:
     *   get:
     *     summary: Redirect to admin logs
     *     description: Redirects /logs requests to unified admin logs route (requires authentication)
     *     tags: ['Frontend']
     *     responses:
     *       302:
     *         description: Redirect to /admin/logs
     */
    // @ts-ignore - Express router overload issue with isAuthenticated middleware
    router.get('/logs', isAuthenticated, (req, res) => {
        // Redirect to admin/logs route instead
        res.redirect('/admin/logs');
    });

    /**
     * @swagger
     * /logs.html:
     *   get:
     *     summary: Redirect to admin logs
     *     description: Redirects logs.html requests to unified admin logs route (requires authentication)
     *     tags: ['Frontend']
     *     responses:
     *       302:
     *         description: Redirect to /admin/logs
     */
    // @ts-ignore - Express router overload issue with isAuthenticated middleware
    router.get('/logs.html', isAuthenticated, (req, res) => {
        // Redirect to admin/logs route instead
        res.redirect('/admin/logs');
    });

    /**
     * @swagger
     * /performance:
     *   get:
     *     summary: Redirect to the performance page of the admin
     *     description: Redirects to System, Performance in the admin (requires authentication)
     *     tags: ['Frontend']
     *     responses:
     *       302:
     *         description: Redirect to /admin#system/performance
     */
    // @ts-ignore - Express router overload issue with isAuthenticated middleware
    router.get('/performance', requestLimiter, isAuthenticated, (req, res) => {
        res.redirect('/admin#system/performance');
    });

    /**
     * @swagger
     * /preview:
     *   get:
     *     summary: Preview page
     *     description: Redirects to display mode with preview flag
     *     tags: ['Frontend']
     *     parameters:
     *       - in: query
     *         name: mode
     *         schema:
     *           type: string
     *           enum: [screensaver, cinema, wallart]
     *         description: Display mode to preview
     *     responses:
     *       302:
     *         description: Redirect to display page with preview flag
     */
    router.get('/preview', (req, res) => {
        const mode = req.query.mode || 'screensaver';
        let targetPath = '/screensaver';
        if (mode === 'cinema') targetPath = '/cinema';
        else if (mode === 'wallart') targetPath = '/wallart';

        res.redirect(`${targetPath}?preview=1`);
    });

    /**
     * @swagger
     * /admin:
     *   get:
     *     summary: Admin panel homepage
     *     description: Serves admin panel with auto-register support and asset versioning
     *     tags: ['Admin']
     *     responses:
     *       200:
     *         description: Admin panel HTML
     *       302:
     *         description: Redirect to setup or login
     */
    router.get(
        ['/admin', '/admin.html'],
        requestLimiter,
        (/** @type {FrontendRequest} */ req, res, next) => {
            // Check for auto-register parameters from QR code
            const autoRegister = req.query['auto-register'];
            const deviceId = req.query['device-id'];
            const deviceName = req.query['device-name'];

            if (autoRegister === 'true' && deviceId) {
                logger.info(
                    `[Auto-Register] QR code scan detected: device-id=${deviceId}, device-name=${deviceName}`
                );

                if (req.session.user) {
                    logger.info(
                        `[Auto-Register] User authenticated, serving admin panel with auto-register parameters`
                    );
                } else {
                    logger.info(`[Auto-Register] User not authenticated, redirecting to login`);
                    rememberDevice(req, res, { deviceId, deviceName });
                    return res.redirect('/admin/login');
                }
            }

            if (!autoRegister && !req.session.user) {
                return res.redirect('/admin/login');
            }

            // Cache-busting for HTML
            try {
                const params = new URLSearchParams(
                    Object.fromEntries(
                        Object.entries(req.query || {}).map(([k, v]) => [k, String(v)])
                    )
                );
                if (!params.has('v')) {
                    const v = Math.floor(Date.now() / 1000).toString(36);
                    params.set('v', v);
                    const qs = params.toString();
                    return res.redirect(`/admin?${qs}`);
                }
            } catch (_) {
                /* non-fatal */
            }

            if (!isAdminSetup()) {
                return res.redirect('/admin/setup');
            }

            isAuthenticated(req, res, () => {
                const filePath = path.join(publicDir, 'admin.html');
                fs.readFile(filePath, 'utf8', (err, contents) => {
                    if (err) return next(err);

                    const stamped = contents
                        .replace(/\{\{ASSET_VERSION\}\}/g, adminAssetVersion())
                        .replace(/\{\{APP_VERSION\}\}/g, appVersion);

                    res.setHeader('Cache-Control', 'no-cache');
                    res.send(stamped);
                });
            });
        }
    );

    /**
     * @swagger
     * /:
     *   get:
     *     summary: Main index/landing page
     *     description: Serves the landing page with configurable redirect behavior
     *     tags: ['Frontend']
     *     responses:
     *       200:
     *         description: Landing page HTML
     *       302:
     *         description: Redirect to display mode (if configured), or to setup without an admin account
     */
    router.get(
        ['/', '/index.html'],
        requestLimiter,
        (/** @type {FrontendRequest} */ req, res, next) => {
            // Configurable root redirect
            let stay = false;
            try {
                let cfg = null;
                try {
                    const raw = typeof getConfig === 'function' ? getConfig() : null;
                    // server.js passes the Config singleton; unwrap to the raw config object for
                    // fields (like rootRoute) that are not exposed as direct getters.
                    cfg =
                        raw &&
                        typeof raw === 'object' &&
                        raw.config &&
                        typeof raw.config === 'object'
                            ? raw.config
                            : raw;
                } catch (_) {
                    cfg = null;
                }
                const rr = cfg?.rootRoute || {};
                const behavior = rr.behavior || 'landing';
                const bypassParam = rr.bypassParam || 'landing';
                const wantsBypass = bypassParam && typeof req.query?.[bypassParam] !== 'undefined';

                stay = behavior === 'redirect' || wantsBypass;

                // Nothing works before there is an admin account, so start there
                if (!isAdminSetup() && !(behavior === 'redirect' && hasMedia())) {
                    res.setHeader('Cache-Control', 'no-store');
                    return res.redirect(302, `${prefixOf(req)}/admin/setup`);
                }

                if (behavior === 'redirect' && !wantsBypass) {
                    // The mode of Look. The displays go there themselves when they are at another
                    // page, so rootRoute.defaultMode of older settings has no use any more.
                    let targetPath = '/screensaver';
                    if (cfg?.cinemaMode) targetPath = '/cinema';
                    else if (cfg?.wallartMode?.enabled) targetPath = '/wallart';

                    // Keep the query: it can hold a pairing code
                    const query = String(req.originalUrl || '').match(/\?.*$/)?.[0] || '';
                    const location = `${prefixOf(req)}${targetPath}${query}`;
                    const status = Number(rr.statusCode) === 307 ? 307 : 302;
                    res.setHeader('Cache-Control', 'no-store');
                    res.setHeader('Pragma', 'no-cache');
                    res.setHeader('Expires', '0');
                    return res.redirect(status, location);
                }
            } catch (e) {
                /* fall through to landing */
            }

            // Log device access (deduplicated)
            const isAdminAccess = req.headers.referer?.includes('/admin') || req.deviceBypass;

            if (!isAdminAccess) {
                const ip = req.ip;
                const userAgent = req.headers['user-agent'] || 'Unknown';
                const deviceKey = `${ip}|${userAgent.substring(0, 50)}`;

                if (!global.deviceAccessLog)
                    global.deviceAccessLog = { data: new Map(), lastReset: Date.now() };
                const now = Date.now();
                if (now - global.deviceAccessLog.lastReset > 3600000) {
                    global.deviceAccessLog.data.clear();
                    global.deviceAccessLog.lastReset = now;
                }

                const lastSeen = global.deviceAccessLog.data.get(deviceKey);
                if (!lastSeen) {
                    logger.info(
                        `[Device] Display access: ${ip} (${userAgent.substring(0, 50)}) - ${req.url}`,
                        {
                            ip,
                            userAgent: userAgent.substring(0, 100),
                            deviceKey: deviceKey.substring(0, 50),
                            bypass: false,
                            url: req.url,
                            timestamp: new Date().toISOString(),
                        }
                    );
                    global.deviceAccessLog.data.set(deviceKey, now);
                }
            }

            const filePath = path.join(publicDir, 'index.html');
            fs.readFile(filePath, 'utf8', (err, contents) => {
                if (err) return next(err);

                // Who asks for this page while the address normally shows posters, wants to stay
                const stamped = contents.replace('{{STAY}}', String(stay));

                res.setHeader('Cache-Control', 'no-cache');
                res.send(stamped);
            });
        }
    );

    router.get(DISPLAY_WITH_SLASH, withoutSlash);

    /**
     * @swagger
     * /cinema:
     *   get:
     *     summary: Cinema display page
     *     description: Serves cinema mode HTML with asset versioning
     *     tags: ['Frontend']
     *     responses:
     *       200:
     *         description: Cinema display HTML
     */
    router.get(['/cinema', '/cinema.html'], finishFirst, (req, res, next) => {
        const filePath = path.join(publicDir, 'cinema.html');
        fs.readFile(filePath, 'utf8', (err, contents) => {
            if (err) return next(err);

            const versions = getAssetVersions(path.dirname(publicDir));
            const stamped = stampFiles(contents, versions)
                .replace(
                    /style\.css\?v=[^"&\s]+/g,
                    `style.css?v=${versions['style.css'] || ASSET_VERSION}`
                )
                .replace(
                    /script\.js\?v=[^"&\s]+/g,
                    `script.js?v=${versions['script.js'] || ASSET_VERSION}`
                )
                .replace(
                    /device-mgmt\.js\?v=[^"&\s]+/g,
                    `device-mgmt.js?v=${versions['device-mgmt.js'] || ASSET_VERSION}`
                )
                .replace(
                    /lazy-loading\.js\?v=[^"&\s]+/g,
                    `lazy-loading.js?v=${versions['lazy-loading.js'] || ASSET_VERSION}`
                )
                .replace(
                    /\/client-logger\.js(\?v=[^"'\s>]+)?/g,
                    `/client-logger.js?v=${versions['client-logger.js'] || ASSET_VERSION}`
                )
                .replace(
                    /\/manifest\.json(\?v=[^"'\s>]+)?/g,
                    `/manifest.json?v=${versions['manifest.json'] || ASSET_VERSION}`
                )
                .replace(
                    /\/sw\.js(\?v=[^"'\s>]+)?/g,
                    `/sw.js?v=${versions['sw.js'] || ASSET_VERSION}`
                )
                .replace(
                    /cinema-display\.css\?v=\{\{ASSET_VERSION\}\}/g,
                    `cinema-display.css?v=${versions['cinema/cinema-display.css'] || ASSET_VERSION}`
                )
                .replace(
                    /cinema-display\.js\?v=\{\{ASSET_VERSION\}\}/g,
                    `cinema-display.js?v=${versions['cinema/cinema-display.js'] || ASSET_VERSION}`
                )
                .replace(
                    /changes\.(css|js)\?v=\{\{ASSET_VERSION\}\}/g,
                    (_, kind) => `changes.${kind}?v=${versions[`changes.${kind}`] || ASSET_VERSION}`
                )
                .replace(/\{\{ASSET_VERSION\}\}/g, ASSET_VERSION);

            // Inject debug viewer if enabled
            const finalHtml = injectDebugViewer(stamped, getConfig ? getConfig() : null);

            res.setHeader('Cache-Control', 'no-cache');
            res.send(finalHtml);
        });
    });

    /**
     * @swagger
     * /wallart:
     *   get:
     *     summary: Wallart display page
     *     description: Serves wallart mode HTML with asset versioning
     *     tags: ['Frontend']
     *     responses:
     *       200:
     *         description: Wallart display HTML
     */
    router.get(['/wallart', '/wallart.html'], finishFirst, (req, res, next) => {
        const filePath = path.join(publicDir, 'wallart.html');
        fs.readFile(filePath, 'utf8', (err, contents) => {
            if (err) return next(err);

            const versions = getAssetVersions(path.dirname(publicDir));
            const stamped = stampFiles(contents, versions)
                .replace(
                    /style\.css\?v=[^"&\s]+/g,
                    `style.css?v=${versions['style.css'] || ASSET_VERSION}`
                )
                .replace(
                    /\/wallart\/wallart\.css(\?v=[^"'\s>]+)?/g,
                    `/wallart/wallart.css?v=${versions['wallart/wallart.css'] || ASSET_VERSION}`
                )
                .replace(
                    /\/wallart\/wallart-display\.js(\?v=[^"'\s>]+)?/g,
                    `/wallart/wallart-display.js?v=${versions['wallart/wallart-display.js'] || ASSET_VERSION}`
                )
                .replace(
                    /\/wallart\/wall-shows\.js(\?v=[^"'\s>]+)?/g,
                    `/wallart/wall-shows.js?v=${versions['wallart/wall-shows.js'] || ASSET_VERSION}`
                )
                .replace(
                    /\/wallart\/colour-shows\.js(\?v=[^"'\s>]+)?/g,
                    `/wallart/colour-shows.js?v=${versions['wallart/colour-shows.js'] || ASSET_VERSION}`
                )
                .replace(
                    /\/wallart\/poster-change\.js(\?v=[^"'\s>]+)?/g,
                    `/wallart/poster-change.js?v=${versions['wallart/poster-change.js'] || ASSET_VERSION}`
                )
                .replace(
                    /\/pictures\.js(\?v=[^"'\s>]+)?/g,
                    `/pictures.js?v=${versions['pictures.js'] || ASSET_VERSION}`
                )
                .replace(
                    /\/wallart\/cards\.js(\?v=[^"'\s>]+)?/g,
                    `/wallart/cards.js?v=${versions['wallart/cards.js'] || ASSET_VERSION}`
                )
                .replace(
                    /\/wallart\/artist-cards\.js(\?v=[^"'\s>]+)?/g,
                    `/wallart/artist-cards.js?v=${versions['wallart/artist-cards.js'] || ASSET_VERSION}`
                )
                .replace(
                    /\/wallart\/film-cards\.js(\?v=[^"'\s>]+)?/g,
                    `/wallart/film-cards.js?v=${versions['wallart/film-cards.js'] || ASSET_VERSION}`
                )
                .replace(
                    /changes\.(css|js)\?v=\{\{ASSET_VERSION\}\}/g,
                    (_, kind) => `changes.${kind}?v=${versions[`changes.${kind}`] || ASSET_VERSION}`
                )
                .replace(
                    /\/wallart\/surface\.js(\?v=[^"'\s>]+)?/g,
                    `/wallart/surface.js?v=${versions['wallart/surface.js'] || ASSET_VERSION}`
                )
                .replace(
                    /\/wallart\/designs\.js(\?v=[^"'\s>]+)?/g,
                    `/wallart/designs.js?v=${versions['wallart/designs.js'] || ASSET_VERSION}`
                )
                .replace(
                    /\/wallart\/designs\.css(\?v=[^"'\s>]+)?/g,
                    `/wallart/designs.css?v=${versions['wallart/designs.css'] || ASSET_VERSION}`
                )
                .replace(
                    /\/wallart\/parallax-scrolling\.js(\?v=[^"'\s>]+)?/g,
                    `/wallart/parallax-scrolling.js?v=${versions['wallart/parallax-scrolling.js'] || ASSET_VERSION}`
                )
                .replace(
                    /\/core\.js(\?v=[^"'\s>]+)?/g,
                    `/core.js?v=${versions['core.js'] || ASSET_VERSION}`
                )
                .replace(
                    /device-mgmt\.js\?v=[^"&\s]+/g,
                    `device-mgmt.js?v=${versions['device-mgmt.js'] || ASSET_VERSION}`
                )
                .replace(
                    /lazy-loading\.js\?v=[^"&\s]+/g,
                    `lazy-loading.js?v=${versions['lazy-loading.js'] || ASSET_VERSION}`
                )
                .replace(
                    /\/client-logger\.js(\?v=[^"'\s>]+)?/g,
                    `/client-logger.js?v=${versions['client-logger.js'] || ASSET_VERSION}`
                )
                .replace(
                    /\/manifest\.json(\?v=[^"'\s>]+)?/g,
                    `/manifest.json?v=${versions['manifest.json'] || ASSET_VERSION}`
                )
                .replace(
                    /\/sw\.js(\?v=[^"'\s>]+)?/g,
                    `/sw.js?v=${versions['sw.js'] || ASSET_VERSION}`
                )
                .replace(/\{\{ASSET_VERSION\}\}/g, ASSET_VERSION);

            // Inject debug viewer if enabled
            const finalHtml = injectDebugViewer(stamped, getConfig ? getConfig() : null);

            res.setHeader('Cache-Control', 'no-cache');
            res.send(finalHtml);
        });
    });

    /**
     * @swagger
     * /screensaver:
     *   get:
     *     summary: Screensaver display page
     *     description: Serves screensaver mode HTML with asset versioning
     *     tags: ['Frontend']
     *     responses:
     *       200:
     *         description: Screensaver display HTML
     */
    router.get(['/screensaver', '/screensaver.html'], finishFirst, (req, res, next) => {
        const filePath = path.join(publicDir, 'screensaver.html');
        fs.readFile(filePath, 'utf8', (err, contents) => {
            if (err) return next(err);

            const versions = getAssetVersions(path.dirname(publicDir));
            const stamped = stampFiles(contents, versions)
                .replace(
                    /screensaver\.css\?v=[^"&\s]+/g,
                    `screensaver.css?v=${versions['screensaver/screensaver.css'] || ASSET_VERSION}`
                )
                .replace(
                    /screensaver\.js\?v=[^"&\s]+/g,
                    `screensaver.js?v=${versions['screensaver/screensaver.js'] || ASSET_VERSION}`
                )
                .replace(
                    /device-mgmt\.js\?v=[^"&\s]+/g,
                    `device-mgmt.js?v=${versions['device-mgmt.js'] || ASSET_VERSION}`
                )
                .replace(
                    /lazy-loading\.js\?v=[^"&\s]+/g,
                    `lazy-loading.js?v=${versions['lazy-loading.js'] || ASSET_VERSION}`
                )
                .replace(
                    /\/client-logger\.js(\?v=[^"'\s>]+)?/g,
                    `/client-logger.js?v=${versions['client-logger.js'] || ASSET_VERSION}`
                )
                .replace(
                    /\/manifest\.json(\?v=[^"'\s>]+)?/g,
                    `/manifest.json?v=${versions['manifest.json'] || ASSET_VERSION}`
                )
                .replace(
                    /\/sw\.js(\?v=[^"'\s>]+)?/g,
                    `/sw.js?v=${versions['sw.js'] || ASSET_VERSION}`
                )
                .replace(/\{\{ASSET_VERSION\}\}/g, ASSET_VERSION);

            // Inject debug viewer if enabled
            const finalHtml = injectDebugViewer(stamped, getConfig ? getConfig() : null);

            res.setHeader('Cache-Control', 'no-cache');
            res.send(finalHtml);
        });
    });

    return router;
};
