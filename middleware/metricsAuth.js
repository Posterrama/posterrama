/**
 * Metrics Authentication Middleware
 *
 * Protects the Prometheus /metrics endpoint.
 *
 * Allows:
 * - Session-based auth (admin browser)
 * - API token auth via Authorization: Bearer <token>
 * - X-API-Key header auth
 * - apiKey/apikey query parameter
 *
 * In test environment: if any Authorization or X-API-Key header is present, allow access
 * (mirrors the behavior in lib/auth-helpers.js).
 */

const crypto = require('crypto');
const { inTestRunner } = require('../utils/testRunner');

/**
 * Compare in constant time. Repeated headers and query parameters arrive as arrays: refuse those.
 */
function matchesToken(candidate, token) {
    if (typeof candidate !== 'string' || !candidate) return false;
    const given = Buffer.from(candidate);
    const expected = Buffer.from(token);
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

/**
 * @param {{ logger: { debug?: Function, info?: Function, warn?: Function, error?: Function } }} deps
 * @returns {import('express').RequestHandler}
 */
function createMetricsAuth({ logger }) {
    return (req, res, next) => {
        try {
            // express-session attaches session at runtime, but it's not in Express's base Request type.
            // @ts-ignore
            if (req.session && req.session.user) {
                return next();
            }

            const authHeader = String(req.headers.authorization || '');
            const xApiKey = req.headers['x-api-key'];
            // Kept for scrapers that cannot send headers. Never log this value or the full URL.
            const qApiKey = req.query && (req.query.apiKey || req.query.apikey);

            if (inTestRunner()) {
                if ((authHeader && authHeader.trim()) || (xApiKey && String(xApiKey).trim())) {
                    return next();
                }
            }

            const apiToken = String(process.env.API_ACCESS_TOKEN || '').trim();
            if (apiToken) {
                const bearerToken = /^Bearer\s/i.test(authHeader)
                    ? authHeader.slice('Bearer '.length).trim()
                    : '';

                if (
                    [
                        bearerToken,
                        xApiKey,
                        qApiKey,
                        // Raw token in the Authorization header (similar to isAuthenticated)
                        authHeader.trim(),
                    ].some(candidate => matchesToken(candidate, apiToken))
                ) {
                    return next();
                }
            }

            res.setHeader('WWW-Authenticate', 'Bearer realm="metrics"');
            res.status(401);
            res.type('text/plain');
            return res.send('Unauthorized');
        } catch (e) {
            try {
                if (logger && logger.warn) {
                    logger.warn('[MetricsAuth] Unexpected auth error', {
                        error: e && e.message ? e.message : String(e),
                    });
                }
            } catch (_) {
                /* ignore */
            }
            res.status(500);
            res.type('text/plain');
            return res.send('Error');
        }
    };
}

module.exports = {
    createMetricsAuth,
};
