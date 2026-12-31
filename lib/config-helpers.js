/**
 * Configuration and Environment File Helpers
 *
 * Provides utilities for reading/writing config.json and .env files:
 * - readEnvFile() / writeEnvFile() - .env file operations with validation
 * - readConfig() / writeConfig() - config.json operations with atomic writes
 * - restartPM2ForEnvUpdate() - PM2 process restart for env cache clearing
 * - isAdminSetup() - Check if admin credentials are configured
 */

const fs = require('fs');
const fsp = fs.promises;
const { CONFIG_FILE } = require('../config/paths');
const logger = require('../utils/logger');
const SafeFileStore = require('../utils/safeFileStore');
const fileLocks = require('../utils/fileLocks');

// Initialize SafeFileStore for config.json with file locking
// Disable locking in test environment to prevent test hangs
const configStore = new SafeFileStore(CONFIG_FILE, {
    createBackup: true,
    indent: 2,
    useLocking: process.env.NODE_ENV !== 'test',
    lockStale: 5000,
});

/**
 * Reads the .env file.
 * @returns {Promise<string>} The content of the .env file, or empty string if not found.
 */
async function readEnvFile() {
    try {
        return await fsp.readFile('.env', 'utf-8');
    } catch (error) {
        if (error.code === 'ENOENT') return ''; // File doesn't exist yet
        throw error;
    }
}

/**
 * Writes new values to the .env file while preserving existing content.
 * Creates a backup of the current .env file before making changes.
 * Updates both the file and process.env for immediate effect.
 *
 * @param {Object} newValues - An object with key-value pairs to write.
 * @throws {Error} If file operations fail or if backup creation fails.
 * @example
 * await writeEnvFile({
 *   SERVER_PORT: '4000',
 *   DEBUG: 'true'
 * });
 */
function writeEnvFile(newValues) {
    // One at a time: each write starts from the current file
    return fileLocks.envFile.run(() => writeEnvFileNow(newValues));
}

/**
 * Write a value so that dotenv reads back the same text. Quotes are only added when needed.
 * @param {string} key - Variable name
 * @param {string|number|boolean} value - Value
 * @returns {string} Line for the .env file
 */
function formatEnvLine(key, value) {
    const refuse = reason => {
        const error = new Error(`The value of ${key} ${reason}`);
        /** @type {any} */ (error).statusCode = 400;
        return error;
    };
    const text = String(value);
    // A line break would add variables of its own to the file
    if (/[\r\n]/.test(text)) throw refuse('must not contain line breaks');
    if (!/#|^\s|\s$|^['"`]/.test(text)) return `${key}=${text}`;
    if (!text.includes("'")) return `${key}='${text}'`;
    if (!text.includes('`')) return `${key}=\`${text}\``;
    if (!text.includes('"') && !text.includes('\\')) return `${key}="${text}"`;
    throw refuse('mixes characters that cannot be stored');
}

/**
 * Replace a file in one step, so a crash never leaves half of it. New files are only readable by the
 * owner: they hold secrets.
 */
async function replaceSecretFile(file, content) {
    const target = await fsp.realpath(file).catch(() => file);
    const mode = await fsp.stat(target).then(
        stat => stat.mode & 0o777,
        () => 0o600
    );
    const tempFile = `${target}.${process.pid}.tmp`;
    try {
        await fsp.writeFile(tempFile, content, { encoding: 'utf-8', mode, flush: true });
        await fsp.rename(tempFile, target);
    } catch (error) {
        await fsp.rm(tempFile, { force: true }).catch(() => {});
        // Fails when the file itself is a container mount, or the folder is not writable
        if (!['EBUSY', 'EXDEV', 'EACCES', 'EPERM'].includes(error.code)) throw error;
        await fsp.writeFile(target, content, 'utf-8');
    }
}

/**
 * Check values for the .env file without writing anything.
 * @param {Object} values - Variables about to be saved
 * @throws {Error} With statusCode 400 when a value cannot be stored
 */
function assertEnvValues(values) {
    for (const [key, value] of Object.entries(values)) {
        if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key)) {
            const error = /** @type {any} */ (new Error(`"${key}" is not a valid variable name`));
            error.statusCode = 400;
            throw error;
        }
        if (['string', 'number', 'boolean'].includes(typeof value)) {
            formatEnvLine(key, trimLineBreaks(value));
        }
    }
}

