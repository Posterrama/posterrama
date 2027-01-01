/**
 * Film night: an evening at the cinema on the chosen screens. Before the film: what is coming and
 * the trailer. Then what is playing, an intermission while it is paused, and other films afterwards.
 *
 * Only calculations here: what somebody may choose, which step it is at a moment, and what a screen
 * shows in that step. film-night-runner.js keeps the time and tells the screens.
 */

// Shared with the screens, so that both know the same clock. Not type-checked, as a page script
const { wallTime, momentOf } = require(/** @type {string} */ ('../public/display-schedule'));
const deepMerge = require('../utils/deep-merge');
const { isLight } = require('./players');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** In the order of the evening */
const STEPS = ['coming', 'before', 'film', 'paused', 'after', 'night'];

/** What holds until somebody chooses something else. The same as in config.schema.json. */
const DEFAULTS = {
    screens: [],
    time: '20:30',
    coming: true,
    comingMinutes: 30,
    before: true,
    beforeMinutes: 10,
    paused: true,
    after: true,
    night: 'off',
    nightAt: '00:30',
    until: '08:00',
    viewer: '',
    texts: {
        before: 'Tonight',
        film: 'Now Showing',
        paused: 'Intermission',
        after: 'From Our Collection',
    },
    // Scenes and scripts of Home Assistant
    lights: { film: '', paused: '', end: '' },
};

// Small choices that nobody has to make
const WATCHED_AFTER = 10 * MINUTE; // Stopped sooner: that was not the film yet
const AFTER_AT_LEAST = 15 * MINUTE; // The films afterwards, also when it became late
const EARLY = 3 * HOUR; // The chosen film may start this much before the first step
const FORGOTTEN_AFTER = HOUR; // Paused this long at night: everybody went to bed
const NEW_POSTER_MINUTES = 1; // How long a title that is coming stays
const DIMMED = 25; // Percent

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const ZONE_MAX = 60;

/** The settings, completed with what holds without a choice */
function settingsOf(config) {
    const stored = config?.filmNight || {};
    return {
        ...DEFAULTS,
        ...stored,
        screens: Array.isArray(stored.screens) ? stored.screens : [],
        texts: { ...DEFAULTS.texts, ...stored.texts },
        lights: { ...DEFAULTS.lights, ...stored.lights },
    };
}

const isText = (value, max) => typeof value === 'string' && value.length <= max;
const isMinutes = max => value => Number.isInteger(value) && value >= 1 && value <= max;
const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const CHECKS = {
    screens: value =>
        Array.isArray(value) && value.length <= 500 && value.every(id => id && isText(id, 200)),
    time: value => TIME.test(value),
    coming: value => typeof value === 'boolean',
    comingMinutes: isMinutes(180),
    before: value => typeof value === 'boolean',
    beforeMinutes: isMinutes(60),
    paused: value => typeof value === 'boolean',
    after: value => typeof value === 'boolean',
    night: value => ['off', 'dim', 'own'].includes(value),
    nightAt: value => TIME.test(value),
    until: value => TIME.test(value),
    viewer: value => isText(value, 200),
    texts: value =>
        isObject(value) &&
        Object.entries(value).every(
            ([key, text]) => Object.hasOwn(DEFAULTS.texts, key) && isText(text, 60)
        ),
    lights: value =>
        isObject(value) &&
        Object.entries(value).every(
            ([key, id]) =>
                Object.hasOwn(DEFAULTS.lights, key) && isText(id, 255) && (id === '' || isLight(id))
        ),
};
const PROBLEMS = { lights: 'Choose a scene or a script of Home Assistant' };

/**
 * What is wrong with settings that somebody sends, by field
 * @param {any} input - A part of the settings
 * @returns {{field: string, message: string}|null}
 */
function problemIn(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input))
        return { field: '', message: 'The settings of film night are not readable' };
    for (const [field, value] of Object.entries(input)) {
        if (!Object.keys(CHECKS).includes(field))
            return { field, message: `Film night has no setting “${field.slice(0, 40)}”` };
        if (!CHECKS[field](value))
            return { field, message: PROBLEMS[field] || `“${field}” is not right` };
    }
    return null;
}

/** The film somebody chose for tonight, with only what is needed; undefined when it is not one */
function cleanFilm(film) {
    if (film === null || film === undefined) return null;
    if (!isText(film.key, 300) || !film.key || !isText(film.title, 300)) return undefined;
    return { key: film.key, title: film.title, year: Number(film.year) || null };
}

