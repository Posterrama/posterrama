/**
 * Runs the server as a process of its own and brings it back when it stops. After repeated failure
 * it gives up and says why, instead of restarting for ever.
 */
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');

const LINES_KEPT = 200;
const LOG_LIMIT = 2 * 1024 * 1024;
// These belong to another way of running Posterrama, or would change the server from outside
const NOT_PASSED_ON = /^(PM2_|pm_|npm_|NODE_OPTIONS$|SERVER_PORT$|SESSION_DIR$|POSTERRAMA_)/;

const TIMES = {
    /** Pauses before the next try; after the last one it gives up */
    pauses: [1000, 2000, 5000, 10000],
    /** Running for this long wipes out earlier failures */
    good: 5 * 60 * 1000,
    /** The first answer: a slow media server may take a while */
    ready: 90 * 1000,
    /** The server itself takes at most 5 seconds */
    stop: 8000,
    poll: 250,
};

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Events: 'state' when something changed, 'failed' after giving up
 */
class ServerKeeper extends EventEmitter {
    /**
     * @param {Object} options
     * @param {string} options.command - Node.js, or the program itself in that role
     * @param {string[]} options.args - Starts with server.js
     * @param {string} options.dataDir - Folder of the user's files
     * @param {string} options.logFile - For everything the server prints
     * @param {() => Promise<number>} options.choosePort - Asked before every start
     * @param {Object<string, string>} [options.env]
     * @param {Partial<typeof TIMES>} [options.times]
     */
    constructor({ command, args, dataDir, logFile, choosePort, env = {}, times = {} }) {
        super();
        Object.assign(this, { command, args, dataDir, logFile, choosePort, env });
        this.times = { ...TIMES, ...times };
        /** @type {'stopped'|'starting'|'running'|'stopping'|'failed'} */
        this.state = 'stopped';
        this.port = 0;
        this.failures = 0;
        /** @type {string[]} */
        this.lines = [];
        /** @type {import('child_process').ChildProcess | null} */
        this.child = null;
        this.wanted = false;
        // Every start gets a number, so that what is left of an earlier one does nothing any more
        this.round = 0;
    }

    get address() {
        return `http://localhost:${this.port}`;
    }

    setState(state) {
        if (this.state === state) return;
        this.state = state;
        this.emit('state', state);
    }

    keep(text) {
        this.lines.push(
            ...String(text)
                // eslint-disable-next-line no-control-regex
                .replace(/\u001b\[[\d;]*m/g, '')
                .split(/\r?\n/)
                .filter(line => line.trim())
        );
        this.lines.splice(0, this.lines.length - LINES_KEPT);
        try {
            if (this.logSize === undefined) this.openLog();
            if (this.logSize > LOG_LIMIT) {
                fs.renameSync(this.logFile, `${this.logFile}.1`);
                this.logSize = 0;
            }
            fs.appendFileSync(this.logFile, text);
            this.logSize += Buffer.byteLength(text);
        } catch (_) {
            // A full disk is no reason to stop the server
        }
    }

    openLog() {
        fs.mkdirSync(path.dirname(this.logFile), { recursive: true });
        this.logSize = fs.statSync(this.logFile, { throwIfNoEntry: false })?.size || 0;
    }

    /** What the server said in its last attempt */
    lastAttempt() {
        const start = this.lines.findLastIndex(line => /^--- \S+ start/.test(line));
        return this.lines.slice(start + 1).filter(line => !line.startsWith('---'));
    }

    async start() {
        if (this.wanted) return;
        this.wanted = true;
        this.failures = 0;
        await this.launch();
    }

    async launch() {
        const round = ++this.round;
        const current = () => this.wanted && round === this.round;
        this.setState('starting');
        const port = await this.choosePort();
        if (!current()) return;
        this.port = port;

        fs.mkdirSync(this.dataDir, { recursive: true });
        this.logSize = undefined; // Somebody can have thrown it away
        this.keep(`\n--- ${new Date().toISOString()} start on port ${port}\n`);

        const inherited = Object.fromEntries(
            Object.entries(process.env).filter(([key]) => !NOT_PASSED_ON.test(key))
        );
        const child = spawn(this.command, this.args, {
            cwd: this.dataDir,
            env: {
                ...inherited,
                ...this.env,
                NODE_ENV: 'production',
                SERVER_PORT: String(port),
                POSTERRAMA_DATA_DIR: this.dataDir,
                POSTERRAMA_IN_PROGRAM: 'true',
            },
            stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
            windowsHide: true,
        });
        this.child = child;
        child.stdout?.on('data', data => this.keep(data));
        child.stderr?.on('data', data => this.keep(data));

        let gone = false;
        let startedAt = 0;
        const ended = (code, signal) => {
            if (gone) return;
            gone = true;
            if (this.child === child) this.child = null;
            this.keep(`--- ${new Date().toISOString()} ended (${signal || code})\n`);
            if (!current()) return;
            // The admin has a button to start again, which ends the server without an error
            if (code === 0 && startedAt) return void this.launch();
            if (startedAt && Date.now() - startedAt > this.times.good) this.failures = 0;
            void this.tryAgain();
        };
        child.once('error', error => {
            this.keep(`${error.message}\n`);
            ended(null, error.message);
        });
        child.once('exit', ended);

        const limit = Date.now() + this.times.ready;
        while (current() && !gone) {
            if (await this.isReady(port)) {
                if (!current() || gone) return;
                startedAt = Date.now();
                this.setState('running');
                return;
            }
            if (Date.now() > limit) {
                this.keep('--- no answer, starting again\n');
                child.kill('SIGKILL');
                return;
            }
            await wait(this.times.poll);
        }
    }

    async isReady(port) {
        try {
            const answer = await fetch(`http://127.0.0.1:${port}/health`, {
                signal: AbortSignal.timeout(5000),
            });
            await answer.body?.cancel();
            return answer.ok;
        } catch (_) {
            return false;
        }
    }

    async tryAgain() {
        const pause = this.times.pauses[this.failures++];
        if (pause === undefined) {
            this.wanted = false;
            this.setState('failed');
            this.emit('failed');
            return;
        }
        const round = this.round;
        this.setState('starting');
        await wait(pause);
        if (this.wanted && round === this.round) await this.launch();
    }

    /** Ends when the process is gone */
    async stop() {
        this.wanted = false;
        this.round++;
        const child = this.child;
        if (child && child.exitCode === null && child.signalCode === null) {
            this.setState('stopping');
            await new Promise(resolve => {
                const limit = setTimeout(() => child.kill('SIGKILL'), this.times.stop);
                child.once('exit', () => {
                    clearTimeout(limit);
                    resolve(undefined);
                });
                // Windows has no signals to ask for this
                if (child.connected) child.send('stop', () => {});
                else child.kill();
            });
        }
        this.setState('stopped');
    }
}

module.exports = { ServerKeeper };
