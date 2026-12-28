/**
 * Recognises browsers and requests, and logs what went wrong or took long
 */

const crypto = require('crypto');
const logger = require('../utils/logger');

/** Seed a stable install cookie early so concurrent tabs share one installId */
function installCookie() {
    return (req, res, next) => {
        try {
            const cookies = String(req.headers['cookie'] || '');
            if (!/(^|;\s*)pr_iid=/.test(cookies)) {
                const iid = crypto.randomUUID();
                const cookieValue = `pr_iid=${encodeURIComponent(
                    iid
                )}; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax`;

                // Never overwrite existing Set-Cookie headers (e.g. express-session).
                const existing = res.getHeader('Set-Cookie');
                if (!existing) {
                    res.setHeader('Set-Cookie', cookieValue);
                } else if (Array.isArray(existing)) {
                    res.setHeader('Set-Cookie', [...existing, cookieValue]);
                } else {
                    res.setHeader('Set-Cookie', [String(existing), cookieValue]);
                }
            }
        } catch (_) {
            // ignore cookie seeding failures
        }
        next();
    };
}

/** Performance and security logging */
function requestTracking() {
    return (req, res, next) => {
        // Add request ID for tracking
        // @ts-ignore - req.id is a custom property
        req.id = crypto.randomBytes(16).toString('hex');

        // Log start of request processing
        const start = process.hrtime();
        const requestLog = {
            // @ts-ignore - req.id is a custom property
            id: req.id,
            method: req.method,
            path: req.path,
            ip: req.ip,
            userAgent: req.get('user-agent'),
        };

        // Security logging for admin endpoints - only log truly suspicious activity
        if (req.path.startsWith('/api/admin/')) {
            // @ts-ignore - req.session is provided by express-session
            const hasSessionUser = Boolean(req.session?.user);
            const authHeader = req.headers.authorization || '';
            const hasBearer = authHeader.startsWith('Bearer ');
            // Only warn for modifying requests with neither a session nor a bearer token
            // Skip test-* endpoints as frontend routinely calls these before login
            const isTestEndpoint = req.path.includes('/test-');
            if (!hasSessionUser && !hasBearer && req.method !== 'GET' && !isTestEndpoint) {
                logger.warn('Unauthorized admin API modification attempt', {
                    method: req.method,
                    path: req.path,
                    ip: req.ip,
                    userAgent: (req.get('user-agent') || '').substring(0, 100),
                });
            }
            // GET requests without auth are normal (frontend loading data before login)
            // Don't log successful authenticated requests to reduce noise
        }

        // Log request completion and performance metrics
        res.on('finish', () => {
            const [seconds, nanoseconds] = process.hrtime(start);
            const duration = seconds * 1000 + nanoseconds / 1000000;

            // Skip logging for noisy admin/monitoring endpoints (unless they error or are slow)
            const isAdminMonitoring =
                req.path &&
                (req.path.startsWith('/api/admin/performance') ||
                    req.path.startsWith('/api/v1/metrics') ||
                    req.path.startsWith('/api/admin/metrics') ||
                    req.path.startsWith('/api/admin/logs') ||
                    req.path.startsWith('/api/admin/status') ||
                    req.path === '/api/admin/events'); // SSE endpoint for admin real-time updates

            // Skip logging for routine browser requests
            const isRoutineRequest =
                req.path &&
                (req.path === '/favicon.ico' ||
                    req.path.startsWith('/static/') ||
                    req.path.startsWith('/images/') ||
                    req.path.startsWith('/css/') ||
                    req.path.startsWith('/js/') ||
                    req.path.startsWith('/fonts/') ||
                    req.path.endsWith('.css') ||
                    req.path.endsWith('.js') ||
                    req.path.endsWith('.png') ||
                    req.path.endsWith('.jpg') ||
                    req.path.endsWith('.ico') ||
                    req.path.endsWith('.svg') ||
                    req.path.endsWith('.woff') ||
                    req.path.endsWith('.woff2') ||
                    req.path.endsWith('.ttf'));

            const logLevel =
                res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'debug';

            // Expected noise: admin UI polls before/after login; 401s here are normal and can be very chatty.
            const isAdminAuthNoise =
                res.statusCode === 401 &&
                Boolean(req.path) &&
                (req.path === '/api/admin' || req.path.startsWith('/api/admin/'));

            // Only log if it's not routine/monitoring AND (has issues OR is not a GET request OR took long time)
            const shouldLog =
                !isAdminMonitoring &&
                !isRoutineRequest &&
                !isAdminAuthNoise &&
                (res.statusCode >= 400 || req.method !== 'GET' || duration > 1000);

            if (shouldLog) {
                logger[logLevel]('Request completed', {
                    ...requestLog,
                    status: res.statusCode,
                    duration: `${duration.toFixed(2)}ms`,
                    contentLength: res.get('content-length'),
                });
            }

            // Note: Slow request detection is handled by metricsMiddleware
        });

        next();
    };
}

/** General request logger for debugging */
function debugRequestLogging() {
    return (req, res, next) => {
        // Skip logging admin polling endpoints to reduce debug noise
        const isPollingEndpoint =
            req.originalUrl.startsWith('/api/admin/status') ||
            req.originalUrl.startsWith('/api/admin/performance') ||
            req.originalUrl.startsWith('/api/admin/mqtt/status') ||
            req.originalUrl.startsWith('/api/admin/logs') ||
            req.originalUrl.startsWith('/api/admin/metrics') ||
            req.originalUrl.startsWith('/api/v1/metrics') ||
            req.originalUrl.startsWith('/api/plex/sessions');

        if (!isPollingEndpoint) {
            logger.debug(`[Request Logger] Received: ${req.method} ${req.originalUrl}`);
        }
        next();
    };
}

module.exports = { installCookie, requestTracking, debugRequestLogging };
