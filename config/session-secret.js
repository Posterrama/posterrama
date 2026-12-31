/**
 * The secret that signs login cookies. Without one in .env, make one and keep it there, so people
 * stay logged in after a restart.
 */

const crypto = require('crypto');
const fs = require('fs');
const dotenv = require('dotenv');
const logger = require('../utils/logger');

/** Replace .env in one step, readable by its owner only */
function replaceEnvFile(envPath, content) {
    let target = envPath;
    let owner = null;
    try {
        target = fs.realpathSync(envPath);
        owner = fs.statSync(target);
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
    }
    const tempFile = `${target}.${process.pid}.tmp`;
    try {
        fs.writeFileSync(tempFile, content, { encoding: 'utf8', mode: 0o600, flush: true });
        // Started as root once: the normal user must still be able to read the file afterwards
        if (owner && process.getuid?.() === 0) fs.chownSync(tempFile, owner.uid, owner.gid);
        fs.renameSync(tempFile, target);
    } catch (error) {
        fs.rmSync(tempFile, { force: true });
        // Fails when the file itself is a container mount, or the folder is not writable
        if (!['EBUSY', 'EXDEV', 'EACCES', 'EPERM'].includes(error.code)) throw error;
        fs.writeFileSync(target, content, 'utf8');
    }
}

/**
 * Make sure process.env.SESSION_SECRET has a value. An existing value is never changed, also not
 * when it is too short: server.js explains that.
 * @param {string} envPath - The .env file to read and to complete
 */
function ensureSessionSecret(envPath) {
    if ((process.env.SESSION_SECRET || '').trim()) return;

    let content = '';
    let readError = null;
    try {
        content = fs.readFileSync(envPath, 'utf8');
    } catch (error) {
        if (error.code !== 'ENOENT') readError = error;
    }

    // An empty variable from outside hides the one in the file
    const stored = (dotenv.parse(content).SESSION_SECRET || '').trim();
    if (stored) {
        process.env.SESSION_SECRET = stored;
        return;
    }

    const secret = crypto.randomBytes(32).toString('hex');
    process.env.SESSION_SECRET = secret;
    try {
        if (readError) throw readError;
        // Keep the place of an empty line: the example file explains the secret above it
        const isSecret = line => /^\s*(export\s+)?SESSION_SECRET\s*[=:]/.test(line);
        const all = content.split(/\r?\n/);
        const place = all.findIndex(isSecret);
        const lines = all.filter((line, index) => index === place || !isSecret(line));
        if (place >= 0) lines[place] = `SESSION_SECRET=${secret}`;
        else
            lines.splice(
                lines[lines.length - 1] === '' ? -1 : lines.length,
                0,
                `SESSION_SECRET=${secret}`
            );
        replaceEnvFile(envPath, lines.join('\n'));
        logger.info('[Config] SESSION_SECRET was missing: made a new one and saved it in .env');
    } catch (error) {
        logger.warn(
            `[Config] Could not save a new SESSION_SECRET in .env, everybody has to log in again after a restart: ${error.message}`
        );
    }
}

module.exports = { ensureSessionSecret };
