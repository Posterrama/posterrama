/**
 * What is playing on a Kaleidescape, over its own control protocol on port 10000. Written from the
 * maker's manual (see kaleidescapeProtocol.js); not tried on a real player.
 *
 * It only asks. Commands that do something are not sent, also not the ones that the manual advises
 * for a remote control, such as LEAVE_STANDBY. SET_SUPPORTED_PROTOCOL only counts for our own
 * connection; without it a player of now leaves out newer messages.
 *
 * The player tells by itself when something changes, so one connection stays open. That is what it
 * is made for: it has room for twenty (page 13).
 */

const crypto = require('crypto');
const net = require('net');
const EventEmitter = require('events');
const logger = require('../utils/logger');
const { plain } = require('../lib/coming-soon');
const { KALEIDESCAPE, playerId } = require('../lib/players');
const { imageUrl } = require('../lib/playing-images');
const { coverAddress } = require('../lib/player-covers');
const { createReader, escape } = require('./kaleidescapeProtocol');

const PROTOCOL = 20;
const TIMES = {
    connect: 5000,
    answer: 10000,
    // Without a word from the player for this long: is it still there?
    silence: 30000,
    // After a lost connection. The manual asks for 30 s when a player starts or goes to standby.
    pauses: [5000, 10000, 30000],
    // A short break in the network does not take the film from the screens
    patience: 20000,
};
const STANDBY = '020';
// How the protocol says that this device or version does not know a command
const UNKNOWN = ['010', '011', '012'];
const MODE = { nothing: 0, paused: 1, playing: 2 };
const HDR10 = 3;
const DOLBY_VISION = 5;
// More than this away from where the film should be: someone went to another scene
const JUMP_MS = 5000;
// How often to ask again for the colours when the player does not know them yet
const COLOUR_TRIES = 4;

const failed = (message, more) => Object.assign(new Error(message), more);
const number = text => Number.parseInt(text, 10) || 0;
const list = text =>
    String(text || '')
        .split(/[\r\n]+/)
        .map(one => one.trim())
        .filter(Boolean);
const hash = text => crypto.createHash('sha256').update(text).digest('hex').slice(0, 24);

/** One connection: a question at a time, and what the player tells by itself */
class Line extends EventEmitter {
    /** @param {{hostname: string, port: number, times?: any}} options */
    constructor({ hostname, port, times = TIMES }) {
        super();
        this.times = times;
        this.sequence = 0;
        /** @type {Promise<any>} */
        this.last = Promise.resolve();
        this.pending = null;
        this.isOpen = false;
        this.isClosed = false;
        this.heardAt = Date.now();
        const read = createReader();
        // An IPv6 address has brackets in a URL only
        const socket = net.connect({ host: hostname.replace(/^\[|\]$/g, ''), port });
        this.socket = socket;
        socket.setNoDelay(true);
        socket.setKeepAlive(true, times.silence);
        this.opening = setTimeout(
            () => this.close(failed('Request timed out', { code: 'ETIMEDOUT' })),
            times.connect
        );
        socket.on('connect', () => {
            clearTimeout(this.opening);
            this.isOpen = true;
            this.emit('open');
        });
        socket.on('data', chunk => {
            try {
                for (const message of read(chunk)) {
                    this.heardAt = Date.now();
                    this.hear(message);
                }
            } catch (error) {
                this.close(error);
            }
        });
        socket.on('error', error => this.close(error));
        socket.on('close', () => this.close(failed('Connection closed', { code: 'ECONNRESET' })));
    }

    /** @param {any} [reason] */
    close(reason) {
        if (this.isClosed) return;
        this.isClosed = true;
        clearTimeout(this.opening);
        this.socket.destroy();
        this.pending?.fail(reason || failed('Connection closed', { code: 'ECONNRESET' }));
        this.emit('closed', reason);
    }

    hear(message) {
        if (this.isClosed) return;
        if (message.sequence === '!') {
            if (message.status === '000') this.emit('told', message);
            return;
        }
        const { pending } = this;
        // An answer that came too late has another number
        if (!pending || ![pending.sequence, '?'].includes(message.sequence)) return;
        if (message.status !== '000') return pending.done({ status: message.status, fields: [] });
        if (message.name === 'CONTENT_DETAILS_OVERVIEW') {
            pending.left = number(message.fields[0]);
            pending.details = {};
        } else if (message.name === 'CONTENT_DETAILS' && pending.details) {
            const [, name, value = ''] = message.fields;
            if (name) pending.details[name] = value;
            pending.left--;
        }
        if (pending.details && pending.left > 0) return;
        pending.done({ status: '000', fields: message.fields, details: pending.details });
    }

