/**
 * Runs film night: looks every few seconds which step it is (see film-night.js) and tells the
 * screens. What they show goes over their own settings in the answer of /get-config, so there is
 * nothing to put back: without an evening they simply get their own settings again.
 */

const { randomUUID } = require('crypto');
const logger = require('../utils/logger');
const { comingSoonSources } = require('./coming-soon');
const { chosenPlayers, playerServers } = require('./players');
const {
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
    isDoor,
    doorIn,
} = require('./film-night');

const LOOK_EVERY_MS = 2000;
const MINUTE = 60 * 1000;
// After a restart the media server may not have answered yet, or be starting too
const SETTLE_MS = 2 * MINUTE;
/**
 * A film that is gone long before its end is often back at once: its server was away for a moment.
 * And after an episode comes the next one.
 */
const LIGHTS_WAIT_MS = MINUTE;
const isOver = ({ position, length, isEpisode }) =>
    !isEpisode && length > 0 && position >= length * 0.9;
/** Home Assistant may just be starting */
const LIGHTS_AGAIN_MS = 30 * 1000;

/** What somebody chose that cannot be; the route answers with it */
class FilmNightError extends Error {
    constructor(message, field) {
        super(message);
        this.field = field;
    }
}

let running = null;
/** The film night of this server, or null before it is there */
const filmNight = () => running;

/**
 * @param {Object} deps
 * @param {any} deps.config - Application configuration
 * @param {(part: Object) => Promise<void>} deps.save - Changes a part of config.filmNight
 * @param {() => any[]} deps.getSessions - What is playing on the media servers now
 * @param {() => any[]|null} deps.getTitles - The playlist, null while it is still being made
 * @param {{isConnected: Function, sendToDevice: Function, sendCommand: Function}} deps.wsHub
 * @param {() => void} deps.forgetAnswers - Drops kept answers of /get-config
 * @param {(id: string) => Promise<void>} [deps.turnOn] - Turns on a scene or script of Home Assistant
 * @param {() => number} [deps.clock]
 */