/** What had been playing before a restart, see remember(); without what is not readable */
function cleanSeen(seen) {
    const { film, since, pausedSince, watched, played } = seen || {};
    const isFilm = isText(film?.id, 300) && !!film.id && Number.isFinite(since);
    return {
        // Earlier versions did not write it down
        ...((played === true || (isFilm && film.paused !== true)) && { played: true }),
        ...(isFilm && {
            film: {
                id: film.id,
                title: isText(film.title, 300) ? film.title : '',
                chosen: film.chosen === true,
                paused: film.paused === true,
                position: Number(film.position) || 0,
                length: Number(film.length) || 0,
            },
            since,
            pausedSince: Number.isFinite(pausedSince) ? pausedSince : null,
        }),
        ...(Number.isFinite(watched?.startedAt) &&
            Number.isFinite(watched?.endedAt) && {
                watched: {
                    title: isText(watched.title, 300) ? watched.title : '',
                    startedAt: watched.startedAt,
                    endedAt: watched.endedAt,
                },
            }),
    };
}

/** The name of a time zone when it is one, otherwise 'auto': that of the server */
function cleanZone(zone) {
    if (!zone || !isText(zone, ZONE_MAX)) return 'auto';
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: zone });
        return zone;
    } catch (_) {
        return 'auto';
    }
}

/** The first moment, from `from` on, at which the clock on the wall shows this time */
function nextMoment(time, zone, from) {
    const [hour, minute] = time.split(':').map(Number);
    const midnight = Math.floor(wallTime(from, zone) / DAY) * DAY;
    for (let day = 0; ; day++) {
        const moment = momentOf(midnight + day * DAY + hour * HOUR + minute * MINUTE, zone);
        if (moment >= from) return moment;
    }
}

/** When the film starts: tonight, or tomorrow when that time has been. Just past counts as now. */
const startAt = (time, zone, now) => nextMoment(time, zone, now - 3 * HOUR);

/**
 * The times of an evening by the clock. What is playing can move the steps after the start.
 * @param {ReturnType<typeof settingsOf>} settings
 * @param {{startsAt: number, zone: string}} evening
 */
function timesOf(settings, { startsAt, zone }) {
    const beforeAt = startsAt - (settings.before ? settings.beforeMinutes * MINUTE : 0);
    const comingAt = Math.min(
        beforeAt,
        startsAt - (settings.coming ? settings.comingMinutes * MINUTE : 0)
    );
    let nightAt = nextMoment(settings.nightAt, zone, startsAt);
    // A late film: that time of the night has just been
    if (nightAt - startsAt > 20 * HOUR) nightAt = startsAt + 3 * HOUR;
    return {
        comingAt,
        beforeAt,
        startsAt,
        nightAt,
        endsAt: nextMoment(settings.until, zone, nightAt),
    };
}

