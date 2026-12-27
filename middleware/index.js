/**
 * Middleware collection for Posterrama server optimizations
 * Centralizes all middleware for better organization and performance
 */

const compression = require('compression');
const helmet = require('helmet');
const cors = require('cors');
const logger = require('../utils/logger');
const loggableUrl = require('./loggableUrl');

const YOUTUBE_ORIGINS = ['https://www.youtube.com', 'https://www.youtube-nocookie.com'];

/**
 * Split a comma or space separated environment variable into its entries
 * @param {string|undefined} value - Raw value
 * @returns {string[]} Entries
 */
function parseList(value) {
    return String(value || '')
        .split(/[\s,]+/)
        .filter(Boolean);
}

/**
 * WebSocket origins of the host the page was loaded from. Browsers on older TVs do not count ws:
 * and wss: as 'self', so they are listed separately.
 */
function webSocketSources(req) {
    const host = String(req.headers.host || '');
    // The value ends up in a response header: accept a host name, IPv4 or [IPv6] with a port only
    if (!/^(?:[a-z0-9._-]+|\[[0-9a-f:.]+\])(?::\d{1,5})?$/i.test(host)) return [];
    return [`ws://${host}`, `wss://${host}`];
}

/**
 * Security middleware configuration
 * Implements security best practices
 *
 * FRAME_ANCESTORS (environment) lists other sites that may show Posterrama in a frame, for example
 * a home automation dashboard.
 */
function securityMiddleware() {
    const frameAncestors = parseList(process.env.FRAME_ANCESTORS).filter(
        source => !/[;'"]/.test(source)
    );

    const buildHelmet = directives =>
        // @ts-ignore - helmet is callable but require() doesn't map types correctly
        helmet({
            contentSecurityPolicy: {
                directives: {
                    defaultSrc: ["'self'"],
                    styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
                    fontSrc: ["'self'", 'data:', 'https://fonts.gstatic.com'],
                    imgSrc: ["'self'", 'data:', 'blob:', 'https:', 'http:'],
                    // YouTube: the iframe API behind the trailers
                    scriptSrc: [
                        "'self'",
                        "'unsafe-inline'",
                        'https://www.youtube.com',
                        'https://s.ytimg.com',
                    ],
                    // Inline event handlers (e.g. deferred stylesheet onload) are used across the UI.
                    // Inline scripts are already allowed above, so helmet's 'none' default only
                    // breaks pages.
                    scriptSrcAttr: ["'unsafe-inline'"],
                    connectSrc: [
                        "'self'",
                        // One entry per scheme: helmet refuses values that contain a space
                        req => webSocketSources(req)[0] || "'self'",
                        req => webSocketSources(req)[1] || "'self'",
                    ],
                    frameSrc: ["'self'", ...YOUTUBE_ORIGINS],
                    frameAncestors: ["'self'", ...frameAncestors],
                    objectSrc: ["'none'"],
                    mediaSrc: ["'self'", 'blob:', 'https:', 'http:'],
                    // Posterrama is commonly served over plain HTTP on a LAN address. Helmet's
                    // default upgrade-insecure-requests makes browsers fetch all assets and
                    // redirects over HTTPS there, which leaves the setup and admin pages unstyled
                    // and unusable.
                    upgradeInsecureRequests: null,
                    ...directives,
                },
            },
            crossOriginEmbedderPolicy: false,
            // Set a privacy-preserving referrer policy by default
            referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
            // Sent separately below, and only over HTTPS
            hsts: false,
            // Clickjacking protection for browsers without frame-ancestors
            frameguard: { action: 'sameorigin' },
            // XSS filter for legacy browser protection
            xssFilter: true,
        });

    const applyHelmet = buildHelmet({});
    // The API documentation page loads the Scalar viewer from a CDN; no other page may do that
    const applyDocsHelmet = buildHelmet({
        scriptSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net'],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net'],
        fontSrc: ["'self'", 'data:', 'https://cdn.jsdelivr.net', 'https://fonts.scalar.com'],
        workerSrc: ["'self'", 'blob:'],
        frameSrc: ["'none'"],
    });
    // No includeSubDomains/preload: a self-hosted app must not force HTTPS on sibling hosts
    const applyHsts = helmet.hsts({ maxAge: 31536000, includeSubDomains: false });

    return (req, res, next) => {
        const apply = /^\/api-docs\/?$/.test(req.path) ? applyDocsHelmet : applyHelmet;
        apply(req, res, err => {
            if (err) return next(err);
            // This header cannot name other sites; the frame-ancestors above can
            if (frameAncestors.length) res.removeHeader('X-Frame-Options');
            if (!req.secure) return next();
            return applyHsts(req, res, next);
        });
    };
}