/** Copying a token often brings a line break along */
function trimLineBreaks(value) {
    return typeof value === 'string' ? value.replace(/^[\r\n]+|[\r\n]+$/g, '') : value;
}

async function writeEnvFileNow(newValues) {
    assertEnvValues(newValues);

    // Log environment update attempt
    logger.info('Environment update initiated', {
        action: 'env_update',
        keys: Object.keys(newValues).map(key => {
            // Mask sensitive values in logs
            const isSensitive =
                key.toLowerCase().includes('token') ||
                key.toLowerCase().includes('password') ||
                key.toLowerCase().includes('secret') ||
                key.toLowerCase().includes('apikey');
            return {
                key,
                type: isSensitive ? 'sensitive' : 'regular',
            };
        }),
    });

    try {
        const content = await readEnvFile();
        const lines = content.split('\n');

        // Filter out invalid env values (objects, arrays, null, undefined)
        const validEnvValues = {};
        for (const [key, value] of Object.entries(newValues)) {
            // Only allow strings, numbers, booleans
            if (
                typeof value === 'string' ||
                typeof value === 'number' ||
                typeof value === 'boolean'
            ) {
                validEnvValues[key] = trimLineBreaks(value);
            } else if (value !== null && value !== undefined) {
                logger.warn(
                    `[writeEnvFile] Skipping invalid env value for ${key}: ${typeof value}`,
                    {
                        action: 'env_validation_skip',
                        key,
                        valueType: typeof value,
                    }
                );
            }
        }

        const givenKeys = new Set(Object.keys(validEnvValues));
        const updatedKeys = new Set(givenKeys);
        const previousEnv = { ...process.env };

        const newLines = lines
            .map(line => {
                if (line.trim() === '' || line.trim().startsWith('#')) {
                    return line;
                }
                // CRITICAL: Filter out invalid lines without '=' (corrupt/malformed entries)
                if (!line.includes('=')) {
                    // Never log the line itself: it may be a secret without its name
                    logger.warn("[writeEnvFile] Removing invalid .env line (no '=' found)", {
                        action: 'env_invalid_line_removed',
                    });
                    return null; // Mark for removal
                }
                const key = line
                    .split('=')[0]
                    .trim()
                    .replace(/^export\s+/, '');
                if (givenKeys.has(key)) {
                    // dotenv takes the last line of a name, so an old one further on would win
                    if (!updatedKeys.delete(key)) return null;
                    return formatEnvLine(key, validEnvValues[key]);
                }
                return line;
            })
            .filter(line => line !== null); // Remove null entries (invalid or double lines)

        // Add any new keys that weren't in the file
        updatedKeys.forEach(key => {
            newLines.push(formatEnvLine(key, validEnvValues[key]));
        });

        const newContent = newLines.join('\n');

        // Create a backup of the current .env file
        const backupPath = '.env.backup';
        await replaceSecretFile(backupPath, content);
        logger.debug('Created .env backup file', {
            action: 'env_backup',
            path: backupPath,
        });

        // Write the new content
        await replaceSecretFile('.env', newContent);

        // Update process.env for the current running instance (only valid values)
        Object.assign(process.env, validEnvValues);

        // Check if DEBUG mode was changed and update logger accordingly
        if ('DEBUG' in validEnvValues) {
            try {
                logger.updateLogLevelFromDebug();
            } catch (error) {
                logger.warn('Failed to update logger level from DEBUG setting', {
                    error: error.message,
                    debugValue: validEnvValues.DEBUG,
                });
            }
        }

        // Log successful environment update with changes
        logger.info('Environment updated successfully', {
            action: 'env_update_success',
            changes: Object.keys(newValues).map(key => {
                const isSensitive =
                    key.toLowerCase().includes('token') ||
                    key.toLowerCase().includes('password') ||
                    key.toLowerCase().includes('secret') ||
                    key.toLowerCase().includes('apikey');
                return {
                    key,
                    type: isSensitive ? 'sensitive' : 'regular',
                    changed: previousEnv[key] !== newValues[key],
                };
            }),
        });
    } catch (error) {
        logger.error('Failed to update environment', {
            action: 'env_update_error',
            error: error.message,
            stack: error.stack,
        });
        throw error;
    }
}

