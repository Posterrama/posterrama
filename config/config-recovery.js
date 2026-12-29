/**
 * Getting back to work with a config.json that cannot be read, for example after a power cut or a
 * full disk: keep the damaged file under another name and continue with the newest good backup.
 */

const fs = require('fs');
const path = require('path');
const logger = require('../utils/logger');
const { replaceFileSync, FILE_MODE } = require('../utils/privateFiles');

/** @type {{recoveredAt: string, restoredFrom: string, backupDate: string, damagedFile: string|null}|null} */
let notice = null;

/**
 * Read a config file.
 * @returns {object} Its content
 * @throws {Error} With `damaged: true` when the file is there but does not hold settings
 */
function parseConfig(text) {
    try {
        const config = JSON.parse(text);
        if (config && typeof config === 'object' && !Array.isArray(config)) return config;
    } catch (error) {
        throw Object.assign(error, { damaged: true });
    }
    throw Object.assign(new Error('config.json does not contain settings'), { damaged: true });
}

function listBackups(configPath) {
    // Only for tests, see utils/configBackup.js
    const root = process.env.POSTERRAMA_BACKUP_ROOT
        ? path.resolve(process.env.POSTERRAMA_BACKUP_ROOT)
        : path.dirname(configPath);
    const folder = path.join(root, 'backups', 'config');
    const found = file => {
        try {
            return [{ file, time: fs.statSync(file).mtimeMs }];
        } catch (_) {
            return [];
        }
    };
    let ids = [];
    try {
        ids = fs.readdirSync(folder);
    } catch (_) {
        // no backups were ever made
    }
    // The first one holds the settings from before the last change, so it is always the most recent
    return [
        ...found(`${configPath}.backup`),
        ...ids
            .flatMap(id => found(path.join(folder, id, 'config.json')))
            .sort((a, b) => b.time - a.time),
    ];
}

/** Settings from a backup, or null when Posterrama would not start with them */
function readUsable(file) {
    try {
        const config = parseConfig(fs.readFileSync(file, 'utf8'));
        if (!Object.keys(config).length) return null;
        const { checkConfigRanges } = require('./range-validation');
        const { errors, startupErrors } = checkConfigRanges(config, null);
        return errors.length || startupErrors.length ? null : config;
    } catch (_) {
        return null;
    }
}

function keepDamagedFile(configPath) {
    const pad = n => String(n).padStart(2, '0');
    const d = new Date();
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    const target = `${configPath}.damaged-${stamp}`;
    try {
        // A copy: when we are killed now, the next start must not take this for a new installation
        fs.copyFileSync(configPath, target);
        fs.chmodSync(target, FILE_MODE);
    } catch (error) {
        logger.warn(`[Config] Could not keep a copy of the damaged config.json: ${error.message}`);
        if (!fs.existsSync(target)) return null;
    }
    return path.basename(target);
}

/**
 * Put the newest good backup in the place of a damaged config.json.
 * @param {string} configPath - Absolute path of config.json
 * @param {Error} reason - Why it could not be read
 * @returns {object|null} The restored settings, or null without a usable backup (nothing changed)
 */
function recoverConfig(configPath, reason) {
    for (const { file, time } of listBackups(configPath)) {
        const config = readUsable(file);
        if (!config) continue;

        const damagedFile = keepDamagedFile(configPath);
        replaceFileSync(configPath, JSON.stringify(config, null, 2));
        notice = {
            recoveredAt: new Date().toISOString(),
            restoredFrom: path.relative(path.dirname(configPath), file),
            backupDate: new Date(time).toISOString(),
            damagedFile,
        };
        logger.error(
            `[Config] config.json was damaged (${reason.message}). Restored the settings from ${notice.restoredFrom}, saved ${notice.backupDate}. ` +
                (damagedFile ? `The damaged file is kept as ${damagedFile}.` : ''),
            notice
        );
        return config;
    }
    return null;
}

/** What was restored since this server started, for the admin; null when nothing was. */
function getRecoveryNotice() {
    return notice;
}

module.exports = { parseConfig, recoverConfig, getRecoveryNotice };