const plain = text =>
    String(text || '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '');

/** Whether a playback is the film that was chosen */
function isChosen(session, film) {
    if (!film) return false;
    if (session.ratingKey && String(film.key).split(/[-_]/).pop() === String(session.ratingKey))
        return true;
    return (
        plain(session.title) === plain(film.title) &&
        (!film.year || !session.year || film.year === Number(session.year))
    );
}

/**
 * Which of everything that is playing is the film of the evening
 * @param {any[]} sessions - From the pollers of Plex, Jellyfin and the other players
 * @param {{settings: any, evening: any, now: number, current?: string}} about - current: the id of
 *   the one it was until now
 * @returns {{id: string, title: string, chosen: boolean, paused: boolean, position: number, length: number}|null}
 */
function filmOf(sessions, { settings, evening, now, current }) {
    const { comingAt, startsAt } = timesOf(settings, evening);
    // Too early in the day it is not our film yet
    if (now < comingAt - (evening.film ? EARLY : 0)) return null;
    const people = (sessions || []).filter(
        one =>
            ['movie', 'episode'].includes(one?.type) &&
            (one.ratingKey || one.key) &&
            (!settings.viewer || one.username === settings.viewer)
    );
    const idOf = one => String(one.ratingKey || one.key);
    const chosen = people.find(one => isChosen(one, evening.film));
    // Before the start, another film is somebody else's when it is known what will play
    const others = evening.film && now < startsAt ? [] : people;
    const one = chosen || others.find(other => idOf(other) === current) || others[0];
    if (!one) return null;
    const state = one.playerState || one.state || one.Player?.state;
    return {
        id: idOf(one),
        title: one.grandparentTitle || one.title || '',
        chosen: one === chosen,
        paused: state === 'paused',
        position: Number(one.viewOffset) || 0,
        length: Number(one.duration) || 0,
        ...(one.type === 'episode' && { isEpisode: true }),
    };
}

/**
 * Remember what has been playing
 * @param {{film?: any, since?: number, pausedSince?: number|null, played?: boolean, watched?: {title: string, startedAt: number, endedAt: number}|null}} seen - played:
 *   whether something has really played this evening
 * @param {ReturnType<typeof filmOf>} film - What is playing now
 * @param {{now: number, startsAt: number}} times
 */
function remember(seen, film, { now, startsAt }) {
    const { film: last, since = now, watched = null, played = false } = seen;
    const isPlaying = !!film && !film.paused;
    const isSame = !!last && last.id === film?.id;
    const pausedSince = film?.paused ? (isSame && seen.pausedSince) || now : null;
    const hasBeen =
        last &&
        // Only opened and put on pause: nobody has seen anything of it
        played &&
        !isSame &&
        Math.max(now - since, last.position) >= WATCHED_AFTER &&
        // Something else that ended before the start: the evening goes on by the clock
        (last.chosen || now >= startsAt);
    return {
        film: film || undefined,
        // A film that was ready begins when it plays
        since: isSame && (played || !isPlaying) ? since : now,
        // On pause when the start has been: it has played while we did not look
        played: played || isPlaying || (!!pausedSince && pausedSince >= startsAt),
        pausedSince,
        watched: hasBeen ? { title: last.title, startedAt: since, endedAt: now } : watched,
    };
}

/**
 * For which moment the lights are on after a step: 'film', 'paused' or 'end', or null when nothing
 * was turned on or nobody is there any more.
 * @param {string|null} last - The moment until now
 * @param {string|null} step - The step that it is now
 * @param {any} film - What is playing now
 * @returns {string|null}
 */
function lightsIn(last, step, film) {
    if (step === 'film' || step === 'paused') return step;
    if (last !== 'film' && last !== 'paused') return last;
    // Forgotten on pause, or still playing in the morning: that film is not over
    return film ? null : 'end';
}

/** Opened before the start and put on pause, so that it can begin at once: no intermission */
const isReady = ({ film, played }) => !!film?.paused && !played;

/** When it is time for the night: by the clock, but not right after the film */
const nightFrom = (times, watched) =>
    Math.max(times.nightAt, watched ? watched.endedAt + AFTER_AT_LEAST : 0);

/**
 * The step of the evening at a moment
 * @param {{settings: any, evening: any, seen: any, can: {coming: boolean, before: boolean, playback: boolean}, now: number}} state
 * @returns {string|null} One of STEPS, 'own' while the screens show what they always show, or null
 *   when the evening is over
 */
function stepAt({ settings, evening, seen, can, now }) {
    const times = timesOf(settings, evening);
    if (now >= times.endsAt) return null;
    const isNight = now >= nightFrom(times, seen.watched);
    const { film, pausedSince } = seen;
    const isForgotten = isNight && pausedSince && now - pausedSince >= FORGOTTEN_AFTER;
    // What is playing goes before the clock
    if (film && !isForgotten && !isReady(seen))
        return film.paused && settings.paused ? 'paused' : 'film';
    if (isNight) return settings.night === 'own' ? null : 'night';
    if (seen.watched || (now >= times.startsAt && !can.playback))
        return settings.after ? 'after' : 'own';
    if (settings.before && can.before && now >= times.beforeAt) return 'before';
    return settings.coming && can.coming && now >= times.comingAt ? 'coming' : 'own';
}

/**
 * The whole evening in order, for the overview
 * @param {any} state - As for stepAt, with can.why: { coming, before, film } in codes
 * @returns {Array<{id: string, at: number|null, skipped?: string, now?: boolean, over?: boolean}>}
 */
function overview(state) {
    const { settings, evening, seen, can, now } = state;
    const times = timesOf(settings, evening);
    const step = stepAt(state);
    const { watched } = seen;
    const film = isReady(seen) ? null : seen.film;
    // As far as can be told now: the film knows how long it is
    const rest = film ? film.length - film.position : 0;
    const ends = film ? (rest > 0 ? now + rest : null) : (watched?.endedAt ?? null);
    const skipped = {
        coming: settings.coming ? can.why?.coming : 'off',
        before: settings.before ? can.why?.before : 'off',
        film: can.why?.film,
        paused: settings.paused ? can.why?.film : 'off',
        after: settings.after ? undefined : 'off',
        night: settings.night === 'own' ? 'off' : undefined,
    };
    // Started at once with a film: there was no time for what is coming
    const isAtOnce = settings.before && can.before && evening.madeAt >= times.beforeAt;
    const at = {
        coming: isAtOnce ? null : Math.max(times.comingAt, evening.madeAt),
        before: Math.max(times.beforeAt, evening.madeAt),
        film: film ? seen.since : watched?.startedAt || times.startsAt,
        paused: null,
        after: can.playback ? ends : times.startsAt,
        night: Math.max(times.nightAt, ends ? ends + AFTER_AT_LEAST : 0),
    };
    const place = STEPS.indexOf(step === 'own' && watched ? 'after' : step || 'night');
    return STEPS.map((id, index) => ({
        id,
        at: at[id],
        ...(skipped[id] && { skipped: skipped[id] }),
        ...(id === step && { now: true }),
        // An intermission can always come back, and so can the film
        ...(index < place && !(id === 'film' && step === 'paused') && { over: true }),
    }));
}

/**
 * What a screen shows in a step: goes over its own settings, which stay as they are. Every step
 * has the same keys, so that nothing of the step before stays on the screen.
 * @param {string} step
 * @param {{settings: any, evening: any, film?: {id: string}|null}} state
 * @param {any} own - The settings of this screen, as /get-config gives them
 */
function screenIn(step, { settings, evening, film }, own) {
    const isPlaying = step === 'film' || step === 'paused';
    const isAfter = step === 'after' || step === 'night';
    const cinema = own.cinema || {};
    const effects = cinema.globalEffects || {};
    const isDim = step === 'night' && settings.night === 'dim';
    const overlay = {
        mode: 'cinema',
        cinemaMode: true,
        wallartMode: { enabled: false, gamesOnly: false },
        cinema: {
            titles: step === 'coming' ? 'coming' : 'library',
            pinnedMediaKey: step === 'before' ? evening.film?.key || null : null,
            rotationIntervalMinutes:
                step === 'coming' ? NEW_POSTER_MINUTES : cinema.rotationIntervalMinutes || 5,
            header: {
                enabled: true,
                // A title that is coming has its own text, with the date
                text: step === 'coming' ? 'Coming Soon' : settings.texts[isAfter ? 'after' : step],
                contextHeaders: {
                    enabled: step === 'coming' && !!cinema.header?.contextHeaders?.enabled,
                },
            },
            nowPlaying: {
                enabled: isPlaying,
                only: isPlaying ? film?.id || null : null,
                updateIntervalSeconds: 10,
                intermission: isPlaying && settings.paused,
                intermissionText: settings.texts.paused,
            },
            promotional: { trailer: { enabled: step === 'before' } },
            globalEffects: {
                hideAllUI: false,
                brightness: isDim ? DIMMED : (effects.brightness ?? 100),
            },
        },
    };
    const isDark = step === 'night' && settings.night === 'off';
    return {
        ...deepMerge({}, own, overlay),
        // The screen keeps to these times by itself, also when the server is away in the morning
        displaySchedule: isDark
            ? { enabled: true, on: settings.until, off: settings.nightAt, days: {} }
            : { enabled: false },
        ...(isDark && evening.zone !== 'auto' && { clockTimezone: evening.zone }),
        filmNight: { evening: evening.id, step },
    };
}

/** Whether a screen is the sign at the door */
const isDoor = own => !!own?.cinemaMode && own.cinema?.design === 'door';

/**
 * What the sign at the door shows. It says itself what is going on, from the time the film starts
 * and from what is playing; this gives it both, and the film of tonight.
 * @param {{step: string|null, settings: any, evening: any, seen: any, can: any}|null} state
 * @param {any} own - The settings of this screen
 */
function doorIn(state, own) {
    const { step, settings, evening, seen, can } = state || {};
    if (!evening) return deepMerge({}, own, { cinema: { door: { evening: null } } });
    const isPlaying = step === 'film' || step === 'paused';
    const isOver = !!seen.watched || step === 'night' || (step === 'after' && can.playback);
    const isDark = step === 'night' && settings.night === 'off';
    const isDim = step === 'night' && settings.night === 'dim';
    return {
        ...deepMerge({}, own, {
            cinema: {
                door: {
                    evening:
                        isOver || isPlaying
                            ? null
                            : { startsAt: evening.startsAt, isBlind: !can.playback },
                },
                titles: 'library',
                pinnedMediaKey: (!isOver && !isPlaying && evening.film?.key) || null,
                header: isOver
                    ? {
                          enabled: true,
                          text: settings.texts.after,
                          contextHeaders: { enabled: false },
                      }
                    : {},
                nowPlaying: {
                    enabled: isPlaying,
                    only: isPlaying ? seen.film?.id || null : null,
                    updateIntervalSeconds: 10,
                    intermission: false,
                    intermissionText: settings.texts.paused,
                },
                // Nothing may hang over what it says
                scenes: { teaser: 'never', cast: false },
                promotional: { trailer: { enabled: false } },
                ...(isDim && { globalEffects: { brightness: DIMMED } }),
            },
        }),
        ...(isDark && {
            displaySchedule: { enabled: true, on: settings.until, off: settings.nightAt, days: {} },
            ...(evening.zone !== 'auto' && { clockTimezone: evening.zone }),
        }),
        ...(step !== 'own' && { filmNight: { evening: evening.id, step } }),
    };
}

module.exports = {
    isDoor,
    doorIn,
    STEPS,
    DEFAULTS,
    settingsOf,
    problemIn,
    cleanFilm,
    cleanSeen,
    cleanZone,
    startAt,
    timesOf,
    filmOf,
    remember,
    stepAt,
    lightsIn,
    overview,
    screenIn,
};