/**
 * Triggers a PM2 process restart to clear environment variable cache.
 * PM2 caches environment variables in dump.pm2, and override:false in forceReloadEnv()
 * means cached values take precedence over .env file. This function ensures a fresh
 * environment load by deleting and restarting the PM2 process.
 *
 * Note: Uses 'pm2 restart' instead of 'pm2 delete && pm2 start' for safety.
 * The downside is that PM2's dump.pm2 cache may still persist. For full environment
 * refresh, manual 'pm2 delete posterrama && pm2 start ecosystem.config.js' is needed.
 *
 * @param {string} reason - Description of why the restart is needed (for logging)
 * @param {boolean} async - If true, returns immediately without waiting for restart
 */
function restartPM2ForEnvUpdate(reason = 'environment update', async = true) {
    if (!process.env.PM2_HOME) {
        logger.debug('[PM2] Not running under PM2, skipping restart');
        return;
    }

    logger.info(`[PM2] Triggering restart to apply environment changes (${reason})`);

    const { exec } = require('child_process');
    const ecosystemConfig = require('../ecosystem.config.js');
    const appName = ecosystemConfig.apps[0].name || 'posterrama';

    // Use 'pm2 restart' instead of 'delete && start' for safety
    // This prevents the app from disappearing if start fails
    const command = `pm2 restart ${appName} --update-env`;

    if (async) {
        // Fire and forget - don't wait for completion
        exec(command, error => {
            if (error) {
                logger.error(`[PM2] Restart failed: ${error.message}`);
            } else {
                logger.info('[PM2] Process restarted with --update-env flag');
            }
        });
        return;
    } else {
        // Awaitable execution (do not block the event loop)
        return new Promise(resolve => {
            exec(command, error => {
                if (error) {
                    logger.error(`[PM2] Restart failed: ${error.message}`);
                } else {
                    logger.info('[PM2] Process restarted with --update-env flag');
                }
                resolve();
            });
        });
    }
}

/**
 * Reads the config.json file with automatic backup recovery on corruption.
 * @returns {Promise<Object>} The parsed configuration object.
 * @throws {Error} If file cannot be read or is corrupted.
 */
async function readConfig() {
    const data = await configStore.read();
    if (!data) {
        // File doesn't exist, return empty config
        logger.warn('[Config] config.json not found, returning empty config');
        return {};
    }
    return data;
}

/**
 * Refuse a config with new out-of-range numbers: the server would not start with it.
 * Structural mismatches are only logged.
 *
 * @param {object} nextConfig - Config about to be written
 * @throws {Error} With statusCode 400 when a changed number is out of range
 */
async function assertConfigRanges(nextConfig) {
    const { checkConfigRanges } = require('../config/range-validation');
    const { errors, startupErrors, warnings } = checkConfigRanges(
        nextConfig,
        await configStore.read()
    );
    if (warnings.length) {
        logger.warn('Configuration does not fully match the schema', {
            action: 'config_schema_warning',
            warnings: warnings.slice(0, 20),
        });
    }
    if (!errors.length && !startupErrors.length) return;

    const details = [
        ...errors.map(e => `${e.field} ${e.message} (got ${e.value})`),
        ...startupErrors.slice(0, 10),
    ].join('; ');
    logger.warn('Configuration update refused: the server would not start with it', {
        action: 'config_refused',
        fields: errors.map(e => e.field),
        startupErrors: startupErrors.slice(0, 10),
    });
    const rangeError = /** @type {any} */ (new Error(`Configuration not saved: ${details}`));
    rangeError.code = errors.length ? 'CONFIG_OUT_OF_RANGE' : 'CONFIG_INVALID';
    rangeError.statusCode = 400;
    throw rangeError;
}

/**
 * Writes to the config.json file using SafeFileStore with file locking.
 * To change a part of it, read, change and write within fileLocks.configFile.run().
 * Provides atomic writes, automatic backup, and concurrent write protection.
 * Updates the in-memory config object after successful write.
 *
 * @param {object} newConfig - The new configuration object to write.
 * @param {object} globalConfig - Reference to the global config object to update.
 * @throws {Error} If file operations fail, lock cannot be acquired, or JSON serialization fails.
 * @example
 * await writeConfig({
 *   mediaServers: [{
 *     name: 'MainPlex',
 *     type: 'plex',
 *     enabled: true
 *   }],
 *   clockWidget: true
 * }, config);
 */
