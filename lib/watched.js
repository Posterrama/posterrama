/**
 * Remembers which films were watched to the end, for the diary in the app on the phone. Only when
 * the owner asked for it, and never who watched or on what.
 */

const fs = require('fs');
const path = require('path');
const { replaceFileSync } = require('../utils/privateFiles');
const logger = require('../utils/logger');

const DAY = 24 * 60 * 60 * 1000;
const KEEP_FOR = 30 * DAY;
const MOST = 60;
// The titles at the end are not the film
const SEEN_FROM = 0.9;
// A trailer or an extra is no film
const SHORTEST = 30 * 60 * 1000;
// Going back for the last scene is not a second time
const SAME_EVENING = 6 * 60 * 60 * 1000;

/**
 * @param {{file?: string, clock?: () => number}} [options]
 */
function createWatched({ file, clock = Date.now } = {}) {
    const target = file || path.join(require('../config/paths').DATA_DIR, 'cache', 'watched.json');
    /** @type {{remember: boolean, films: any[]}|undefined} */
    let kept;
    /** What plays now, by where it comes from
     * @type {Map<string, Map<string, any>>} */
    const playing = new Map();

    function load() {
        if (kept) return kept;
        kept = { remember: false, films: [] };
        try {
            const stored = JSON.parse(fs.readFileSync(target, 'utf8'));
            kept.remember = stored?.remember === true;
            if (kept.remember && Array.isArray(stored.films))
                kept.films = stored.films.filter(
                    one => typeof one?.title === 'string' && Number.isFinite(one.endedAt)
                );
        } catch (_) {
            // None yet, or damaged: then nobody asked for it
        }
        return kept;
    }
    const recent = () => load().films.filter(one => clock() - one.endedAt < KEEP_FOR);

    function store() {
        const all = load();
        all.films = recent()
            .sort((a, b) => b.endedAt - a.endedAt)
            .slice(0, MOST);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        replaceFileSync(target, JSON.stringify(all));
    }

    function note(source, one) {
        const now = clock();
        const film = {
            source,
            ratingKey: String(one.ratingKey || one.key || ''),
            title: one.title,
            ...(one.year && { year: one.year }),
            minutes: Math.round(one.duration / 60000),
            ...(one.genres?.[0] && { genre: String(one.genres[0]) }),
            endedAt: now,
        };
        const all = load();
        all.films = all.films.filter(
            before =>
                before.title !== film.title ||
                before.year !== film.year ||
                now - before.endedAt > SAME_EVENING
        );
        all.films.unshift(film);
        try {
            store();
        } catch (error) {
            logger.debug('[Watched] The film could not be stored', { error: error?.message });
        }
    }

    /**
     * @param {string} source - Where these come from
     * @param {any[]} sessions - Everything that plays there now
     */
    function look(source, sessions) {
        const before = playing.get(source) || new Map();
        const now = new Map();
        for (const one of sessions) {
            if (one?.type !== 'movie' || !one.title || !(one.duration >= SHORTEST)) continue;
            // A video of a channel, such as on YouTube, is no film
            if (one.isElsewhere) continue;
            now.set([one.ratingKey || one.key, one.playerId, one.sessionKey].join('|'), one);
        }
        playing.set(source, now);
        if (!load().remember) return;
        for (const [id, one] of before)
            if (!now.has(id) && one.viewOffset >= one.duration * SEEN_FROM) note(source, one);
    }

    return {
        look,
        /** @returns {{remember: boolean, films: any[]}} */
        status: () => ({ remember: load().remember, films: recent() }),
        /** Off also forgets what was there */
        remember(isOn) {
            const all = load();
            all.remember = isOn;
            if (!isOn) all.films = [];
            store();
        },
    };
}

let shared;
module.exports = {
    createWatched,
    /** The one of this Posterrama */
    watched: () => (shared ||= createWatched()),
};