    /**
     * @param {string} name - Of the command
     * @param {...string} fields
     * @returns {Promise<{status: string, fields: string[], details?: Object}>} Fails when there is no
     *   answer. An answer with an error is an answer.
     */
    ask(name, ...fields) {
        const asked = this.last.then(
            () =>
                new Promise((resolve, reject) => {
                    if (this.isClosed)
                        return reject(failed('Connection closed', { code: 'ECONNRESET' }));
                    this.sequence = (this.sequence + 1) % 10;
                    const settle = then => value => {
                        clearTimeout(timer);
                        this.pending = null;
                        then(value);
                    };
                    const timer = setTimeout(
                        () =>
                            this.pending?.fail(failed('Request timed out', { code: 'ETIMEDOUT' })),
                        this.times.answer
                    );
                    this.pending = {
                        sequence: String(this.sequence),
                        done: settle(resolve),
                        fail: settle(reject),
                        left: 0,
                        details: /** @type {any} */ (undefined),
                    };
                    const text = [name, ...fields.map(escape)].map(one => `${one}:`).join('');
                    this.socket.write(`01/${this.sequence}/${text}\r`, 'latin1');
                })
        );
        this.last = asked.catch(() => {});
        return asked;
    }
}

/** What there is to know about the player when nothing plays */
const NOTHING = () => ({
    title: '',
    handle: '',
    mode: MODE.nothing,
    length: 0,
    position: 0,
    at: Date.now(),
    colour: 0,
    details: /** @type {Object<string, string>|null} */ (null),
});

/** "Harbour Lights (Season 2)" (page 57) */
function splitSeason(title) {
    const [, series, season] = /^(.+?)\s*\((?:Season|Series)\s+(\d{1,2})\)$/i.exec(title) || [];
    return series ? { series, season: Number(season) } : null;
}

/**
 * What the player tells, in the form that the sessions of Plex have
 * @param {any} server
 * @param {ReturnType<typeof NOTHING>} now
 */
function toSession(server, now) {
    const { title, details } = now;
    const season = splitSeason(title);
    const about = details || {};
    const [cover, other] = [about.HiRes_cover_URL, about.Cover_URL]
        .filter(one => coverAddress(server, one))
        .map(one => imageUrl(server, one, title));
    const ratio = /^\d(\.\d+)?$/.test(about.Aspect_ratio || '') ? Number(about.Aspect_ratio) : 0;
    return {
        ratingKey: `${KALEIDESCAPE}-${hash(title)}`,
        type: season ? 'episode' : 'movie',
        title: season ? season.series : title,
        year: number(about.Year) || null,
        grandparentTitle: season ? season.series : null,
        parentTitle: season ? `Season ${season.season}` : null,
        parentIndex: season?.season,
        posterUrl: cover || null,
        // The small one, when the player does not have the large one after all
        otherPicture: other || null,
        backdropUrl: null,
        summary: about.Synopsis || null,
        genres: list(about.Genres || about.Genre),
        directors: list(about.Directors || about.Director),
        contentRating: about.Rating || null,
        aspectRatio: ratio >= 1 ? ratio.toFixed(2) : null,
        hasHDR: [HDR10, DOLBY_VISION].includes(now.colour),
        hasDolbyVision: now.colour === DOLBY_VISION,
        duration: now.length * 1000 || number(about.Running_time) * 60000,
        state: now.mode === MODE.paused ? 'paused' : 'playing',
        playerId: playerId(KALEIDESCAPE, server),
        playerTitle: server.label,
        serverName: server.label,
        _source: KALEIDESCAPE,
    };
}

/** With the outside of PlayerPoller */
class KaleidescapeConnection extends EventEmitter {
    /**
     * @param {Object} options
     * @param {any} options.server - From deviceServers()
     * @param {(sessions: any[]) => Promise<any[]>} [options.finish] - Finds the best poster
     * @param {Object} [options.times] - For the tests
     */
    constructor({ server, finish = async sessions => sessions, times = {} }) {
        super();
        this.server = server;
        // For the log, which people send along when they ask for help: not what they call it
        this.name = `Kaleidescape (${server.id})`;
        this.finish = finish;
        this.times = { ...TIMES, ...times };
        this.isRunning = false;
        /** @type {Line|null} */
        this.line = null;
        this.isOn = false;
        this.now = NOTHING();
        /** @type {any} */
        this.session = null;
        /** @type {number|null} */
        this.lastUpdate = null;
        this.failures = 0;
        this.shown = '';
        this.turn = 0; // Another one for every time that something is made ready to show
        /** Commands that this player does not know @type {Set<string>} */
        this.unknown = new Set();
        this.colourTries = 0;
        this.checkedAt = 0;
        // The last look did not give everything
        this.isUnsure = false;
    }

