/** What was chosen in the menu of the program. The server has its own settings. */
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
    /** The admin has been opened for the first time */
    welcomed: false,
    /** Where the window of the admin was: { x, y, width, height, full } */
    window: null,
    keepAwake: true,
    /** Displays with posters: { id, label } */
    posters: [],
    /** The port of the last time when that was not the one of the settings, or else 0 */
    awayOn: 0,
};

class Settings {
    /**
     * @param {string} file
     * @param {(error: Error) => void} [onLost] - A choice counts, but could not be kept
     */
    constructor(file, onLost = () => {}) {
        this.file = file;
        this.onLost = onLost;
        let saved = {};
        try {
            saved = JSON.parse(fs.readFileSync(file, 'utf8')) || {};
        } catch (_) {
            // None yet, or damaged: these choices are quickly made again
        }
        this.values = { ...DEFAULTS, ...saved };
        if (!Array.isArray(this.values.posters)) this.values.posters = [];
    }

    get(key) {
        return this.values[key];
    }

    set(key, value) {
        this.values[key] = value;
        try {
            fs.mkdirSync(path.dirname(this.file), { recursive: true });
            fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.values, null, 2), {
                flush: true,
            });
            fs.renameSync(`${this.file}.tmp`, this.file);
        } catch (error) {
            this.onLost(/** @type {Error} */ (error));
        }
    }
}

module.exports = { Settings };
