/**
 * Script to validate that required environment variables are set.
 * This script is run before starting the server to ensure a valid configuration.
 */

const fs = require('fs');
const path = require('path');
const { CONFIG_FILE, ENV_FILE } = require('./paths');
// --- Auto-create .env if missing ---
const exampleEnvPath = path.join(__dirname, '..', 'config.example.env');
if (!fs.existsSync(ENV_FILE)) {
    if (fs.existsSync(exampleEnvPath)) {
        fs.copyFileSync(exampleEnvPath, ENV_FILE);
        // The session secret, tokens and password hash end up in this file
        fs.chmodSync?.(ENV_FILE, 0o600);
    } else {
        console.error('[Config] config.example.env is missing, cannot create .env!');
        if (process.env.NODE_ENV !== 'test') {
            process.exit(1);
        }
    }
}
// --- Auto-create config.json if missing ---
const exampleConfigPath = path.join(__dirname, '..', 'config.example.json');
if (!fs.existsSync(CONFIG_FILE)) {
    if (fs.existsSync(exampleConfigPath)) {
        fs.copyFileSync(exampleConfigPath, CONFIG_FILE);
    } else {
        console.error('[Config] config.example.json is missing, cannot create config.json!');
        if (process.env.NODE_ENV !== 'test') {
            process.exit(1);
        }
    }
}

// Shared logger for config maintenance (migrations/self-heal). Keep console.error for fatal messages
// (some tests assert console usage).
const logger = require('../utils/logger');
const { migrateConfig, removeUnknownProperties } = require('./config-repair');
const { parseConfig, recoverConfig } = require('./config-recovery');