function createFilmNight({
    config,
    save,
    getSessions,
    getTitles,
    wsHub,
    forgetAnswers,
    turnOn = async () => {},
    clock = Date.now,
}) {
    /** @type {{id: string, madeAt: number, startsAt: number, zone: string, film: any, begun: boolean, seen?: any, lit?: string|null}|null} */
    let evening = null;
    let step = null; // The step the screens are in; null without an evening
    let seen = {}; // What has been playing, see remember()
    let lightsAt = 0; // Until then the lights wait for a film that is gone
    let settledAt = 0; // Until then, after a restart, nothing playing says nothing
    let ended = null; // Why the last evening is over, for the admin
    let timer = null;
    const doors = new Set(); // The screens that are the sign at the door

    const settings = () => settingsOf(config);

    /** What is possible with what is connected. `why` has a code for what is not. */
    function possible() {
        const titles = getTitles();
        const why = {};
        if (!comingSoonSources(config).length) why.coming = 'no-calendar';
        else if (titles && !titles.some(title => title?.comingSoon)) why.coming = 'no-titles';
        if (evening && !evening.film) why.before = 'no-film';
        const reports =
            (config.mediaServers || []).some(
                one => one?.enabled && ['plex', 'jellyfin', 'emby'].includes(one.type)
            ) || playerServers(config).length > 0;
        if (!reports) why.film = 'no-playback';
        return {
            coming: !why.coming,
            before: !!evening?.film,
            playback: reports,
            trailer: !titles || titles.some(one => one?.youtubeTrailerId || one?.trailerUrl),
            why,
        };
    }

    const state = () => ({ settings: settings(), evening, seen, can: possible(), now: clock() });

    /** The screens look at their settings again. One that is not connected does so by itself soon. */
    function tell(ids, { wake = false } = {}) {
        forgetAnswers();
        for (const id of new Set(ids)) {
            if (!wsHub.isConnected(id)) continue;
            // A screen that somebody turned off comes on for the evening
            if (wake) wsHub.sendCommand(id, { type: 'power.on', payload: {} });
            wsHub.sendToDevice(id, { kind: 'config-updated', payload: {} });
        }
    }

    const keep = part =>
        save(part).catch(error =>
            logger.warn('[Film night] The evening could not be stored', { error: error?.message })
        );

    /**
     * The lights go along with the step. The evening keeps for which moment they are on, so that a
     * restart does not turn them on again.
     */
    function light(next, film) {
        const last = evening.lit || null;
        const lit = lightsIn(last, next, film);
        if (lit === last) return;
        evening = { ...evening, lit };
        const scene = lit && settings().lights[lit];
        if (!scene) return;
        const { id } = evening;
        const turn = isLast =>
            turnOn(scene).catch(error => {
                logger.warn('[Film night] The lights did not go along', {
                    scene,
                    error: error?.message,
                });
                if (isLast) return;
                setTimeout(() => {
                    // Not when it is another moment by now
                    if (evening?.id === id && evening.lit === lit) turn(true);
                }, LIGHTS_AGAIN_MS).unref?.();
            });
        turn(false);
    }

    function finish(reason) {
        const id = evening?.id;
        // Nobody waits for the end of the film any more
        if (evening && reason === 'stopped') light(null, null);
        const showed = step && step !== 'own';
        clearInterval(timer);
        timer = null;
        evening = null;
        step = null;
        seen = {};
        ended = { reason, at: clock() };
        tell(showed ? [...settings().screens, ...doors] : [...doors]);
        logger.info('[Film night] The evening is over', { id, reason });
        return keep({ evening: null });
    }

    /** Which step is it now? Tells the screens when that changed. */
    function look() {
        if (!evening) return;
        const playing = filmOf(getSessions(), {
            settings: settings(),
            evening,
            now: clock(),
            current: seen.film?.id,
        });
        const before = seen.film?.id;
        if (playing) settledAt = 0;
        const film = playing || (clock() < settledAt && seen.film) || null;
        if (film) lightsAt = 0;
        else if (seen.film && !isOver(seen.film)) lightsAt = clock() + LIGHTS_WAIT_MS;
        seen = remember(seen, film, { now: clock(), startsAt: evening.startsAt });
        const next = stepAt(state());
        const { lit } = evening;
        // Another evening was planned during the film: its lights stay until it is over
        const isStillOn =
            lit &&
            next === 'own' &&
            filmOf(getSessions(), {
                settings: settings(),
                evening: { ...evening, film: null, startsAt: clock() },
                now: clock(),
            });
        if (next === null || (clock() >= lightsAt && !isStillOn)) light(next, film);
        if (next === null) return void finish('over');
        if (next === step && (before === film?.id || next === 'own')) {
            // The lights came later than their step: a restart has to know that
            if (evening.lit !== lit) keep({ evening: { ...evening, seen } });
            return;
        }
        const wake = next !== 'own' && !evening.begun;
        logger.info('[Film night] Next step', { from: step, to: next });
        step = next;
        tell(settings().screens, { wake });
        tell([...doors].filter(id => !settings().screens.includes(id)));
        // With what a restart needs to go on from here
        if (evening.begun || wake) {
            evening = { ...evening, begun: true, seen };
            keep({ evening });
        }
    }

    function go(before = {}) {
        step = 'own';
        seen = before;
        ended = null;
        clearInterval(timer);
        timer = setInterval(() => {
            try {
                look();
            } catch (error) {
                logger.error('[Film night] Could not look which step it is', {
                    error: error?.message,
                });
            }
        }, LOOK_EVERY_MS);
        timer.unref?.();
        look();
    }

    /** After a start of the server the evening goes on, also in the middle */
    function resume() {
        const stored = config.filmNight?.evening;
        if (!stored || !Number.isFinite(stored.startsAt)) return;
        evening = {
            id: String(stored.id || randomUUID()),
            madeAt: Number(stored.madeAt) || 0,
            startsAt: stored.startsAt,
            zone: cleanZone(stored.zone),
            film: cleanFilm(stored.film) || null,
            begun: stored.begun === true,
            lit: Object.hasOwn(settings().lights, String(stored.lit)) ? stored.lit : null,
        };
        if (clock() >= timesOf(settings(), evening).endsAt)
            return void finish(evening.begun ? 'over' : 'missed');
        const before = evening.begun ? cleanSeen(stored.seen) : {};
        settledAt = before.film ? clock() + SETTLE_MS : 0;
        go(before);
    }

    /**
     * Plan an evening, or start it now. Takes the place of the one there was.
     * @param {{now?: boolean, time?: string, zone?: string, film?: any}} wish - Without a time the
     *   film starts in a few minutes
     */
    async function start({ now, time, zone, film } = {}) {
        const all = settings();
        if (!all.screens.length && !doors.size)
            throw new FilmNightError('Choose a screen first', 'screens');
        if (!now && time !== undefined && problemIn({ time }))
            throw new FilmNightError('Fill in a time, such as 20:30', 'time');
        const chosen = cleanFilm(film);
        if (chosen === undefined) throw new FilmNightError('This film is not known', 'film');
        const place = cleanZone(
            zone || (config.clockTimezone === 'auto' ? '' : config.clockTimezone)
        );
        const begins = now
            ? clock() + all.beforeMinutes * MINUTE
            : startAt(time || all.time, place, clock());
        settledAt = 0;
        const next = {
            id: randomUUID(),
            madeAt: clock(),
            startsAt: begins,
            zone: place,
            film: chosen,
            begun: false,
            // The lights of the evening that this one takes the place of
            lit: evening?.lit ?? null,
        };
        await save({ ...(!now && time && { time }), evening: next });
        const wasShown = step && step !== 'own';
        evening = next;
        go();
        // The screens of the evening before this one go back to their own settings
        if (step === 'own') tell(wasShown ? [...all.screens, ...doors] : [...doors]);
        return status();
    }

    async function stop() {
        if (evening) await finish('stopped');
        return status();
    }

    /** Change settings; during an evening the screens follow at once */
    async function change(input) {
        const problem = problemIn(input);
        if (problem) throw new FilmNightError(problem.message, problem.field);
        const before = settings();
        const next = { ...before, ...input };
        // Only when one of the two changes or goes on: earlier versions took any numbers
        if (
            ['coming', 'before', 'comingMinutes', 'beforeMinutes'].some(
                key => next[key] !== before[key]
            ) &&
            next.coming &&
            next.before &&
            next.comingMinutes <= next.beforeMinutes
        )
            throw new FilmNightError(
                'Coming soon has to begin earlier than the trailer or poster',
                'comingMinutes'
            );
        if (next.night !== 'own' && next.nightAt === next.until)
            throw new FilmNightError('The night cannot begin and end at the same time', 'until');
        // The texts are one setting, but may be sent one by one, and so may the lights
        const { texts, lights } = config.filmNight || {};
        await save({
            ...input,
            ...(input.texts && { texts: { ...texts, ...input.texts } }),
            ...(input.lights && { lights: { ...lights, ...input.lights } }),
        });
        if (evening) {
            look();
            if (evening)
                tell(
                    step === 'own'
                        ? [...doors]
                        : [...before.screens, ...settings().screens, ...doors]
                );
        }
        return status();
    }

    /** Another id for a screen that takes part, after merging it with its double */
    async function replaceScreen(from, to) {
        const { screens } = settings();
        if (!screens.includes(from)) return;
        await change({ screens: [...new Set(screens.map(id => (id === from ? to : id)))] });
    }

    /** Everything the admin shows */
    function status() {
        const now = state();
        const { evening: _evening, ...rest } = config.filmNight || {};
        return {
            settings: settingsOf({ filmNight: rest }),
            evening: evening && {
                startsAt: evening.startsAt,
                zone: evening.zone,
                film: evening.film,
                step,
                playing: seen.film ? { title: seen.film.title, paused: seen.film.paused } : null,
                steps: overview(now),
            },
            possible: now.can,
            hasDoor: doors.size > 0,
            ended,
            now: now.now,
        };
    }

    return {
        resume,
        look,
        start,
        stop,
        change,
        replaceScreen,
        status,
        /** The evening for Front Row, or null without one */
        current: () =>
            evening && {
                id: evening.id,
                step,
                startsAt: evening.startsAt,
                film: evening.film,
                screens: settings().screens,
                playing: seen.film
                    ? {
                          title: seen.film.title,
                          position: seen.film.position,
                          length: seen.film.length,
                          pausedSince: seen.pausedSince || null,
                      }
                    : null,
            },
        /** Whether an evening is planned or going on */
        isOn: () => !!evening,
        /** Whether screens need to know what is playing, also when Now playing is off under Look */
        needsSessions: () => step === 'film' || step === 'paused',
        isChosen: device => settings().screens.includes(device?.id),
        /** The settings of a screen, with the evening over them when it takes part */
        settingsFor(device, own) {
            const all = settings();
            if (isDoor(own)) {
                // A sign at the door goes along with every evening, without being chosen for it
                if (device?.id) doors.add(device.id);
                return doorIn(evening && { ...state(), step }, own);
            }
            doors.delete(device?.id);
            if (!evening || !step || step === 'own' || !device) return own;
            if (!all.screens.includes(device.id)) return own;
            return screenIn(step, { settings: all, evening, film: seen.film }, own);
        },
        close: () => clearInterval(timer),
    };
}

