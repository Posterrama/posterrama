/**
 * Files that only Posterrama itself should read: settings, displays, profiles, sessions. They hold
 * tokens, passwords and secrets.
 *
 * Changing permissions is always best effort: Windows has none, and a file or folder mounted into a
 * container may belong to somebody else.
 */

const fs = require('fs');
const path = require('path');

const FILE_MODE = 0o600;
const FOLDER_MODE = 0o700;

// The file is a container mount of its own, or its folder cannot be written to
const NOT_REPLACEABLE = ['EBUSY', 'EXDEV', 'EACCES', 'EPERM'];

const PRIVATE_FILE =
    /^(config\.json|devices(\.[\w-]+)*\.json|profiles\.json|front-row\.json|device-presets\.json|\.env)(\.backup|\.damaged-[\w-]+)?$/;

// What our own writers leave behind when they are killed halfway
const LEFTOVER =
    /^\.?(config\.json|devices(\.[\w-]+)*\.json|profiles\.json|front-row\.json|\.env(\.backup)?)\.(tmp\.\d+\.\w+|\d+\.tmp|\d+\.\d+\.tmp)$/;

const UPDATE_BACKUP = /^posterrama-backup-/;

function restrictSync(target, mode) {
    try {
        if ((fs.statSync(target).mode & 0o777) !== mode) fs.chmodSync(target, mode);
    } catch (_) {
        // best effort
    }
}

/** Let only the owner read and write a file. Never fails. */
async function restrictFile(file) {
    try {
        await fs.promises.chmod(file, FILE_MODE);
    } catch (_) {
        // best effort
    }
}

/** Replace a file in one step, so a crash or a full disk never leaves half of it. */
function replaceFileSync(file, content) {
    let target = file;
    try {
        target = fs.realpathSync(file);
    } catch (_) {
        // new file
    }
    const tempFile = `${target}.${process.pid}.${Date.now()}.tmp`;
    try {
        fs.writeFileSync(tempFile, content, { encoding: 'utf8', mode: FILE_MODE, flush: true });
        fs.renameSync(tempFile, target);
    } catch (error) {
        fs.rmSync(tempFile, { force: true });
        if (!NOT_REPLACEABLE.includes(error.code)) throw error;
        fs.writeFileSync(target, content, 'utf8');
        restrictSync(target, FILE_MODE);
    }
}

const list = folder => {
    try {
        return fs.readdirSync(folder, { withFileTypes: true });
    } catch (_) {
        return [];
    }
};

/**
 * Once at startup: older versions left these files readable for everybody on the machine.
 * @param {string} rootDir - Folder with config.json
 * @param {Object} [options]
 * @param {string} [options.sessionsDir] - Folder with the login sessions
 * @param {string} [options.updateBackupsDir] - Folder with the backups of the updater
 * @param {string[]} [options.files] - Other private files, outside rootDir
 */
function protectPrivateFiles(
    rootDir,
    {
        sessionsDir = path.join(rootDir, 'sessions'),
        updateBackupsDir = path.join(rootDir, 'backups'),
        files = [],
    } = {}
) {
    for (const file of files) restrictSync(file, FILE_MODE);
    for (const entry of list(rootDir)) {
        if (entry.isFile() && PRIVATE_FILE.test(entry.name)) {
            restrictSync(path.join(rootDir, entry.name), FILE_MODE);
        }
    }
    const backupsDir = path.join(rootDir, 'backups', 'config');
    for (const backup of list(backupsDir)) {
        if (!backup.isDirectory()) continue;
        for (const entry of list(path.join(backupsDir, backup.name))) {
            if (entry.isFile() && PRIVATE_FILE.test(entry.name)) {
                restrictSync(path.join(backupsDir, backup.name, entry.name), FILE_MODE);
            }
        }
    }
    // A backup of the updater holds everything, also in folders of older versions
    for (const backup of list(updateBackupsDir))
        if (backup.isDirectory() && UPDATE_BACKUP.test(backup.name))
            restrictSync(path.join(updateBackupsDir, backup.name), FOLDER_MODE);
    if (!fs.existsSync(sessionsDir)) return;
    restrictSync(sessionsDir, FOLDER_MODE);
    for (const entry of list(sessionsDir)) {
        if (entry.isFile() && entry.name.endsWith('.json')) {
            restrictSync(path.join(sessionsDir, entry.name), FILE_MODE);
        }
    }
}

/**
 * Remove half-written files of a process that was killed. Only files from before this process
 * started, so nothing that is being written right now.
 * @returns {string[]} Names of the removed files
 */
function removeLeftovers(rootDir) {
    const startedAt = Date.now() - process.uptime() * 1000;
    return list(rootDir)
        .filter(entry => entry.isFile() && LEFTOVER.test(entry.name))
        .map(entry => entry.name)
        .filter(name => {
            const file = path.join(rootDir, name);
            try {
                if (fs.statSync(file).mtimeMs >= startedAt) return false;
                fs.unlinkSync(file);
                return true;
            } catch (_) {
                return false;
            }
        });
}

module.exports = {
    FILE_MODE,
    FOLDER_MODE,
    replaceFileSync,
    restrictFile,
    protectPrivateFiles,
    removeLeftovers,
};