    start() {
        if (this.isRunning) return;
        this.isRunning = true;
        this.connect();
    }

    stop() {
        this.isRunning = false;
        // A poster that is still looked for has nobody to tell any more
        this.turn++;
        for (const timer of [this.retry, this.watch, this.patience, this.later])
            clearTimeout(timer);
        this.line?.close();
        this.line = null;
    }

    getSessions() {
        return {
            sessions: this.session ? [{ ...this.session, viewOffset: this.position() }] : [],
            lastUpdate: this.lastUpdate,
            isActive: this.isRunning,
        };
    }

    /** Where the film is now, in milliseconds: the player does not have to tell every second */
    position() {
        const { position, at, mode, length } = this.now;
        const passed = mode === MODE.playing ? Date.now() - at : 0;
        const now = position * 1000 + Math.max(0, passed);
        return length ? Math.min(now, length * 1000) : now;
    }

    /* ---- The connection ---- */

    connect() {
        const line = new Line({ ...this.server, times: this.times });
        this.line = line;
        let hasAnswered = false;
        const isMine = () => this.isRunning && this.line === line;
        line.on('told', message => isMine() && this.told(message));
        line.on('open', async () => {
            try {
                await this.greet(line);
                if (!isMine()) return;
                hasAnswered = true;
                clearTimeout(this.patience);
                if (this.failures >= this.times.pauses.length)
                    logger.info(`${this.name} answers again`);
                this.failures = 0;
                this.lastUpdate = this.checkedAt = Date.now();
                this.keepWatch(line);
            } catch (error) {
                line.close(error);
            }
        });
        line.on('closed', error => {
            if (!isMine()) return;
            this.line = null;
            clearTimeout(this.watch);
            this.failures++;
            if (hasAnswered) {
                clearTimeout(this.patience);
                this.patience = setTimeout(() => this.clear(), this.times.patience);
            }
            const { pauses } = this.times;
            // Only the code: the text has the address in it
            if (this.failures === pauses.length)
                logger.info(`${this.name} does not answer, trying less often`, {
                    code: error?.code || error?.status,
                });
            this.retry = setTimeout(
                () => this.connect(),
                pauses[Math.min(this.failures, pauses.length) - 1]
            );
        });
    }

    /** After connecting, and everything again: what was told in the meantime was missed */
    async greet(line) {
        await this.askPower(line);
        // Newer players tell more after this; an older one does not know it, and that is fine.
        // Another version can have been installed since the last time.
        this.unknown.clear();
        await this.askMaybe(line, 'SET_SUPPORTED_PROTOCOL', String(PROTOCOL));
        await this.catchUp(line);
    }

    async askPower(line) {
        const { status, fields } = await line.ask('GET_DEVICE_POWER_STATE');
        this.isOn = status !== STANDBY && (status !== '000' || fields[0] !== '0');
        if (!this.isOn) this.clear();
        return this.isOn;
    }

    /** Something that a player may not know. Silence is only taken for that when it goes on talking. */
    async askMaybe(line, name, ...fields) {
        if (this.unknown.has(name)) return null;
        const {
            status,
            fields: answer,
            details,
        } = await line.ask(name, ...fields).catch(error => {
            if (line.isClosed) throw error;
            return line.ask('GET_TIME').then(() => ({
                status: UNKNOWN[0],
                fields: [],
                details: undefined,
            }));
        });
        if (UNKNOWN.includes(status)) this.unknown.add(name);
        return status === '000' ? { fields: answer, details } : null;
    }

    /**
     * Dead lines do not always close, so ask something harmless after a while of silence. While a
     * film plays also when the player talks all the time: that is not always about everything.
     */
    keepWatch(line) {
        clearTimeout(this.watch);
        const isWorking = this.now.mode || this.isUnsure;
        const since = isWorking ? this.checkedAt : Math.max(this.checkedAt, line.heardAt);
        const wait = Math.max(0, since + this.times.silence - Date.now());
        this.watch = setTimeout(async () => {
            if (this.line !== line) return;
            try {
                if (isWorking || Date.now() - line.heardAt >= this.times.silence) {
                    this.checkedAt = Date.now();
                    await this.check(line);
                }
            } catch (error) {
                return line.close(error);
            }
            if (this.line === line && this.isRunning) this.keepWatch(line);
        }, wait);
    }

