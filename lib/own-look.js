/**
 * The look of one screen, chosen on that screen itself with its remote control. Whoever holds the
 * remote may choose how things look there, and nothing else: no other screen, no other settings of
 * the server, and nothing that tells who is watching what.
 */

const schema = require('../config.schema.json');

const MODES = ['screensaver', 'wallart', 'cinema'];

/** What may be chosen; a name that ends in a dot stands for everything below it */
const OFFERED = [
    'transitionIntervalSeconds',
    'transitionEffect',
    'guessTheFilm',
    'showPoster',
    'showMetadata',
    'showClearLogo',
    'showRottenTomatoes',
    'clockWidget',
    'clockFormat',
    'clockTimezone',
    'displaySchedule.',
    'uiScaling.',
    'displayRotation',
    'screensaverMode.orientation',
    'wallartMode.',
    'cinema.',
];
/** And what of that may not: which mode it is has its own way, and what is playing is private */
const KEPT_BACK = [
    'wallartMode.enabled',
    'cinema.nowPlaying.',
    'cinema.presets.',
    'cinema.header.contextHeaders.priorityOrder',
];
const FROM_PLAYING = [
    'cinema.nowPlaying.enabled',
    'cinema.nowPlaying.takeTurns',
    'cinema.nowPlaying.turnSeconds',
    'cinema.nowPlaying.intermission',
    'cinema.nowPlaying.timelineBorder.',
];
/** Off is for everybody to choose; on only where the owner has it on for the screens */
const PLAYING = 'cinema.nowPlaying.enabled';
const TIMEZONE = 'clockTimezone';
/** Days with other times are chosen in the admin; on a screen every day is the same */
const DAYS = 'displaySchedule.days';
/** Free text could put anything on a screen in public, so only these */
const TEXT_KEYS = [
    'cinema.header.text',
    'cinema.header.contextHeaders.default',
    'cinema.footer.marqueeText',
];
const TEXTS = [
    'Now Playing',
    'Coming Soon',
    'Highly Rated',
    'Late Night Feature',
    'Weekend Matinee',
    'New Arrival',
    '4K Ultra HD',
    'Home Cinema',
    'Feature Presentation',
];
/** How the screen hangs and when it is on are no matter of taste: they stay with the look of the others */
const STAYS = ['displayRotation', 'displaySchedule.'];
const MOST_AT_ONCE = 100;

const isIn = (key, list) =>
    list.some(one => (one.endsWith('.') ? key.startsWith(one) : key === one));
const isOffered = key =>
    typeof key === 'string' &&
    isIn(key, OFFERED) &&
    (!isIn(key, KEPT_BACK) || isIn(key, FROM_PLAYING));

/** What config.schema.json says of a setting */
const ruleOf = key =>
    key.split('.').reduce((rule, part) => {
        const own = rule?.properties;
        return own && Object.hasOwn(own, part) ? own[part] : undefined;
    }, /** @type {any} */ (schema));

const mayPlay = config => config?.cinema?.nowPlaying?.enabled === true;

/** Whether a screen may choose this for this setting */
function isAllowed(key, value, config) {
    if (!isOffered(key)) return false;
    if (key === PLAYING && value === true && !mayPlay(config)) return false;
    if (key === DAYS) return isGroup(value) && !Object.keys(value).length;
    if (key === TIMEZONE) return isTimezone(value);
    const rule = ruleOf(key);
    if (!rule) return false;
    if (rule.enum) return rule.enum.includes(value);
    if (rule.type === 'boolean') return typeof value === 'boolean';
    if (rule.type === 'integer' || rule.type === 'number')
        return (
            Number.isFinite(value) &&
            (rule.type === 'number' || Number.isInteger(value)) &&
            value >= (rule.minimum ?? -Infinity) &&
            value <= (rule.maximum ?? Infinity)
        );
    if (rule.type === 'array') {
        const known = rule.items?.enum;
        return (
            !!known &&
            Array.isArray(value) &&
            value.length > 0 &&
            new Set(value).size === value.length &&
            value.every(one => known.includes(one))
        );
    }
    if (rule.type !== 'string' || typeof value !== 'string') return false;
    if (/color$/i.test(key)) return /^#[0-9a-f]{6}$/i.test(value);
    return rule.pattern ? new RegExp(rule.pattern).test(value) : isText(key, value);
}
const isText = (key, value) => TEXT_KEYS.includes(key) && TEXTS.includes(value);