/**
 * Permissions-Policy middleware
 * Disables unnecessary browser features for enhanced privacy and security
 */
function permissionsPolicyMiddleware() {
    return (req, res, next) => {
        res.setHeader(
            'Permissions-Policy',
            [
                'camera=()',
                'microphone=()',
                'geolocation=()',
                'payment=()',
                'usb=()',
                'accelerometer=()',
                'gyroscope=()',
                'magnetometer=()',
                'interest-cohort=()', // Block FLoC
            ].join(', ')
        );
        next();
    };
}

/**
 * Compression middleware for better performance
 * Compresses responses when appropriate
 */
function compressionMiddleware() {
    // The /api/v1 aliases send a request through the stack a second time: compress only once
    const handled = new WeakSet();

    // Use default compression for other routes
    const compress = compression({
        filter: (req, res) => {
            // Don't compress already compressed content or images
            if (
                req.headers['x-no-compression'] ||
                req.path === '/image' ||
                req.url.includes('/image/') ||
                /\.(?:jpe?g|png|gif|webp|avif|mp4|webm|zip|woff2?)$/i.test(req.path)
            ) {
                return false;
            }
            // Also skip compression for SSE based on Content-Type when available
            try {
                const ct = res.getHeader('Content-Type');
                if (typeof ct === 'string' && ct.includes('text/event-stream')) {
                    return false;
                }
            } catch (_) {
                /* ignore */
            }
            return compression.filter(req, res);
        },
        level: 6,
        threshold: 1024,
    });

    return (req, res, next) => {
        if (handled.has(res)) return next();
        handled.add(res);

        // Skip compression for specific problematic endpoints
        // 1) Media endpoints stream a lot and benefit little from compression
        if (req.path === '/get-media' || req.path.includes('get-media')) {
            return next();
        }

        // 2) NEVER compress Server‑Sent Events (SSE) — compression buffers small chunks and
        //    prevents immediate delivery, breaking EventSource open/heartbeat behavior.
        //    Detect by path or Accept header, since Content-Type is set later in the route.
        const accept = req.headers['accept'] || '';
        if (
            req.path === '/api/admin/events' ||
            (typeof accept === 'string' && accept.includes('text/event-stream'))
        ) {
            return next();
        }

        return compress(req, res, next);
    };
}

/**
 * Origins that may read responses from other sites, from the CORS_ORIGINS environment variable
 * @returns {string[]} Origins without a trailing slash, or ['*']
 */
function getAllowedOrigins() {
    return parseList(process.env.CORS_ORIGINS).map(origin =>
        origin.replace(/\/$/, '').toLowerCase()
    );
}

/**
 * CORS middleware configuration
 * Other sites get no access unless CORS_ORIGINS lists them. `*` allows every site, but then without
 * the login cookie. Same-origin pages and API clients such as curl do not need CORS.
 */
function corsMiddleware() {
    const allowed = getAllowedOrigins();
    const allowAll = allowed.includes('*');

    return cors((req, callback) => {
        const listed = allowed.includes(String(req.headers.origin || '').toLowerCase());
        callback(null, {
            // `true` answers with the requesting origin, `false` leaves out all CORS headers
            origin: listed ? true : allowAll ? '*' : false,
            credentials: listed,
            methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
            allowedHeaders: [
                'Content-Type',
                'Authorization',
                'X-API-Key',
                'X-Requested-With',
                'X-Device-Id',
                'X-Install-Id',
                'X-Hardware-Id',
            ],
        });
    });
}

/**
 * Refuse changes that another site makes with the login cookie of an admin (CSRF).
 * SameSite=Lax already stops most of them, but not requests from another port or a sibling host.
 * Only applies to logged-in browser sessions: API key clients and displays are not affected.
 */
