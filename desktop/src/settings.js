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
    /** @param {string} file */
    constructor(file) {
        this.file = file;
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
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.values, null, 2));
        fs.renameSync(`${this.file}.tmp`, this.file);
    }
}

module.exports = { Settings };