async function writeConfig(newConfig, globalConfig) {
    // Log configuration change attempt
    logger.info('Configuration update initiated', {
        action: 'config_update',
        changes: Object.keys(newConfig).filter(key => !key.startsWith('_')),
    });

    // Store previous config for diff logging
    const previousConfig = globalConfig ? { ...globalConfig.config } : {};

    // Create a deep copy to avoid mutating the original config
    const configCopy = JSON.parse(JSON.stringify(newConfig));

    // Remove metadata before writing
    delete configCopy._metadata;

    try {
        await assertConfigRanges(configCopy);

        // Use SafeFileStore for atomic write with file locking
        await configStore.write(configCopy);

        // Update the in-memory config for the current running instance
        if (globalConfig) {
            // globalConfig is a Config class instance, update its internal config object
            Object.assign(globalConfig.config, newConfig);
            globalConfig.syncBackingFields?.();
        }

        // Log which settings changed, never their values: these hold passwords and API keys
        logger.info('Configuration updated successfully', {
            action: 'config_update_success',
            changedKeys: Object.keys(newConfig).filter(
                key =>
                    !key.startsWith('_') &&
                    JSON.stringify(newConfig[key]) !== JSON.stringify(previousConfig[key])
            ),
        });

        // Trigger MQTT state update for all devices (config changes affect all devices)
        if (global.__posterramaMqttBridge) {
            // Not waited for: a slow broker must not hold up this save and the ones after it
            const bridge = global.__posterramaMqttBridge;
            void (async () => bridge.publishAllDeviceStates())()
                .then(() => logger.debug('MQTT state published after config change'))
                .catch(err =>
                    logger.warn('Failed to publish MQTT state after config change:', err.message)
                );
        }
    } catch (error) {
        if (['CONFIG_OUT_OF_RANGE', 'CONFIG_INVALID'].includes(error.code)) throw error;

        // Handle file lock error specifically
        if (error.code === 'ELOCKED') {
            const lockError = /** @type {any} */ (
                new Error(
                    'Configuration file is currently being updated by another process. Please try again.'
                )
            );
            lockError.code = 'ELOCKED';
            lockError.statusCode = 409; // Conflict
            logger.warn('Configuration update blocked by file lock', {
                action: 'config_lock_conflict',
                error: error.message,
            });
            throw lockError;
        }

        logger.error('Failed to update configuration', {
            action: 'config_update_error',
            error: error.message,
            stack: error.stack,
            code: error.code,
        });

        throw error; // Re-throw the original error
    }
}

/**
 * Checks if the admin user has been set up.
 * @returns {boolean} True if admin credentials are configured.
 */
function isAdminSetup() {
    return !!process.env.ADMIN_USERNAME && !!process.env.ADMIN_PASSWORD_HASH;
}

// What the admin UI (or an older version of it) can send instead of a secret it does not know
const SECRET_MARKERS = new Set(['EXISTING_TOKEN', 'EXISTING_PASSWORD', 'stored_key', 'true']);

/**
 * True when a submitted secret is missing, a mask or a marker, so the stored one applies.
 * @param {unknown} value
 * @returns {boolean}
 */
function isSecretPlaceholder(value) {
    if (typeof value !== 'string') return true;
    const trimmed = value.trim();
    return !trimmed || SECRET_MARKERS.has(trimmed) || /^[•●]+$/.test(trimmed);
}

/**
 * The secret the server itself holds for a media server (environment first for RomM).
 * @param {Object} [serverConfig] - Entry from config.mediaServers
 * @returns {string|undefined}
 */
function getStoredSecret(serverConfig) {
    if (!serverConfig) return undefined;
    const fromEnv = name => (name ? process.env[name] : undefined);
    const candidates =
        serverConfig.type === 'romm'
            ? [fromEnv(serverConfig.passwordEnvVar), serverConfig.password]
            : [serverConfig.token, fromEnv(serverConfig.tokenEnvVar)];
    return candidates.find(
        secret =>
            !isSecretPlaceholder(secret) &&
            // Values from example configs
            !(
                serverConfig.type === 'romm' &&
                ['dummy', 'password', 'changeme', 'placeholder'].includes(secret.toLowerCase())
            )
    );
}