    /**
     * While a film plays where it is, otherwise only the time. The manual names that one as having no
     * effect (page 28): a screen saver is not to go away because we ask something.
     */
    async check(line) {
        if (this.isOn && (this.isUnsure || (this.now.mode && !this.now.title)))
            return this.catchUp(line);
        // The player tells when a pause ends. Until then its screen saver may come (page 102).
        if (this.isOn && this.now.mode && this.now.mode !== MODE.paused) {
            const { status, fields } = await line.ask('GET_PLAY_STATUS');
            if (status === '000') this.hearStatus(fields);
            else if (status === STANDBY) this.turnOff();
            if (!this.now.colour) await this.askColour(line);
            return this.show();
        }
        const { status } = await line.ask('GET_TIME');
        if (status === STANDBY) this.turnOff();
        // It came on without telling
        else if (!this.isOn) await this.greet(line);
        // Also in a long pause the image proxy keeps knowing its cover
        else this.show();
    }

    /* ---- What is playing ---- */

    /** Ask everything. One at a time; a call while it is busy makes it start over. */
    async catchUp(line) {
        this.isBehind = true;
        if (this.isCatchingUp) return;
        this.isCatchingUp = true;
        try {
            while (this.isBehind && !line.isClosed) {
                this.isBehind = false;
                this.isUnsure = false;
                if (!this.isOn) break;
                // Each answer counts at once: what the player tells after it is newer
                const status = await line.ask('GET_PLAY_STATUS');
                if (status.status === STANDBY) {
                    this.turnOff();
                    break;
                }
                if (status.status !== '000') {
                    // A server or a disc vault has nothing to play films on
                    if (UNKNOWN.includes(status.status)) this.clear();
                    // It may still be starting
                    else this.isUnsure = true;
                    break;
                }
                this.hearStatus(status.fields);
                const title = await line.ask('GET_PLAYING_TITLE_NAME');
                if (title.status === '000') this.hearTitle(title.fields[0] || '');
                const chosen = await line.ask('GET_HIGHLIGHTED_SELECTION');
                if (chosen.status === '000') this.now.handle = chosen.fields[0] || '';
                if (this.isBehind) continue;
                if (this.isPlaying()) {
                    await this.askDetails(line);
                    await this.askColour(line);
                }
                if (!this.isBehind) this.show();
            }
        } finally {
            this.isCatchingUp = false;
        }
    }

    isPlaying() {
        return this.isOn && !!this.now.title && this.now.mode !== MODE.nothing;
    }

    /**
     * Year, cover and so on. The player only gives them for what is highlighted on its screen, which
     * does not have to be the film that plays: it can be started from a phone. So they count only
     * when the title is the same.
     */
    async askDetails(line) {
        const { handle, title } = this.now;
        if (!handle || this.now.details) return;
        const answer = await this.askMaybe(line, 'GET_CONTENT_DETAILS', handle, '');
        const { Title: found } = answer?.details || {};
        if (found && this.now.title === title && plain(found) === plain(title))
            this.now.details = answer?.details ?? null;
    }

    async askColour(line) {
        if (this.colourTries >= COLOUR_TRIES) return;
        this.colourTries++;
        const answer = await this.askMaybe(line, 'GET_CONTENT_COLOR');
        if (answer) this.now.colour = number(answer.fields[0]);
    }

    hearTitle(title) {
        if (title === this.now.title) return;
        const { mode, length, position, at, handle } = this.now;
        this.now = { ...NOTHING(), title, handle, mode, length, position, at };
        this.colourTries = 0;
    }

    /** Page 113: mode, speed, title, its length and the place in it in seconds, then the chapter */
    hearStatus([mode, , , length, position]) {
        Object.assign(this.now, {
            mode: number(mode),
            length: number(length),
            position: number(position),
            at: Date.now(),
        });
    }

