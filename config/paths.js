/**
 * Where Posterrama keeps what belongs to its user: settings, screens, sessions, media, backups,
 * caches and logs. That is the folder of the app itself, unless POSTERRAMA_DATA_DIR names another
 * one, such as the volume of a container. It has to be a real environment variable: .env is one of
 * the files in that folder.
 *
 * Loaded before everything else, so it only uses what is part of Node.js.
 */
const fs = require('fs');
const path = require('path');

const APP_DIR = path.join(__dirname, '..');

const chosen = String(process.env.POSTERRAMA_DATA_DIR || '').trim();
const DATA_DIR = chosen ? path.resolve(chosen) : APP_DIR;
// Processes started from here find the same folder, wherever they run
if (chosen) process.env.POSTERRAMA_DATA_DIR = DATA_DIR;

/** Whether this runs in the container image, where an update is a new image */
const IN_CONTAINER = process.env.POSTERRAMA_IN_CONTAINER === 'true';

/** Whether the program for macOS or Windows started this: that updates as a whole, see desktop/ */
const IN_PROGRAM = process.env.POSTERRAMA_IN_PROGRAM === 'true';

/**
 * For the server: works in the folder, so that relative paths end up there wherever it is started
 * from. A chosen folder is made first.
 */
function useDataDir() {
    if (!chosen) return process.chdir(DATA_DIR);
    try {
        fs.mkdirSync(DATA_DIR, { recursive: true });
        fs.accessSync(DATA_DIR, fs.constants.W_OK);
        process.chdir(DATA_DIR);
    } catch (error) {
        console.error(
            `Posterrama cannot write in ${DATA_DIR}, the folder of POSTERRAMA_DATA_DIR: ${error.message}\n` +
                `Give it to the user that runs Posterrama${process.getuid ? ` (id ${process.getuid()})` : ''}.`
        );
        process.exit(1);
    }
}

module.exports = {
    APP_DIR,
    DATA_DIR,
    CONFIG_FILE: path.join(DATA_DIR, 'config.json'),
    ENV_FILE: path.join(DATA_DIR, '.env'),
    IN_CONTAINER,
    IN_PROGRAM,
    useDataDir,
};