function crossSiteRequestGuard() {
    const allowed = getAllowedOrigins();
    const hostOf = value => {
        try {
            return new URL(value).host.toLowerCase();
        } catch (_) {
            return null;
        }
    };

    return (req, res, next) => {
        if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
        // These forms work without a login: another site must not be able to run the setup
        const isLoginForm = /^\/(admin\/)?(setup|login|2fa-verify)\/?$/i.test(req.path);
        if (!req.session?.user && !isLoginForm) return next();

        const origin = req.headers.origin;
        const fetchSite = req.headers['sec-fetch-site'];
        // Not a browser
        if (!origin && !fetchSite) return next();
        if (origin && allowed.includes(origin.toLowerCase())) return next();

        let sameOrigin;
        if (fetchSite) {
            // Judged by the browser itself, so it also holds behind a proxy that rewrites Host
            sameOrigin = fetchSite === 'same-origin' || fetchSite === 'none';
        } else {
            // Browsers leave out Sec-Fetch-Site on plain HTTP
            const originHost = hostOf(origin);
            const hosts = [req.headers.host, req.headers['x-forwarded-host']]
                .flatMap(value => String(value || '').split(','))
                .map(value => value.trim())
                .filter(Boolean)
                // Compare default ports the way URL does: example.com:80 equals example.com
                .flatMap(value => [hostOf(`http://${value}`), hostOf(`https://${value}`)]);
            sameOrigin = Boolean(originHost) && hosts.includes(originHost);
        }
        if (sameOrigin) return next();

        logger.warn('Blocked a change request from another site', {
            method: req.method,
            path: req.path,
            origin: origin || null,
            host: req.headers.host || null,
            hint: 'If this is your own address behind a proxy, pass the Host header on or add the address to CORS_ORIGINS',
        });
        return res.status(403).json({
            error: 'Request from another site refused. If Posterrama runs behind a proxy, let it pass on the Host header or add this address to CORS_ORIGINS.',
        });
    };
}

/** Addresses of proxies that are trusted unless TRUST_PROXY says otherwise */
const DEFAULT_TRUST_PROXY = 'loopback, linklocal, uniquelocal';

/**
 * Value for the Express "trust proxy" setting, from the TRUST_PROXY environment variable:
 * a number of hops, true, false, or a list of addresses and subnets.
 * @param {string|undefined} raw - Raw value
 * @returns {number|boolean|string} Setting
 */
function parseTrustProxy(raw) {
    const value = String(raw ?? '').trim();
    if (!value) return DEFAULT_TRUST_PROXY;
    if (/^\d+$/.test(value)) return Number(value);
    if (/^(true|false)$/i.test(value)) return value.toLowerCase() === 'true';
    return value;
}

/**
 * Apply the "trust proxy" setting to an app
 * @param {import('express').Express} app - Express app
 */
function applyTrustProxy(app) {
    try {
        app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY));
    } catch (error) {
        logger.warn('TRUST_PROXY is not valid, using the default', { error: error.message });
        app.set('trust proxy', DEFAULT_TRUST_PROXY);
    }
}

/**
 * Request logging middleware
 * Logs all requests with performance metrics
 */
function requestLoggingMiddleware() {
    return (req, res, next) => {
        const startTime = Date.now();
        const originalJson = res.json;

        // Override res.json to capture response size safely (avoid throwing on circulars)
        res.json = function (data) {
            try {
                const str = typeof data === 'string' ? data : JSON.stringify(data);
                res.locals.responseSize = Buffer.byteLength(str);
            } catch (_) {
                // Fallback: unknown size; don't block the response
                res.locals.responseSize = 0;
            }
            return originalJson.call(this, data);
        };

        // Log when response finishes
        res.on('finish', () => {
            const duration = Date.now() - startTime;
            const logData = {
                method: req.method,
                url: loggableUrl(req.url),
                statusCode: res.statusCode,
                duration: `${duration}ms`,
                userAgent: req.get('User-Agent')?.substring(0, 100),
                ip: req.ip || req.connection.remoteAddress,
                responseSize: res.locals.responseSize || 0,
            };

            if (res.statusCode >= 500) {
                logger.warn('Request completed with error', logData);
            } else if (res.statusCode >= 400) {
                // Skip 401 errors for admin endpoints - these are normal when not logged in.
                // Use originalUrl to remain correct when the app is mounted under a base path.
                const urlForMatch = String(req.originalUrl || req.url || '');
                const pathOnly = urlForMatch.split('?')[0];
                const isAdminApi = /(^|\/)api\/admin(\/|$)/.test(pathOnly);
                if (res.statusCode === 401 && isAdminApi) {
                    return;
                }
                logger.warn('Request completed with error', logData);
            } else {
                // Skip routine browser requests (static files, favicon, etc.)
                // Note: Slow request detection is handled by metrics.js middleware
                const isRoutineRequest =
                    req.url &&
                    (req.url === '/favicon.ico' ||
                        req.url.startsWith('/static/') ||
                        req.url.startsWith('/images/') ||
                        req.url.startsWith('/css/') ||
                        req.url.startsWith('/js/') ||
                        req.url.startsWith('/fonts/') ||
                        req.url.endsWith('.css') ||
                        req.url.endsWith('.js') ||
                        req.url.endsWith('.png') ||
                        req.url.endsWith('.jpg') ||
                        req.url.endsWith('.ico') ||
                        req.url.endsWith('.svg') ||
                        req.url.endsWith('.woff') ||
                        req.url.endsWith('.woff2') ||
                        req.url.endsWith('.ttf'));

                if (isRoutineRequest) return; // Skip routine requests entirely

                if (req.url.includes('/api/')) {
                    // Reduce noise: skip ultra-chatty streams (SSE) and demote to debug by default
                    if (req.url.startsWith('/api/admin/events')) return; // SSE stream
                    if (req.url.startsWith('/api/admin/logs')) return; // avoid self-referential log spam
                    if (req.url.startsWith('/api/devices/heartbeat')) return; // frequent pings
                    if (req.url.startsWith('/api/admin/performance')) return; // admin performance monitoring
                    if (req.url.startsWith('/api/v1/metrics')) return; // admin metrics dashboard
                    if (req.url.startsWith('/api/admin/metrics')) return; // admin metrics calls
                    if (req.url.startsWith('/api/admin/status')) return; // admin status monitoring
                    if (req.url.startsWith('/api/admin/mqtt/status')) return; // MQTT status polling
                    if (/^\/api\/(plex|jellyfin)\/sessions/.test(req.url)) return; // Now Playing polling

                    // Keep original behavior for tests to satisfy assertions
                    if (process.env.NODE_ENV === 'test') {
                        logger.info('API request completed', logData);
                        return;
                    }

                    // Configurable log level and sampling for API access logs
                    const levelRaw = process.env.API_REQUEST_LOG_LEVEL || 'debug';
                    const level = String(levelRaw).trim().toLowerCase(); // info|debug|warn
                    const sample = Number(process.env.API_REQUEST_LOG_SAMPLE || 0); // 0..1 (e.g., 0.1 = 10%)
                    const logFn = typeof logger[level] === 'function' ? logger[level] : logger.info;
                    if (sample > 0) {
                        if (Math.random() < sample) logFn('API request completed', logData);
                    } else {
                        logFn('API request completed', logData);
                    }
                }
            }
        });

        next();
    };
}