/** What plays anywhere, but only on the players that count when some were chosen under Look */
function playingNow(config) {
    const sessions = [
        global.__posterramaSessionsPoller,
        global.__posterramaJellyfinSessionsPoller,
        global.__posterramaPlayerSessions,
    ].flatMap(poller => poller?.getSessions().sessions || []);
    const nowPlaying = config.cinema?.nowPlaying;
    const players = nowPlaying?.enabled ? chosenPlayers(nowPlaying) : [];
    return players.length ? sessions.filter(one => players.includes(one.playerId)) : sessions;
}

/** The one of this server, connected to everything it needs */
function startFilmNight({ config, cacheManager, turnOn }) {
    const { readConfig, writeConfig } = require('./config-helpers');
    const fileLocks = require('../utils/fileLocks');
    running?.close();
    running = createFilmNight({
        config,
        save: part =>
            fileLocks.configFile.run(async () => {
                const all = await readConfig();
                const { evening, ...rest } = { ...all.filmNight, ...part };
                await writeConfig(
                    { ...all, filmNight: { ...rest, ...(evening && { evening }) } },
                    config
                );
            }),
        getSessions: () => playingNow(config),
        getTitles: () => require('./playlist-cache').getPlaylistCache().cache,
        wsHub: require('../utils/wsHub'),
        // These keys look like "GET:/get-config…"; clear() takes the part before the first ":"
        forgetAnswers: () => cacheManager?.clear?.('GET'),
        turnOn,
    });
    running.resume();
    return running;
}

module.exports = { FilmNightError, createFilmNight, filmNight, playingNow, startFilmNight };
