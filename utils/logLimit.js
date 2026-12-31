/**
 * For lines that anybody can cause by asking something: they may not push the lines that matter out
 * of the log, or fill the disk.
 */

const logger = require('./logger');

/**
 * @param {string} what - Of which lines, for the line about those that were left out
 * @param {{max?: number, windowMs?: number, clock?: () => number}} [options]
 * @returns {() => boolean} Whether there is room for one more line
 */
function createLogLimit(what, { max = 30, windowMs = 60 * 1000, clock = Date.now } = {}) {
    let start = -Infinity;
    let count = 0;
    return () => {
        const now = clock();
        if (now - start >= windowMs) {
            const left = count - max;
            start = now;
            count = 0;
            if (left > 0) logger.warn(`${left} more lines were left out of the log: ${what}`);
        }
        return ++count <= max;
    };
}

/** As much of a text as is useful in a log */
const short = (text, length = 300) => {
    const all = String(text ?? '');
    return all.length > length ? `${all.slice(0, length)}…` : all;
};

module.exports = { createLogLimit, short };
