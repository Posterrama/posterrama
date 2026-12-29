/**
 * Looks every few seconds what is playing on Kodi or in Home Assistant, as the pollers of Plex and
 * Jellyfin do. Each has a clock of its own, so one that is off holds up nobody.
 */

const EventEmitter = require('events');
const logger = require('../utils/logger');

// A player is often simply off. Then ask less, but notice it soon when it comes on.
const AWAY_AFTER = 3;
const AWAY_INTERVAL_MS = 30000;

class PlayerPoller extends EventEmitter {
    /**
     * @param {Object} deps
     * @param {string} deps.name - For the log
     * @param {() => any} deps.getServer - The server with the settings of now; nothing when not in use
     * @param {(server: any) => Promise<any[]>} deps.read - What is playing on it
     * @param {number} [deps.pollInterval]
     */
    constructor({ name, getServer, read, pollInterval = 10000 }) {
        super();
        this.name = name;
        this.getServer = getServer;
        this.read = read;
        this.pollInterval = pollInterval;
        this.isRunning = false;
        /** @type {NodeJS.Timeout|undefined} */
        this.timer = undefined;
        this.errorCount = 0;
        /** @type {any[]} */
        this.lastSessions = [];
        /** @type {number|null} */
        this.lastUpdate = null;
    }

    start() {
        if (this.isRunning) return;
        this.isRunning = true;
        void this.poll();
    }

    stop() {
        this.isRunning = false;
        clearTimeout(this.timer);
    }

    async poll() {
        clearTimeout(this.timer);
        try {
            const server = this.getServer();
            const sessions = server ? await this.read(server) : [];
            if (this.errorCount >= AWAY_AFTER) logger.info(`${this.name} answers again`);
            this.errorCount = 0;
            this.keep(sessions);
        } catch (error) {
            this.errorCount++;
            if (this.errorCount === AWAY_AFTER) {
                logger.info(`${this.name} does not answer, asking less often`, {
                    error: error?.message,
                    code: error?.code,
                });
                this.keep([]);
            }
        }
        if (!this.isRunning) return;
        this.timer = setTimeout(
            () => this.poll(),
            this.errorCount < AWAY_AFTER ? this.pollInterval : AWAY_INTERVAL_MS
        );
    }

    keep(sessions) {
        const isSame = JSON.stringify(sessions) === JSON.stringify(this.lastSessions);
        this.lastSessions = sessions;
        this.lastUpdate = Date.now();
        if (!isSame) this.emit('sessions', sessions);
    }

    getSessions() {
        return {
            sessions: this.lastSessions,
            lastUpdate: this.lastUpdate,
            isActive: this.isRunning,
        };
    }
}

module.exports = PlayerPoller;
