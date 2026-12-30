/**
 * Remembers the screens that were deleted while the MQTT broker was away or MQTT was off, so that
 * Home Assistant is told at the next connection. Without that their entities stay there forever.
 */

const fs = require('fs');
const path = require('path');
const { replaceFileSync } = require('../utils/privateFiles');
const logger = require('../utils/logger');

const MOST = 500;

/**
 * @param {string} [file] - Without one only this process remembers them
 */
function createGoneScreens(file) {
    /** @type {Set<string>|undefined} */
    let ids;

    function load() {
        if (ids) return ids;
        ids = new Set();
        if (!file) return ids;
        try {
            for (const id of JSON.parse(fs.readFileSync(file, 'utf8')))
                if (typeof id === 'string') ids.add(id);
        } catch (_) {
            // None yet, or damaged
        }
        return ids;
    }

    function store() {
        if (!file) return;
        try {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            replaceFileSync(file, JSON.stringify([...load()].slice(-MOST)));
        } catch (error) {
            logger.warn('[MQTT] Deleted screens could not be remembered', {
                error: error?.message,
            });
        }
    }

    return {
        list: () => [...load()],
        add(id) {
            if (!id || load().has(id)) return;
            load().add(id);
            store();
        },
        remove(id) {
            if (load().delete(id)) store();
        },
    };
}

module.exports = { createGoneScreens };
