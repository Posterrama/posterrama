/**
 * What went wrong with versions of Front Row on this server: when Posterrama started with one and did
 * not end well, and which versions did not work. In a file, because after a crash nothing else knows it.
 *
 * Writing it down is best effort. A full disk is no reason to leave the extras off.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

/** Crashes of longer ago do not count: then it was something else, or it is time for another try */
const RECENT_MS = 60 * 60 * 1000;
const MAX_CRASHES = 3;

/**
 * @param {string} file
 * @param {any} logger
 */
function createMemory(file, logger) {
    /** @type {{[version: string]: number[]}} Starts that did not end well, or have not ended yet */
    let starts = {};
    /** @type {Set<string>} Versions that did not work here, so that they are not fetched over and over */
    let bad = new Set();

    function save() {
        try {
            if (!Object.keys(starts).length && !bad.size) return fs.rmSync(file, { force: true });
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, JSON.stringify({ starts, bad: [...bad] }));
        } catch (error) {
            logger.warn('[Front Row] Could not write down how it goes', { error: error.message });
        }
    }

    function read() {
        [starts, bad] = [{}, new Set()];
        try {
            const read = JSON.parse(fs.readFileSync(file, 'utf8'));
            for (const [version, times] of Object.entries(read.starts))
                starts[version] = times.filter(Number.isFinite);
            bad = new Set(read.bad);
        } catch (_) {
            // Not there, or half written during a crash: then there is nothing to know
        }
    }

    /** Whether Posterrama went down with this version too often. A machine without power does not count. */
    function isCrashing(version) {
        const now = Date.now();
        const since = Math.max(now - RECENT_MS, now - os.uptime() * 1000);
        starts[version] = (starts[version] || []).filter(time => time >= since && time <= now);
        return starts[version].length >= MAX_CRASHES;
    }

    return {
        bad: { has: version => bad.has(version), all: () => [...bad] },
        read,
        isCrashing,
        /**
         * Before it starts. When Posterrama goes down now, this stays behind.
         * @param {string} version
         * @param {{isFresh?: boolean}} [options] - isFresh: somebody chose it, so it gets all its chances
         * @returns {() => void} Call it when it ended well
         */
        starting(version, { isFresh = false } = {}) {
            const time = Date.now();
            starts[version] = [...((!isFresh && starts[version]) || []), time];
            save();
            return () => {
                const at = starts[version]?.indexOf(time) ?? -1;
                if (at < 0) return;
                starts[version].splice(at, 1);
                if (!starts[version].length) delete starts[version];
                save();
            };
        },
        works(version) {
            if (bad.delete(version)) save();
        },
        doesNotWork(version) {
            bad.add(version);
            save();
        },
    };
}

module.exports = { MAX_CRASHES, createMemory };
