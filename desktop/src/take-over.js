/**
 * Takes over the settings of another Posterrama with the backups of the server itself: the files
 * become a backup in the data folder, and that backup is put back. What was there before stays as a
 * backup too.
 *
 * Runs as a process of its own, while the server is stopped:
 *   take-over.js <folder of the server> <chosen folder>
 */
const fs = require('fs');
const path = require('path');

const RESULT = 'TAKE-OVER:';
const BACKUP = /^\d{8}-\d{6}/;

const isFile = file => fs.statSync(file, { throwIfNoEntry: false })?.isFile() || false;
const isFolder = dir => fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() || false;

/**
 * People choose the backup, the folder with all backups, or the whole folder of Posterrama
 * @param {string} chosen
 * @returns {string|null} The folder that has the files
 */
function findSource(chosen) {
    // Data is of this program, posterrama-data of the example for Docker
    for (const inside of ['', 'Data', 'data', 'posterrama-data'])
        if (isFile(path.join(chosen, inside, 'config.json'))) return path.join(chosen, inside);
    for (const inside of ['', 'config', 'backups/config']) {
        const dir = path.join(chosen, inside);
        if (!isFolder(dir)) continue;
        const newest = fs
            .readdirSync(dir)
            .filter(name => BACKUP.test(name) && isFile(path.join(dir, name, 'config.json')))
            .sort()
            .pop();
        if (newest) return path.join(dir, newest);
    }
    return null;
}

const stamp = (date = new Date()) => {
    const [day, time] = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
        .toISOString()
        .split('T');
    return `${day.replace(/-/g, '')}-${time.slice(0, 8).replace(/:/g, '')}`;
};

/**
 * @param {string} serverDir
 * @param {string} chosen
 * @returns {Promise<string[]>} The files that were taken over
 */
async function takeOver(serverDir, chosen) {
    const source = findSource(chosen);
    if (!source)
        throw new Error(
            'There are no settings of Posterrama in that folder. Choose the folder of Posterrama itself, or one of its backups.'
        );
    const { DATA_DIR } = require(path.join(serverDir, 'config/paths'));
    if (path.resolve(source) === path.resolve(DATA_DIR))
        throw new Error('That is the folder this program uses already.');
    const backups = require(path.join(serverDir, 'utils/configBackup'));

    const id = stamp();
    const target = path.join(DATA_DIR, 'backups', 'config', id);
    const names = backups.FILE_WHITELIST.filter(name => isFile(path.join(source, name)));
    fs.mkdirSync(target, { recursive: true });
    for (const name of names) {
        fs.copyFileSync(path.join(source, name), path.join(target, name));
        // Secrets are in here
        fs.chmodSync(path.join(target, name), 0o600);
    }
    await backups.updateBackupMetadata(id, { label: 'Taken over from another Posterrama' });
    // config.json is the first one, and is refused when it is damaged: then nothing has changed yet
    for (const name of names) await backups.restoreFile(id, name);
    return names;
}

module.exports = { RESULT, findSource, takeOver };

if (require.main === module) {
    const [serverDir, chosen] = process.argv.slice(2);
    takeOver(serverDir, chosen).then(
        files => {
            console.log(`${RESULT}${JSON.stringify({ files })}`);
            process.exit(0);
        },
        error => {
            console.log(`${RESULT}${JSON.stringify({ error: error.message })}`);
            process.exit(1);
        }
    );
}