/**
 * Pick the submitted secret, or the stored one when nothing real was submitted.
 * @param {unknown} provided - Value from the request body
 * @param {string} [stored] - Secret known to the server
 * @returns {string|undefined}
 */
function resolveSecret(provided, stored) {
    return isSecretPlaceholder(provided) ? stored : String(provided).trim();
}

/**
 * A server address as typed, without http://. https:// stays, because the clients choose https by it.
 * @param {unknown} address
 * @returns {string}
 */
function cleanServerAddress(address) {
    return String(address || '')
        .trim()
        .replace(/^http:\/\//i, '');
}

/**
 * Get server configuration by type with fallback values.
 * Applies request body values with fallback to config.json, then validates credentials.
 * @typedef {Object} ServerRequestBody
 * @property {string} [hostname] - Optional hostname from request
 * @property {string} [host] - Alternative hostname property
 * @property {number} [port] - Optional port from request
 * @property {string} [token] - Optional token from request
 * @property {string} [apiKey] - Alternative token property
 */

/**
 *
 * @param {Object} options - Configuration options
 * @param {Object} options.config - Parsed config.json object
 * @param {string} options.serverType - Server type ('plex', 'jellyfin', etc.)
 * @param {ServerRequestBody} options.requestBody - Request body from Express req.body
 * @returns {{hostname: string, port: number, token: string, serverConfig: Object}} Server configuration with resolved values
 * @throws {Error} If server type not found in config or required values missing
 *
 * @example
 * const { hostname, port, token, serverConfig } = getServerConfig({
 *   config: await readConfig(),
 *   serverType: 'jellyfin',
 *   requestBody: req.body
 * });
 */
function getServerConfig({ config, serverType, requestBody = {} }) {
    // Find server configuration (optional - can use request body only)
    const serverConfig = config.mediaServers?.find(s => s.type === serverType);

    // Extract and sanitize hostname from request body first, then config
    const hostname =
        cleanServerAddress(requestBody.hostname || requestBody.host) ||
        cleanServerAddress(serverConfig?.hostname) ||
        undefined;

    // Extract port from request body first, then config
    let port = requestBody.port;
    if (!port && typeof serverConfig?.port !== 'undefined') {
        port = serverConfig.port;
    }

    // Token/apiKey from the request body first (unless it is a placeholder), then the stored one
    const token = resolveSecret(
        isSecretPlaceholder(requestBody.token) ? requestBody.apiKey : requestBody.token,
        getStoredSecret(serverConfig)
    );

    return {
        hostname,
        port,
        token,
        serverConfig,
    };
}

/**
 * Get an enabled server configuration by type.
 * Returns the first enabled server matching the type.
 *
 * @param {Object} config - Parsed config.json object
 * @param {string} type - Server type ('plex', 'jellyfin', etc.)
 * @returns {Object|null} Server configuration object or null if not found
 *
 * @example
 * const plexConfig = getEnabledServer(config, 'plex');
 * if (plexConfig) {
 *   console.log('Plex server:', plexConfig.name);
 * }
 */
function getEnabledServer(config, type) {
    return (config.mediaServers || []).find(s => s.enabled && s.type === type) || null;
}

/**
 * Get all enabled server configurations, optionally filtered by type.
 *
 * @param {Object} config - Parsed config.json object
 * @param {string} [type] - Optional server type filter ('plex', 'jellyfin', etc.)
 * @returns {Array} Array of enabled server configuration objects
 *
 * @example
 * // Get all enabled servers
 * const allServers = getAllEnabledServers(config);
 *
 * // Get all enabled Plex servers
 * const plexServers = getAllEnabledServers(config, 'plex');
 */
function getAllEnabledServers(config, type = null) {
    const servers = config.mediaServers || [];
    return type
        ? servers.filter(s => s.enabled && s.type === type)
        : servers.filter(s => s.enabled);
}

module.exports = {
    readEnvFile,
    writeEnvFile,
    assertEnvValues,
    restartPM2ForEnvUpdate,
    readConfig,
    writeConfig,
    isAdminSetup,
    isSecretPlaceholder,
    getStoredSecret,
    resolveSecret,
    getServerConfig,
    cleanServerAddress,
    getEnabledServer,
    getAllEnabledServers,
};