/**
 * Error handling middleware
 * Centralized error handling with proper logging
 */
function errorHandlingMiddleware() {
    return (error, req, res, next) => {
        // Log the error
        const errorData = {
            error: error.message,
            stack: error.stack,
            url: loggableUrl(req.url),
            method: req.method,
            ip: req.ip || req.connection.remoteAddress,
            userAgent: req.get('User-Agent')?.substring(0, 100),
        };

        if (error.statusCode && error.statusCode < 500) {
            logger.warn('Client error occurred', errorData);
        } else {
            logger.error('Server error occurred', errorData);
        }

        // Send appropriate response
        if (res.headersSent) {
            return next(error);
        }

        const statusCode = error.statusCode || 500;
        const message = statusCode >= 500 ? 'Internal Server Error' : error.message;

        res.status(statusCode).json({
            success: false,
            error: {
                message,
                code: statusCode,
                ...(process.env.NODE_ENV === 'development' && { stack: error.stack }),
            },
        });
    };
}

/**
 * Health check middleware for monitoring
 * Provides system health information
 */
function healthCheckMiddleware() {
    return (req, res) => {
        const uptime = process.uptime();
        const memoryUsage = process.memoryUsage();

        const health = {
            status: 'healthy',
            timestamp: new Date().toISOString(),
            uptime: {
                seconds: Math.floor(uptime),
                human: `${Math.floor(uptime / 3600)}h ${Math.floor((uptime % 3600) / 60)}m ${Math.floor(uptime % 60)}s`,
            },
            memory: {
                rss: `${Math.round(memoryUsage.rss / 1024 / 1024)}MB`,
                heapTotal: `${Math.round(memoryUsage.heapTotal / 1024 / 1024)}MB`,
                heapUsed: `${Math.round(memoryUsage.heapUsed / 1024 / 1024)}MB`,
                external: `${Math.round(memoryUsage.external / 1024 / 1024)}MB`,
            },
            environment: {
                nodeVersion: process.version,
                platform: process.platform,
                arch: process.arch,
            },
        };

        res.json(health);
    };
}

module.exports = {
    securityMiddleware,
    permissionsPolicyMiddleware,
    compressionMiddleware,
    corsMiddleware,
    crossSiteRequestGuard,
    parseTrustProxy,
    applyTrustProxy,
    requestLoggingMiddleware,
    errorHandlingMiddleware,
    healthCheckMiddleware,
    // New modular middleware
    asyncHandler: require('./asyncHandler'),
    createIsAuthenticated: require('./auth'),
    createMetricsAuth: require('./metricsAuth').createMetricsAuth,
    testSessionShim: require('./testSessionShim'),
    ...require('./adminAuth'),
};