function isTimezone(value) {
    if (typeof value !== 'string' || value.length > 60) return false;
    try {
        return value === 'auto' || !!new Intl.DateTimeFormat('en', { timeZone: value });
    } catch (_) {
        return false;
    }
}

/** Every setting that a screen may choose, for its menu */
const KEYS = (function keysOf(/** @type {any} */ rule, path) {
    return Object.entries(rule.properties || {}).flatMap(([name, one]) => {
        const key = path + name;
        if (key === DAYS || key === TIMEZONE) return [key];
        if (one.properties) return keysOf(one, `${key}.`);
        const isKnown =
            one.enum ||
            one.items?.enum ||
            one.pattern ||
            ['boolean', 'integer', 'number'].includes(one.type) ||
            /color$/i.test(key);
        return isOffered(key) && (isKnown || TEXT_KEYS.includes(key)) ? [key] : [];
    });
})(schema, '');

/** The names of what can be chosen on the screens of this server */
const keysFor = config => (mayPlay(config) ? KEYS : KEYS.filter(key => key !== PLAYING));

/** @returns {string|null} The first thing that is wrong with what a screen sends */
function problemIn({ set = {}, mode, reset = false }, config) {
    if (!set || typeof set !== 'object' || Array.isArray(set)) return 'set';
    const chosen = Object.entries(set);
    if (chosen.length > MOST_AT_ONCE) return 'set';
    if (mode !== undefined && !MODES.includes(mode)) return 'mode';
    if (typeof reset !== 'boolean') return 'reset';
    return chosen.find(([key, value]) => !isAllowed(key, value, config))?.[0].slice(0, 80) ?? null;
}

const isGroup = value => !!value && typeof value === 'object' && !Array.isArray(value);

/** Everything a screen may choose taken out, so that it looks like the others again */
function without(settings, path = '') {
    const rest = {};
    for (const [name, value] of Object.entries(settings)) {
        const key = path + name;
        if (isGroup(value) && key !== DAYS) {
            const inside = without(value, `${key}.`);
            if (Object.keys(inside).length) rest[name] = inside;
        } else if (!isOffered(key) || isIn(key, STAYS)) rest[name] = value;
    }
    return rest;
}

/** The settings of a screen after a choice on it. What it had stays as it was. */
function changed(stored, { set = {}, mode, reset = false }) {
    let next = structuredClone(isGroup(stored) ? stored : {});
    if (reset) {
        next = without(next);
        delete next.mode;
        delete next.cinemaMode;
        if (next.wallartMode) delete next.wallartMode.enabled;
        if (next.wallartMode && !Object.keys(next.wallartMode).length) delete next.wallartMode;
    }
    for (const [key, value] of Object.entries(set)) {
        const parts = key.split('.');
        const last = parts.pop();
        let at = next;
        for (const part of parts) at = at[part] = isGroup(at[part]) ? at[part] : {};
        at[last] = value;
    }
    if (mode) {
        next.mode = mode;
        next.cinemaMode = mode === 'cinema';
        next.wallartMode = { ...next.wallartMode, enabled: mode === 'wallart' };
    }
    return next;
}

/** Whether a screen differs from the others in something that can be chosen on it */
const isOwn = stored =>
    isGroup(stored) &&
    (stored.cinemaMode !== undefined ||
        JSON.stringify(without(stored)) !== JSON.stringify(withoutEmpty(stored)));
const withoutEmpty = settings =>
    Object.fromEntries(
        Object.entries(settings)
            .map(([name, value]) => [name, isGroup(value) ? withoutEmpty(value) : value])
            .filter(([, value]) => !isGroup(value) || Object.keys(value).length)
    );

/** What the server has something to show for */
const sourcesOf = config => {
    const on = (config?.mediaServers || []).filter(one => one.enabled);
    return {
        romm: on.some(one => one.type === 'romm' && one.url),
        music: on.some(one => one.type === 'plex' && one.musicLibraryNames?.length),
        youtube: !!config?.comingSoon?.enabled || on.some(one => one.type === 'jellyfin'),
    };
};

/** The owner of the server can turn it off, for a screen in public */
const isOn = config => config?.screenMenu?.enabled !== false;

module.exports = { TEXTS, KEYS, keysFor, isAllowed, problemIn, changed, isOwn, sourcesOf, isOn };
