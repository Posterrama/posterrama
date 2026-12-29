/**
 * Remembers the players that showed something lately, so that one can be chosen by its name while it
 * is off. Kept in the cache folder: a chosen player has its name in the settings.
 */

const fs = require('fs');
const path = require('path');
const { replaceFileSync } = require('../utils/privateFiles');
const logger = require('../utils/logger');

const DAY = 24 * 60 * 60 * 1000;
const KEEP_FOR = 90 * DAY;
const MOST = 100;

/**
 * @param {{file?: string, clock?: () => number}} [options]
 */
function createSeenPlayers({ file, clock = Date.now } = {}) {
    const target = file || path.join(require('../config/paths').DATA_DIR, 'cache', 'players.json');
    /** @type {Map<string, {id: string, name: string, source: string, detail?: string, seen: number}>} */
    let players;

    function load() {
        if (players) return players;
        players = new Map();
        try {
            for (const one of JSON.parse(fs.readFileSync(target, 'utf8')))
                if (typeof one?.id === 'string' && typeof one.name === 'string')
                    players.set(one.id, one);
        } catch (_) {
            // None yet, or damaged: they come by again
        }
        return players;
    }

    /**
     * @param {Array<{id: string|null, name: string, source: string, detail?: string}>} list
     */
    function note(list) {
        const all = load();
        const now = clock();
        let isNew = false;
        for (const { id, name, source, detail } of list) {
            if (!id || !name) continue;
            const before = all.get(id);
            // The day is enough: not a write to the disk for every look
            if (before?.name === name && before.detail === detail && now - before.seen < DAY)
                continue;
            all.set(id, { id, name, source, ...(detail && { detail }), seen: now });
            isNew = true;
        }
        if (!isNew) return;
        const recent = [...all.values()]
            .filter(one => now - one.seen < KEEP_FOR)
            .sort((a, b) => b.seen - a.seen)
            .slice(0, MOST);
        players = new Map(recent.map(one => [one.id, one]));
        try {
            fs.mkdirSync(path.dirname(target), { recursive: true });
            replaceFileSync(target, JSON.stringify(recent));
        } catch (error) {
            logger.debug('[Now playing] The players could not be stored', {
                error: error?.message,
            });
        }
    }

    const list = () => [...load().values()].filter(one => clock() - one.seen < KEEP_FOR);

    return { note, list };
}

module.exports = { createSeenPlayers };
