/**
 * Puts a restored config.json or .env into effect in the running server. Without this the old
 * values stay in memory, and the next save in the admin panel writes them over the restored file.
 */

const fsp = require('fs').promises;
const path = require('path');
const dotenv = require('dotenv');
const { PLAYER_SECRETS } = require('./players');

// Read once at startup: ports, and the folders that are watched
const RESTART_CONFIG_KEYS = ['serverPort', 'siteServer', 'localDirectory'];

// Read again on every use, so a new value works immediately. Tokens and passwords of media servers
// have configurable names and are added from the configuration.
const LIVE_ENV_KEYS = [
    'ADMIN_USERNAME',
    'ADMIN_PASSWORD_HASH',
    'ADMIN_2FA_SECRET',
    'API_ACCESS_TOKEN',
    'IMAGE_PROXY_ALLOWED_HOSTS',
    ...PLAYER_SECRETS,
];

// NODE_ENV is managed by PM2, and nothing uses the other one any more
const WITHOUT_EFFECT = ['NODE_ENV', 'TMDB_API_KEY'];

/**
 * @param {object} deps
 * @param {string} deps.rootDir - Folder that holds .env
 * @param {any} deps.config - Config instance
 * @param {{info: Function, warn: Function}} deps.logger
 * @param {() => void} deps.clearCaches - Drops cached responses and media server connections
 * @param {() => void} deps.schedulePlaylistRefresh - Applies the refresh interval
 * @param {() => Promise<any>} deps.refreshPlaylist - Fetches the media again
 * @param {(reason: string) => any} deps.restartMqtt - Reconnects to the MQTT broker
 * @param {() => any} [deps.restartFrontRow] - Reads the licence and the settings of the extras again
 * @param {() => any} deps.reloadDisplays - Tells the displays to load again
 * @returns {(file: string) => Promise<null | (() => Promise<{restartRequired: boolean, restartReasons: string[]}>)>}
 *   Call it before the file is replaced; call the result afterwards. Null for other files.
 */
function createRestorePreparer({
    rootDir,
    config,
    logger,
    clearCaches,
    schedulePlaylistRefresh,
    refreshPlaylist,
    restartMqtt,
    restartFrontRow,
    reloadDisplays,
}) {
    const readEnv = async () => {
        try {
            return dotenv.parse(await fsp.readFile(path.join(rootDir, '.env')));
        } catch (error) {
            if (error.code === 'ENOENT') return {};
            throw error;
        }
    };

    const showNewSettings = () => {
        clearCaches();
        // Fetching can take minutes: the restore does not wait for it
        Promise.resolve(refreshPlaylist()).catch(error =>
            logger.warn('[Restore] Media refresh failed', { error: error?.message })
        );
        reloadDisplays();
    };

    const applyConfig = before => {
        config.reload();
        const changed = key => JSON.stringify(before[key]) !== JSON.stringify(config.config[key]);
        schedulePlaylistRefresh();
        if (changed('mqtt')) restartMqtt('config-restored');
        showNewSettings();
        return RESTART_CONFIG_KEYS.filter(changed);
    };

    const applyEnv = async before => {
        const after = await readEnv();
        const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
            key => before[key] !== after[key] && !WITHOUT_EFFECT.includes(key)
        );
        // Also the keys that need a restart: PM2 passes on the environment of this process
        for (const key of changed) {
            if (after[key] === undefined) delete process.env[key];
            else process.env[key] = after[key];
        }
        const serverKeys = (config.mediaServers || []).flatMap(server => [
            server?.tokenEnvVar,
            server?.passwordEnvVar,
        ]);
        const live = new Set([...LIVE_ENV_KEYS, ...serverKeys]);
        if (changed.some(key => live.has(key))) {
            if (config.mqtt?.broker?.passwordEnvVar) restartMqtt('env-restored');
            showNewSettings();
        }
        return changed.filter(key => !live.has(key));
    };

    return async file => {
        if (file === 'front-row.json')
            return async () => {
                restartFrontRow?.();
                return { restartRequired: false, restartReasons: [] };
            };
        if (file !== 'config.json' && file !== '.env') return null;
        const isEnv = file === '.env';
        const before = isEnv ? await readEnv() : JSON.parse(JSON.stringify(config.config));

        return async () => {
            let restartReasons;
            try {
                restartReasons = isEnv ? await applyEnv(before) : applyConfig(before);
            } catch (error) {
                // The file itself is restored, so a restart does the rest
                logger.warn('[Restore] Could not apply the restored file', {
                    error: error.message,
                });
                restartReasons = [file];
            }
            logger.info('[Restore] Restored file applied', { file, restartReasons });
            return { restartRequired: restartReasons.length > 0, restartReasons };
        };
    };
}

module.exports = { createRestorePreparer, RESTART_CONFIG_KEYS };
