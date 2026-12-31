/**
 * The public page: a second server on its own port, that shows the displays without the admin.
 * It asks the main server for the few addresses that it passes on.
 */

const express = require('express');
const fetch = require('node-fetch');
const path = require('path');
const { pipeline } = require('stream');
const logger = require('../utils/logger');
const { mainAppAddress } = require('./site-proxy-path');
const {
    applyTrustProxy,
    compressionMiddleware,
    permissionsPolicyMiddleware,
    securityMiddleware,
} = require('../middleware');
const {
    DISPLAY_WITH_SLASH,
    freshAdminFiles,
    publicFiles,
    withoutSlash,
} = require('../middleware/static-files');
const { createRateLimiter } = require('../middleware/rateLimiter');

/**
 * Starts the public page, when the settings ask for it
 * @param {Object} options
 * @param {Object} options.config - Config instance
 * @param {number|string} options.port - Port of the main server
 * @param {string} options.publicDir - Folder with the pages
 * @param {boolean} options.isDebug - Debug mode
 * @param {import('http').Server[]} options.runningServers - Gets the started server, to stop it later
 */
function startSiteServer({ config, port, publicDir, isDebug, runningServers }) {
    // --- Conditional Site Server ---
    // This server runs on a separate port and is controlled by config.json.
    // It's intended for public viewing without exposing the main application's admin panel.
    if (config.siteServer && config.siteServer.enabled) {
        logger.info(
            `[Site Server] Initializing site server on port ${config.siteServer.port || 4001}...`
        );
        const siteApp = express();
        applyTrustProxy(siteApp);
        siteApp.use(compressionMiddleware());
        siteApp.use(securityMiddleware());
        siteApp.use(permissionsPolicyMiddleware());
        const sitePort = config.siteServer.port || 4001;
        const mainAppUrl = `http://localhost:${port}`; // 'port' is the main app's port

        // Site server may proxy a small set of API requests (including POST for admin preview).
        // We parse JSON bodies so we can forward them to the main app.
        // Keep the limit modest; this is only used for settings/preview payloads.
        siteApp.use(express.json({ limit: '1mb' }));

        // A simple proxy for API requests to the main application.
        // This ensures that the public site can fetch data without exposing admin endpoints.
        const proxyApiRequest = async (req, res) => {
            const targetUrl = mainAppAddress(req.originalUrl, mainAppUrl);
            if (!targetUrl) return res.status(400).json({ error: 'Invalid path' });
            // A visitor who leaves early: stop asking the main server, or the connection and the file
            // it sends stay open
            const visitorLeft = new AbortController();
            res.on('close', () => {
                if (!res.writableFinished) visitorLeft.abort();
            });
            try {
                if (isDebug)
                    logger.debug(`[Site Server Proxy] Forwarding request to: ${targetUrl}`);

                // Forward method, headers (including cookies/auth), and body when present.
                // This is required for authenticated admin preview endpoints.
                const method = (req.method || 'GET').toUpperCase();
                const headers = { ...(req.headers || {}) };
                // Ensure Host header matches target; let fetch set it.
                delete headers.host;
                // The main app trusts this server, so pass on who the visitor really is instead of
                // what the visitor claims to be
                headers['x-forwarded-for'] = req.ip || req.socket.remoteAddress || '';
                headers['x-forwarded-proto'] = req.protocol;
                headers['x-forwarded-host'] = req.get('host') || '';
                // Content-Length may not match after body re-serialization.
                delete headers['content-length'];

                let body;
                if (!['GET', 'HEAD'].includes(method)) {
                    // Only support JSON payloads for proxy POST/PUT/PATCH.
                    // For other body types, fall back to an empty body.
                    const ct = String(headers['content-type'] || '').toLowerCase();
                    if (ct.includes('application/json')) {
                        body = JSON.stringify(req.body || {});
                    }
                }

                const response = await fetch(targetUrl, {
                    method,
                    headers,
                    body,
                    signal: /** @type {any} */ (visitorLeft.signal),
                });

                // Intercept /get-config to add flags for the promo site.
                // Force screensaver mode + promo box for the public site (port 4001)
                if (req.originalUrl.startsWith('/get-config') && response.ok) {
                    if (isDebug)
                        logger.info(`[Site Server Proxy] Modifying response for /get-config`);
                    const originalConfig = await response.json();
                    const modifiedConfig = {
                        ...originalConfig,
                        isPublicSite: true,
                        // Preserve ALL original settings for promo site consistency
                        showPoster: originalConfig.showPoster,
                        showMetadata: originalConfig.showMetadata,
                        showClearLogo: originalConfig.showClearLogo,
                        showRottenTomatoes: originalConfig.showRottenTomatoes,
                        clockWidget: originalConfig.clockWidget,
                        clockTimezone: originalConfig.clockTimezone,
                        clockFormat: originalConfig.clockFormat,
                        uiScaling: originalConfig.uiScaling,
                        transitionEffect: originalConfig.transitionEffect,
                        effectPauseTime: originalConfig.effectPauseTime,
                        autoTransition: true,
                        // Promo site forces faster transitions for demo
                        transitionIntervalSeconds: Math.max(
                            8,
                            originalConfig.transitionIntervalSeconds || 15
                        ),
                        // Force promo box to be visible
                        promoBoxEnabled: true,
                        // The times are for the screens at home, not for visitors
                        displaySchedule: { enabled: false },
                        // Preserve original mode settings - promo box shows on top
                        wallartMode: originalConfig.wallartMode,
                        // Preserve original cinema mode setting
                        cinemaMode: originalConfig.cinemaMode,
                    };
                    // Send modified JSON - remove Content-Encoding header since we're sending uncompressed JSON
                    res.removeHeader('Content-Encoding');
                    return res.json(modifiedConfig);
                }

                // Forward the status code from the main app
                res.status(response.status);

                // Forward all headers from the main app's response, except compression headers
                // (fetch API already decompresses, so we'd send uncompressed data with wrong headers)
                // and the content policy, which names the address of the main app
                const skippedHeaders = new Set([
                    'content-encoding',
                    'transfer-encoding',
                    'content-security-policy',
                ]);
                if (response.headers.get('content-encoding')) skippedHeaders.add('content-length');
                response.headers.forEach((value, name) => {
                    if (!skippedHeaders.has(name.toLowerCase())) res.setHeader(name, value);
                });

                // Pipe the response body (already decompressed by fetch)
                pipeline(response.body, res, () => {});
            } catch (error) {
                if (visitorLeft.signal.aborted) return;
                logger.error(
                    `[Site Server Proxy] Error forwarding request to ${targetUrl}:`,
                    error
                );
                res.status(502).json({
                    error: 'Bad Gateway',
                    message: 'The site server could not connect to the main application.',
                });
            }
        };

        // Define the public API routes that need to be proxied
        siteApp.get('/get-config', proxyApiRequest);
        siteApp.get('/get-media', proxyApiRequest);
        siteApp.get('/get-music-artists', proxyApiRequest);
        siteApp.get('/get-media-by-key/:key', proxyApiRequest);
        siteApp.get('/image', proxyApiRequest);
        siteApp.get('/local-posterpack', proxyApiRequest);
        siteApp.get('/local-folderpack', proxyApiRequest);
        siteApp.get('/local-media/*', proxyApiRequest);
        siteApp.get('/trailer', proxyApiRequest);
        siteApp.get('/api/qr', proxyApiRequest);
        siteApp.get('/own-posters/:name', proxyApiRequest);

        // Compatibility endpoint (always public/)
        siteApp.get('/api/frontend/static-dir', proxyApiRequest);

        // Admin preview endpoint (authenticated): required for live preview of UNSAVED settings.
        // This is not exposed without valid session/token.
        siteApp.post('/api/admin/media/preview', proxyApiRequest);

        // Admin MQTT endpoints (authenticated): allow admin UI actions when served via site server.
        siteApp.get('/api/admin/mqtt/status', proxyApiRequest);
        siteApp.post('/api/admin/mqtt/test-connection', proxyApiRequest);
        siteApp.post('/api/admin/mqtt/reconnect', proxyApiRequest);
        siteApp.post('/api/admin/mqtt/republish', proxyApiRequest);

        // Proxy mode pages (cinema, wallart, screensaver) to main app for asset stamping
        siteApp.get(DISPLAY_WITH_SLASH, withoutSlash);
        siteApp.get(['/cinema', '/cinema.html'], proxyApiRequest);
        siteApp.get(['/wallart', '/wallart.html'], proxyApiRequest);
        siteApp.get(['/screensaver', '/screensaver.html'], proxyApiRequest);

        // A catch-all route to serve the index.html with promo box enabled for the public site.
        // This shows the marketing/promo content instead of the app interface.
        // IMPORTANT: This must come BEFORE express.static to override index.html
        /**
         * @swagger
         * /[site]:
         *   get:
         *     summary: Site server homepage
         *     description: Serves the promotional homepage for the public-facing site server
         *     tags: ['Site Server']
         *     responses:
         *       200:
         *         description: Promotional homepage HTML
         *         content:
         *           text/html:
         *             schema:
         *               type: string
         */
        // Counted apart from the main server. Generous, as a whole house or office shares one address
        const pageLimiter = createRateLimiter(
            60 * 1000,
            600,
            'Too many requests from this IP, please try again later.'
        );
        siteApp.get('/', pageLimiter, (req, res) => {
            // Serve index.html which will redirect to the appropriate mode
            // The config intercept adds promoBoxEnabled:true, and mode pages load the overlay
            res.sendFile(path.join(publicDir, 'index.html'));
        });

        // The admin and its login cannot work here, as their addresses are not passed on
        siteApp.get(/^\/(admin|login|setup|2fa-verify)\.html$|^\/admin-ui(\/|$)/i, (req, res) => {
            res.redirect(302, '/');
        });

        // Disable caching for admin files on site server too
        siteApp.use(freshAdminFiles());

        // Serve static files (CSS, JS, etc.) - use built version in production
        siteApp.use(publicFiles(publicDir));

        // Fallback for unmatched routes - redirect to root
        /**
         * @swagger
         * /[site]/*:
         *   get:
         *     summary: Site server fallback route
         *     description: Redirects unmatched paths to homepage
         *     tags: ['Site Server']
         *     responses:
         *       302:
         *         description: Redirect to homepage
         */
        siteApp.get('*', (req, res) => {
            res.redirect(302, '/');
        });

        // Start the optional public site server, but don't let failures crash the main app
        let siteServerInstance;
        try {
            siteServerInstance = siteApp.listen(sitePort, () => {
                logger.info(
                    `[Site Server] Public site server is running on http://localhost:${sitePort}`
                );
            });
            // Also handle async errors emitted by the server after listen
            runningServers.push(siteServerInstance);
            siteServerInstance.on('error', err => {
                // @ts-ignore - Error.code is a custom property
                if (err && err.code === 'EADDRINUSE') {
                    logger.error(
                        `Public site server failed to bind to port ${sitePort} (address in use). Continuing without the site server.`
                    );
                } else {
                    logger.error(`[Site Server] listen error: ${err?.message || err}`);
                }
            });
        } catch (err) {
            // Catch synchronous listen errors
            // @ts-ignore - Error.code is a custom property
            if (err && err.code === 'EADDRINUSE') {
                logger.error(
                    `Public site server failed to bind to port ${sitePort} (address in use). Continuing without the site server.`
                );
            } else {
                logger.error(`[Site Server] listen threw: ${err?.message || err}`);
            }
        }
    }
}

module.exports = { startSiteServer };
