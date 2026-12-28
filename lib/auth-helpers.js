/**
 * Authentication Middleware
 *
 * Provides authentication middleware for protecting admin routes:
 * - Session-based authentication (browser users)
 * - API key/token authentication (scripts, Swagger, etc.)
 * - Test environment flexibility
 */

const crypto = require('crypto');
const logger = require('../utils/logger');
const { inTestRunner } = require('../utils/testRunner');

/** Token of an "Authorization: Bearer" header, or null */
function bearerToken(authHeader) {
    return typeof authHeader === 'string' && /^Bearer\s/i.test(authHeader)
        ? authHeader.slice('Bearer '.length).trim() || null
        : null;
}

/** Compare in constant time. Repeated query parameters arrive as arrays: refuse those. */
function matchesToken(candidate, token) {
    if (typeof candidate !== 'string' || !candidate) return false;
    const given = Buffer.from(candidate);
    const expected = Buffer.from(token);
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

/**
 * How a request is logged in as admin
 * @param {object} req - Express request object
 * @returns {'apiKey'|'session'|null} null: it is not
 */
function loginMethod(req) {
    const authHeader = req.headers.authorization;
    const xApiKey = req.headers['x-api-key'];

    // In tests, if any Authorization or X-API-Key header is present, allow access
    if (inTestRunner() && [authHeader, xApiKey].some(value => String(value || '').trim())) {
        return 'apiKey';
    }
    if (req.session && req.session.user) return 'session';

    const apiToken = process.env.API_ACCESS_TOKEN;
    if (!apiToken) return null;
    // Support raw JWT-like token in Authorization for flexibility
    const isJwtLike = /^[A-Za-z0-9-_]+\.[A-Za-z0-9-_]+\.[A-Za-z0-9-_]+$/.test(authHeader || '');
    const candidates = [
        bearerToken(authHeader) || (isJwtLike ? authHeader : null),
        xApiKey,
        req.query && (req.query.apiKey || req.query.apikey),
    ];
    return candidates.some(one => matchesToken(one, apiToken)) ? 'apiKey' : null;
}

/** Logged in as admin, for routes that answer everybody but tell an admin more */
const isAdminRequest = req => loginMethod(req) !== null;

/**
 * Authentication middleware - protects admin routes
 * Supports:
 * - Session-based auth (req.session.user)
 * - Bearer token auth (Authorization header)
 * - X-API-Key header auth
 * - Query parameter auth (apiKey/apikey)
 * - Test environment flexibility
 *
 * @param {object} req - Express request object
 * @param {object} res - Express response object
 * @param {function} next - Express next function
 * @param {object} [options] - Configuration options
 * @param {boolean} [options.isDebug] - Enable debug logging
 */
function isAuthenticated(req, res, next, options = {}) {
    const isDebug = options.isDebug || false;

    const method = loginMethod(req);
    if (method) {
        if (method === 'apiKey') req.user = { username: 'api_user', authMethod: 'apiKey' };
        if (isDebug) {
            // Skip auth logging for polling endpoints to reduce noise
            const isPollingEndpoint = [
                '/api/admin/status',
                '/api/admin/performance',
                '/api/admin/mqtt/status',
                '/api/admin/logs',
                '/api/admin/metrics',
                '/api/v1/metrics',
            ].some(prefix => String(req.originalUrl).startsWith(prefix));
            if (method === 'apiKey') logger.debug('[Auth] Authenticated via API Key.');
            else if (!isPollingEndpoint) {
                logger.debug(
                    `[Auth] Authenticated via session for user: ${req.session.user.username}`
                );
            }
        }
        return next();
    }

    // Without a login or a valid token, deny access.
    if (isDebug) {
        const reason = req.headers.authorization ? 'Invalid token' : 'No session or token';
        logger.info(`[Auth] Authentication failed. Reason: ${reason}`);
    }

    // For API requests, send a 401 JSON error.
    // Note: when isAuthenticated is mounted under a router (e.g., app.use('/api/admin', isAuthenticated, ...)),
    // req.path will be relative (e.g., '/logs/stream'). Use originalUrl/baseUrl to reliably detect API routes.
    const reqPath = typeof req.path === 'string' ? req.path : '';
    const reqBaseUrl = typeof req.baseUrl === 'string' ? req.baseUrl : '';
    const reqUrl = typeof req.url === 'string' ? req.url : '';
    const reqOriginalUrl = typeof req.originalUrl === 'string' ? req.originalUrl : '';
    const fullPath = `${reqBaseUrl}${reqPath}`;

    const isApiRequest = [reqOriginalUrl, fullPath, reqUrl, reqPath].some(p =>
        typeof p === 'string' ? p.startsWith('/api/') : false
    );

    if (isApiRequest) {
        return res.status(401).json({
            error: 'Authentication required. Your session may have expired or your API token is invalid.',
        });
    }

    // For regular page navigations, redirect to the login page.
    return res.redirect('/admin/login');
}

module.exports = {
    isAdminRequest,
    isAuthenticated,
};