    /** Something that the player tells by itself */
    told({ name, fields }) {
        const { line } = this;
        if (!line) return;
        const again = () => this.catchUp(line).catch(error => line.close(error));
        const [first = ''] = fields;
        switch (name) {
            case 'DEVICE_POWER_STATE':
                if (first === '0') return this.turnOff();
                if (this.isOn) return;
                // What was set for this connection can be gone after standby
                return void this.greet(line).catch(error => line.close(error));
            case 'PLAYER_RESTART':
                return void this.greet(line).catch(error => line.close(error));
            case 'SYSTEM_READINESS_STATE':
                // It went to sleep by itself, or is awake again
                if (first === '2') return this.clear();
                return first === '0' ? void again() : undefined;
            case 'TITLE_NAME':
                this.isOn = true;
                if (first === this.now.title) return;
                this.hearTitle(first);
                if (!first) return this.clear();
                return void again();
            case 'PLAY_STATUS': {
                const { mode } = this.now;
                const jumped = Math.abs(number(fields[4]) * 1000 - this.position()) > JUMP_MS;
                this.hearStatus(fields);
                const isOther = mode !== this.now.mode;
                // Something began, but what? Or it changed while we were asking.
                if (isOther && (!mode || this.isCatchingUp)) return void again();
                if (!this.isCatchingUp && (isOther || jumped)) this.show(jumped);
                return;
            }
            case 'HIGHLIGHTED_SELECTION':
                if (first === this.now.handle) return;
                this.now.handle = first;
                if (this.isPlaying() && !this.now.details) again();
                return;
            case 'CONTENT_COLOR':
                this.now.colour = number(first);
                if (!this.isCatchingUp) this.show();
                return;
            default:
        }
    }

    turnOff() {
        this.isOn = false;
        this.clear();
    }

    clear() {
        const { handle } = this.now;
        this.now = { ...NOTHING(), handle };
        this.show();
    }

    /** Make ready what the screens may see, and tell when that is something else than before */
    show(isMoved = false) {
        if (!this.isRunning) return;
        const session = this.isPlaying() ? toSession(this.server, this.now) : null;
        const next = JSON.stringify(session);
        if (next === this.shown) {
            if (isMoved && this.session) this.tell();
            return;
        }
        // Only the state or the length: the poster was already found
        const { shown } = this;
        this.shown = next;
        if (!session) {
            this.turn++;
            this.session = null;
            return shown ? this.tell() : undefined;
        }
        const turn = ++this.turn;
        const isSameFilm = this.session?.ratingKey === session.ratingKey;
        // What is on the screens stays until the new one is ready, but its state counts at once
        if (isSameFilm) {
            this.session = { ...this.session, state: session.state, duration: session.duration };
            this.tell();
        }
        void this.finish([session])
            .catch(() => [])
            .then(([finished]) => {
                if (turn !== this.turn) return;
                const isNew = JSON.stringify(finished) !== JSON.stringify(this.session);
                this.session = finished || null;
                if (isNew) this.tell();
                if (finished) return;
                // Without a picture there is nothing to show. The library may have one later.
                this.shown = '';
                clearTimeout(this.later);
                this.later = setTimeout(() => this.show(), this.times.silence);
            });
    }

    tell() {
        this.lastUpdate = Date.now();
        this.emit('sessions', this.getSessions().sessions);
    }
}

/**
 * Whether there is a Kaleidescape that can play films
 * @param {any} server
 * @returns {Promise<{name: string, model: string, isOn: boolean}>}
 */
async function testKaleidescape(server, times = {}) {
    const line = new Line({ ...server, times: { ...TIMES, answer: 5000, ...times } });
    line.on('closed', () => {});
    try {
        await new Promise((resolve, reject) => {
            line.once('open', () => resolve(undefined));
            line.once('closed', reject);
        });
        const power = await line.ask('GET_DEVICE_POWER_STATE');
        const type = await line.ask('GET_DEVICE_TYPE_NAME');
        const friendly = await line.ask('GET_FRIENDLY_NAME');
        const playing = await line.ask('GET_PLAY_STATUS');
        const isOn = power.status !== STANDBY && power.fields[0] !== '0';
        if (isOn && UNKNOWN.includes(playing.status))
            throw failed('No player', { isServer: true, model: type.fields[0] || '' });
        return { name: friendly.fields[0] || '', model: type.fields[0] || '', isOn };
    } catch (error) {
        // Something took the connection and does not speak this language
        if (error.code === 'ETIMEDOUT' && line.isOpen)
            throw failed('Not Kaleidescape', { status: 404 });
        throw error;
    } finally {
        line.close();
    }
}

module.exports = { KaleidescapeConnection, testKaleidescape };
