/**
 * Centralized Environment Variable Configuration
 *
 * This module reads the environment variables that several parts of the application
 * share. Others are read where they are used; config.example.env lists what can be set.
 * It includes:
 * - Type coercion (strings to booleans, numbers)
 * - Default values
 * - Validation
 * - Documentation
 *
 * Benefits:
 * - Consistent access patterns across the codebase
 * - Easier testing (mock this module instead of process.env)
 * - Type safety and validation
 *
 * @module config/environment
 */

const logger = require('../utils/logger');
const path = require('path');
const { ensureSessionSecret } = require('./session-secret');

// Everything below reads process.env once, so the secret must be there first
if (process.env.NODE_ENV === 'production') {
    ensureSessionSecret(path.resolve(process.cwd(), '.env'));
}

/**
 * Parse boolean environment variable
 * @param {string} key - Environment variable key
 * @param {boolean} defaultValue - Default value if not set
 * @returns {boolean}
 */
function getBoolean(key, defaultValue = false) {
    const value = process.env[key];
    if (value === undefined || value === '') {
        return defaultValue;
    }
    return value === 'true' || value === '1';
}

/**
 * Parse number environment variable
 * @param {string} key - Environment variable key
 * @param {number} defaultValue - Default value if not set
 * @returns {number}
 */
function getNumber(key, defaultValue = 0) {
    const value = process.env[key];
    if (value === undefined || value === '') {
        return defaultValue;
    }
    const parsed = Number(value);
    if (isNaN(parsed)) {
        logger.warn(
            `[Environment] Invalid number for ${key}: "${value}", using default: ${defaultValue}`
        );
        return defaultValue;
    }
    return parsed;
}

/**
 * Get string environment variable
 * @param {string} key - Environment variable key
 * @param {string} defaultValue - Default value if not set
 * @returns {string}
 */
function getString(key, defaultValue = '') {
    return process.env[key] || defaultValue;
}

/**
 * Get trimmed string (useful for secrets that might have whitespace)
 * @param {string} key - Environment variable key
 * @param {string} defaultValue - Default value if not set
 * @returns {string}
 */
function getTrimmed(key, defaultValue = '') {
    return (process.env[key] || defaultValue).trim();
}

/**
 * Check if environment variable is set (non-empty)
 * @param {string} key - Environment variable key
 * @returns {boolean}
 */
function isSet(key) {
    return !!(process.env[key] || '').trim();
}

// =============================================================================
// SERVER CONFIGURATION
// =============================================================================

const server = {
    /** Server port (default: 4000) */
    port: getNumber('SERVER_PORT', 4000),

    /** Node environment (development, production, test) */
    nodeEnv: getString('NODE_ENV', 'development'),

    /** Enable debug mode */
    debug: getBoolean('DEBUG'),

    /** Expose internal endpoints (development only) */
    exposeInternalEndpoints: getBoolean('EXPOSE_INTERNAL_ENDPOINTS'),
};

// =============================================================================
// AUTHENTICATION & SECURITY
// =============================================================================

const auth = {
    /** Admin username */
    adminUsername: getTrimmed('ADMIN_USERNAME'),

    /** Admin password hash (bcrypt) */
    adminPasswordHash: getTrimmed('ADMIN_PASSWORD_HASH'),

    /** Admin 2FA secret (TOTP) */
    admin2FASecret: getTrimmed('ADMIN_2FA_SECRET'),

    /** API access token */
    apiAccessToken: getTrimmed('API_ACCESS_TOKEN'),

    /** Session secret for cookie signing */
    sessionSecret: getTrimmed('SESSION_SECRET'),

    /** Check if admin credentials are configured */
    hasAdminCredentials() {
        return !!this.adminUsername && !!this.adminPasswordHash;
    },

    /** Check if 2FA is enabled */
    has2FA() {
        return !!this.admin2FASecret;
    },

    /** Check if API token is configured */
    hasApiToken() {
        return !!this.apiAccessToken;
    },
};

// =============================================================================
// JELLYFIN CONFIGURATION
// =============================================================================

const jellyfin = {
    /** Allow insecure HTTPS (self-signed certificates) */
    insecureHttps: getBoolean('JELLYFIN_INSECURE_HTTPS'),
};

// =============================================================================
// LOGGING & DEBUGGING
// =============================================================================

const logging = {
    /** Enable performance tracing for admin endpoints */
    perfTraceAdmin: getBoolean('PERF_TRACE_ADMIN'),
};

// =============================================================================
// PERFORMANCE & TIMEOUTS
// =============================================================================

const performance = {
    /** Admin filter preview timeout (ms) */
    adminFilterPreviewTimeoutMs: getNumber('ADMIN_FILTER_PREVIEW_TIMEOUT_MS', 8000),

    /** Startup fetch timeout (ms) */
    startupFetchTimeoutMs: getNumber('STARTUP_FETCH_TIMEOUT_MS', 12000),
};

// =============================================================================
// PM2 & PROCESS MANAGEMENT
// =============================================================================

const pm2 = {
    /** PM2 home directory */
    home: getString('PM2_HOME'),

    /** Check if running under PM2 */
    isEnabled() {
        return !!this.home;
    },
};

// =============================================================================
// EXPORTS
// =============================================================================

/**
 * Environment configuration object
 * Organized by functional area for easy access
 */
const env = {
    server,
    auth,
    jellyfin,
    logging,
    performance,
    pm2,

    // Helper functions for direct access
    getBoolean,
    getNumber,
    getString,
    getTrimmed,
    isSet,

    /**
     * Validate critical environment variables
     * @throws {Error} If critical vars are missing
     */
    validate() {
        const errors = [];

        // Session secret is required
        if (!auth.sessionSecret) {
            errors.push('SESSION_SECRET is required');
        }

        // If 2FA is enabled, admin credentials must be set
        if (auth.has2FA() && !auth.hasAdminCredentials()) {
            errors.push('ADMIN_2FA_SECRET requires ADMIN_USERNAME and ADMIN_PASSWORD_HASH');
        }

        if (errors.length > 0) {
            throw new Error(`Environment validation failed:\n- ${errors.join('\n- ')}`);
        }
    },

    /**
     * Get environment summary (safe for logging, excludes secrets)
     * @returns {Object} Environment summary
     */
    getSummary() {
        return {
            server: {
                port: server.port,
                nodeEnv: server.nodeEnv,
                debug: server.debug,
            },
            auth: {
                hasAdminCredentials: auth.hasAdminCredentials(),
                has2FA: auth.has2FA(),
                hasApiToken: auth.hasApiToken(),
            },
            jellyfin: {
                insecureHttps: jellyfin.insecureHttps,
            },
            pm2: {
                enabled: pm2.isEnabled(),
            },
        };
    },
};

// Validate on module load (skip validation in test environment or if SESSION_SECRET is missing)
// Test environments handle validation explicitly as needed
const shouldValidate =
    process.env.NODE_ENV !== 'test' && process.env.SESSION_SECRET && !process.env.TEST_SILENT;

if (shouldValidate) {
    try {
        env.validate();
    } catch (error) {
        logger.error('[Environment] Validation failed:', error.message);
        // Don't throw in production, just log
        if (process.env.NODE_ENV !== 'production') {
            throw error;
        }
    }
}

module.exports = env;