function envFlag(name) {
    const raw = String(process.env[name] || '')
        .trim()
        .toLowerCase();
    if (!raw) return null;
    if (raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on') return true;
    if (raw === '0' || raw === 'false' || raw === 'no' || raw === 'off') return false;
    return null;
}

const isTestRun = process.env.NODE_ENV === 'test' || process.env.JEST_WORKER_ID != null;

function createConfigMaintenanceReport() {
    const quietDefault = isTestRun;
    const quiet = envFlag('POSTERRAMA_CONFIG_VALIDATE_QUIET') ?? quietDefault;
    const verbose =
        envFlag('POSTERRAMA_CONFIG_VALIDATE_VERBOSE') ??
        (String(process.env.TEST_VERBOSE_CONFIG_VALIDATION || '').trim() === '1' ||
            String(process.env.TEST_VERBOSE_CONFIG_VALIDATION || '')
                .trim()
                .toLowerCase() === 'true');

    const state = {
        quiet,
        verbose,
        migrations: 0,
        repairs: 0,
        removedUnknownProperties: 0,
        savedWrites: 0,
        saveErrors: 0,
        notes: [],
    };

    function detail(message, meta) {
        // Per-change logs stay at debug; summary emitted at info.
        logger.debug(message, meta);
    }

    return {
        state,
        migration(message, meta) {
            state.migrations += 1;
            if (!state.quiet || state.verbose) detail(message, meta);
        },
        repair(message, meta) {
            state.repairs += 1;
            if (!state.quiet || state.verbose) detail(message, meta);
        },
        removedUnknown(pathStr) {
            state.removedUnknownProperties += 1;
            if (!state.quiet || state.verbose) {
                detail('[Config Self-Heal] Removing unknown property', { path: pathStr });
            }
        },
        saved(kind) {
            state.savedWrites += 1;
            if (!state.quiet || state.verbose) {
                detail('[Config] Saved config.json after maintenance', { kind });
            }
        },
        saveError(kind, error) {
            state.saveErrors += 1;
            logger.warn('[Config] Failed to save config.json after maintenance', {
                kind,
                error: error && error.message,
            });
        },
        note(message) {
            state.notes.push(message);
        },
        emitSummaryIfNeeded(context = {}) {
            const changed =
                state.migrations > 0 ||
                state.repairs > 0 ||
                state.removedUnknownProperties > 0 ||
                state.savedWrites > 0 ||
                state.saveErrors > 0;
            if (state.quiet && !state.verbose) return;
            if (!changed && !state.verbose) return;

            logger.info('[Config Maintenance] Summary', {
                ...context,
                migrations: state.migrations,
                repairs: state.repairs,
                removedUnknownProperties: state.removedUnknownProperties,
                savedWrites: state.savedWrites,
                saveErrors: state.saveErrors,
                notes: state.verbose ? state.notes : undefined,
            });
        },
    };
}

const Ajv = require('ajv');
// Use example env during tests, real .env otherwise
const envFileToUse = process.env.NODE_ENV === 'test' ? exampleEnvPath : ENV_FILE;
require('dotenv').config({ path: envFileToUse, quiet: true });
// Loading this module may come before lib/init.js, which does the same
if (process.env.NODE_ENV !== 'test') {
    require('./session-secret').ensureSessionSecret(ENV_FILE);
}

// --- Schema Validation ---
// @ts-ignore - Ajv constructor is valid but TypeScript doesn't recognize it from require()
const ajv = new Ajv({
    allErrors: true,
    allowUnionTypes: true, // Support multi-type definitions like ["string", "integer", "null"]
    useDefaults: true, // Inject defaults for missing properties
    strict: false, // Disable strict mode to allow union types without warnings
});
const schemaPath = path.join(__dirname, '..', 'config.schema.json');

// Create a local safe reader that doesn't globally monkey-patch fs, to avoid
// interfering with Jest/Babel internals. We prefer the Jest mock for config.json
// (so tests can inject content), and bypass the mock for other files like the schema.
function realReadFileSync(p, encoding = 'utf-8') {
    const fd = fs.openSync(p, 'r');
    try {
        const stat = fs.fstatSync(fd);
        const buf = Buffer.allocUnsafe(stat.size);
        fs.readSync(fd, buf, 0, stat.size, 0);
        return encoding ? buf.toString(/** @type {BufferEncoding} */ (encoding)) : buf;
    } finally {
        try {
            fs.closeSync(fd);
        } catch (_) {
            // ignore
        }
    }
}

function safeReadFile(pathStr, { preferMockForConfig = false } = {}) {
    const isFsMocked =
        typeof fs.readFileSync === 'function' &&
        /** @type {any} */ (fs.readFileSync)._isMockFunction;
    if (preferMockForConfig && isFsMocked && pathStr === CONFIG_FILE) {
        // Let the test-provided mock supply config.json content
        return fs.readFileSync(pathStr, 'utf-8');
    }
    // For all other cases (schema and non-config), bypass the mock
    return realReadFileSync(pathStr, 'utf-8');
}

let configSchema;
try {
    configSchema = JSON.parse(String(safeReadFile(schemaPath)));
} catch (e) {
    console.error('[Config] Failed to read config.schema.json:', e.message);
    if (process.env.NODE_ENV !== 'test') {
        process.exit(1);
    }
}
const validate = ajv.compile(configSchema);

let config;
try {
    config = parseConfig(String(safeReadFile(CONFIG_FILE, { preferMockForConfig: true })));
} catch (error) {
    if (error.damaged && !isTestRun) config = recoverConfig(CONFIG_FILE, error);
    if (!config) stopWithoutConfig(error);
}

function stopWithoutConfig(error) {
    console.error('\x1b[31m%s\x1b[0m', 'FATAL ERROR: Could not read or parse config.json.');
    console.error(error.message);
    if (process.env.NODE_ENV !== 'test') {
        process.exit(1);
    }
    // In test mode, use empty config to allow tests to continue
    config = {};
}

const configMaintenanceReport = createConfigMaintenanceReport();

// Run self-healing to remove unknown properties BEFORE migrations
removeUnknownProperties(config, configSchema, { report: configMaintenanceReport });

// Run migrations before validation
migrateConfig(config, { report: configMaintenanceReport });

configMaintenanceReport.emitSummaryIfNeeded({ phase: 'startup' });

// Export the validation function for use by other modules
function validateEnvironment() {
    // Defer config schema validation error output until after env var checks to match test expectations
    const isConfigValid = validate(config);

    /**
     * Determines which environment variables are required based on the configuration.
     * @param {object} appConfig The application's config.json content.
     * @returns {{required: Set<string>, tokens: string[]}} An object containing a set of required variable names and an array of token variable names.
     */
    function getRequiredVars(appConfig) {
        const required = new Set();
        const tokens = [];

        // Session secret is needed if an admin user exists
        if (process.env.ADMIN_USERNAME && process.env.ADMIN_PASSWORD_HASH) {
            required.add('SESSION_SECRET');
        }

        const enabledServers = (
            Array.isArray(appConfig.mediaServers) ? appConfig.mediaServers : []
        ).filter(s => s?.enabled);
        if (enabledServers.length === 0) {
            console.warn(
                '\x1b[33m%s\x1b[0m',
                'WARNING: No media servers are enabled in config.json. The application will run but will not display any media.'
            );
        }

        for (const server of enabledServers) {
            // Hostname/port come strictly from config.json, the token from .env (unless given directly)
            if (server.tokenEnvVar && !server.token) {
                tokens.push(server.tokenEnvVar);
                // Keep the admin panel reachable: that is where the token can be entered
                if (!process.env[server.tokenEnvVar]) {
                    console.warn(
                        `[Config] WARNING: No token for enabled server "${server.name}" (${server.tokenEnvVar} is not set in .env) - it shows no media until you enter one in the admin panel`
                    );
                }
            }

            // RomM uses 'url' field instead of hostname/port
            if (server.type === 'romm') {
                if (!server.url) {
                    console.warn(
                        `[Config] WARNING: Enabled RomM server "${server.name}" missing mandatory url - will be disabled at runtime`
                    );
                    // Don't exit - let the server start and disable this source
                }
            } else {
                // Plex and Jellyfin require hostname and port
                if (!server.hostname || !server.port) {
                    console.warn(
                        `[Config] WARNING: Enabled server "${server.name}" missing mandatory hostname/port - will be disabled at runtime`
                    );
                    // Don't exit - let the server start and disable this source
                }
            }
        }
        return { required, tokens };
    }

    const { required: requiredVarsSet, tokens: tokenVars } = getRequiredVars(config);

    const missingVars = [...requiredVarsSet].filter(varName => !process.env[varName]);

    if (missingVars.length > 0) {
        console.error('\x1b[31m%s\x1b[0m', 'FATAL ERROR: Missing required environment variables.');
        console.error('The following variables are not set in your .env file:');
        missingVars.forEach(varName => console.error(`  - ${varName}`));
        console.error(
            '\nPlease copy `config.example.env` to a new file named `.env` and fill in the required values.'
        );
        const isJestRun = !!process.env.JEST_WORKER_ID;
        if (process.env.NODE_ENV !== 'test' && !isJestRun) {
            process.exit(1); // Exit with an error code to prevent server from starting
        } else {
            console.warn('[Test Mode] Missing env vars but continuing...');
            return false;
        }
    }

    // Only now report config schema validation errors (if any) after env var fatal checks
    if (!isConfigValid) {
        const isJestRun = !!process.env.JEST_WORKER_ID;
        const isTestRun = process.env.NODE_ENV === 'test' || isJestRun;
        const verboseTestLogging =
            String(process.env.TEST_VERBOSE_CONFIG_VALIDATION || '').trim() === '1' ||
            String(process.env.TEST_VERBOSE_CONFIG_VALIDATION || '')
                .trim()
                .toLowerCase() === 'true';

        if (isTestRun && !verboseTestLogging) {
            // Keep at least one console.error call (some tests assert it), but avoid huge spam.
            console.error('FATAL ERROR: config.json is invalid (test mode).');
            console.error(`Validation errors: ${(validate.errors || []).length}`);
        } else {
            console.error(
                '\x1b[31m%s\x1b[0m',
                'FATAL ERROR: config.json is invalid. Please correct the following errors:'
            );
            validate.errors.forEach(error => {
                const instancePath = error.instancePath || 'root';
                const readablePath = instancePath.replace(/\//g, ' -> ').substring(3) || 'root';
                console.error(`  - Path: \x1b[33m${readablePath}\x1b[0m`);
                console.error(`    Message: ${error.message}`);
                if (error.params) {
                    console.error(`    Details: ${JSON.stringify(error.params)}`);
                }
            });
        }
        // Don't exit during tests, just log the error
        if (process.env.NODE_ENV !== 'test' && !isJestRun) {
            process.exit(1);
        } else {
            console.warn('[Test Mode] Config validation failed but continuing...');
            return false;
        }
    }

    tokenVars.forEach(tokenVar => {
        if (process.env[tokenVar] === 'YourPlexTokenHere') {
            console.warn(
                '\x1b[33m%s\x1b[0m',
                `WARNING: The environment variable ${tokenVar} seems to be a placeholder value.`
            );
            console.warn(
                'Please replace "YourPlexTokenHere" with your actual token in the .env file.'
            );
        }
    });
}

module.exports = { validate: validateEnvironment, migrateConfig };
