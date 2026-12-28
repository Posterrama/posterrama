/**
 * Logins: who a browser belongs to, kept in files so that a restart does not log anybody out
 */

const fs = require('fs');
const path = require('path');
const session = require('express-session');
const FileStore = require('session-file-store')(session);
const env = require('../config/environment');
const { DATA_DIR } = require('../config/paths');
const logger = require('../utils/logger');
const { FOLDER_MODE, restrictFile } = require('../utils/privateFiles');

/**
 * @param {Object} options
 * @param {boolean} options.isDebug - Debug mode
 * @returns {import('express').RequestHandler} Middleware
 */
module.exports = function createSessionMiddleware({ isDebug }) {
    // Create a session store that gracefully ignores missing files (ENOENT)
    // IMPORTANT: Keep test sessions isolated so running Jest on a live install doesn't wipe real sessions.
    const __sessionsDir = process.env.SESSION_DIR
        ? path.resolve(String(process.env.SESSION_DIR))
        : path.join(DATA_DIR, env.server.nodeEnv === 'test' ? 'sessions-test' : 'sessions');
    try {
        fs.mkdirSync(__sessionsDir, { recursive: true, mode: FOLDER_MODE });
    } catch (_) {
        // The store reports it
    }
    const __fileStore = new FileStore({
        path: __sessionsDir, // Sessions will be stored in a stable, absolute directory
        logFn: isDebug ? logger.debug : () => {},
        ttl: 86400 * 7, // Session TTL in seconds (7 days)
        reapInterval: 86400, // Clean up expired sessions once a day
        retries: 3, // Retry file operations up to 3 times
    });

    // A session file that is gone or damaged means: not logged in. The browser then gets a new session
    // instead of an error page.
    const __isUnusableSession = err =>
        !!err &&
        (err.code === 'ENOENT' || /ENOENT/.test(String(err.message)) || err.name === 'SyntaxError');

    if (typeof __fileStore.get === 'function') {
        const __origGet = __fileStore.get.bind(__fileStore);
        __fileStore.get = (sid, cb) => {
            const done = (err, sess) => {
                if (!__isUnusableSession(err)) return cb(err, sess);
                logger.debug?.(
                    '[Session] Session file missing or damaged — treating as no session'
                );
                return cb(null, null);
            };
            try {
                __origGet(sid, done);
            } catch (e) {
                done(e);
            }
        };
    }

    // express-session may call store.touch() (rolling sessions) to extend TTL without rewriting the whole session.
    // session-file-store's touch() reads the session file first; if the file was reaped/removed, it can throw ENOENT.
    // Treat that as benign to avoid noisy 500s and SSE reconnect loops.
    if (typeof __fileStore.touch === 'function') {
        const __origTouch = __fileStore.touch.bind(__fileStore);
        __fileStore.touch = (sid, sess, cb) => {
            const done = err => {
                const callback = typeof cb === 'function' ? cb : () => {};
                if (!__isUnusableSession(err)) return callback(err);
                logger.debug?.('[Session] Session file missing or damaged on touch — ignoring');
                return callback(null);
            };
            try {
                __origTouch(sid, sess, done);
            } catch (e) {
                done(e);
            }
        };
    }

    // Session files let whoever can read them in as admin
    if (typeof __fileStore.set === 'function') {
        const __origSet = __fileStore.set.bind(__fileStore);
        __fileStore.set = (sid, sess, cb) =>
            __origSet(sid, sess, (err, saved) => {
                void restrictFile(path.join(__sessionsDir, `${sid}.json`)).then(() =>
                    cb?.(err, saved)
                );
            });
    }

    // Validate session secret BEFORE initializing session middleware (Security Fix: Issue #2)
    const sessionSecret = env.auth.sessionSecret;

    if (!sessionSecret || sessionSecret === 'test-secret-fallback') {
        if (env.server.nodeEnv === 'production') {
            // This should never happen now due to auto-generation in environment.js
            logger.error('FATAL: SESSION_SECRET not configured in production');
            logger.error('Auto-generation failed - please manually set SESSION_SECRET');
            logger.error('Generate a strong secret: openssl rand -base64 48');
            process.exit(1);
        } else if (env.server.nodeEnv !== 'test') {
            logger.warn('⚠️  WARNING: Using development fallback for SESSION_SECRET');
            logger.warn('⚠️  DO NOT use in production! Set SESSION_SECRET environment variable');
            logger.warn('⚠️  Generate one with: openssl rand -base64 48');
        }
    }

    // Validate secret strength in non-test environments
    if (env.server.nodeEnv !== 'test' && sessionSecret && sessionSecret.length < 32) {
        logger.error('FATAL: SESSION_SECRET must be at least 32 characters');
        logger.error('Current length:', sessionSecret.length);
        logger.error('Generate a strong secret: openssl rand -base64 48');
        if (env.server.nodeEnv === 'production') {
            process.exit(1);
        } else {
            logger.warn('⚠️  Continuing in development, but this is INSECURE!');
        }
    }

    return session({
        store: __fileStore,
        name: 'posterrama.sid',
        secret: sessionSecret || 'test-secret-fallback', // Fallback only for tests
        resave: false,
        saveUninitialized: false,
        rolling: true, // Extend session lifetime on each request
        cookie: {
            maxAge: 1000 * 60 * 60 * 24 * 7, // 7 days
            httpOnly: true,
            // 'auto' marks the cookie Secure when the request came in over HTTPS (req.secure, so also
            // behind a trusted TLS proxy), and keeps logins working over plain HTTP on a LAN.
            secure: 'auto',
            // 'strict' can break legitimate flows in some deployments; 'lax' is a safer default for session cookies.
            sameSite: 'lax',
        },
    });
};
