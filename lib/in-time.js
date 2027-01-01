/**
 * For who waits in front of a screen: a server that is off can take minutes.
 */

const logger = require('../utils/logger');

const ANSWER_WITHIN_MS = 3000;

/**
 * What a promise gives, or this instead when it fails or takes too long
 * @param {Promise<any>} promise
 * @param {any} [otherwise]
 * @returns {Promise<any>}
 */
function inTime(promise, otherwise) {
    let timer;
    const late = new Promise(resolve => {
        timer = setTimeout(() => resolve(otherwise), ANSWER_WITHIN_MS);
    });
    return Promise.race([
        promise.catch(error => {
            logger.debug('[In time] No answer', { message: error?.message });
            return otherwise;
        }),
        late,
    ]).finally(() => clearTimeout(timer));
}

module.exports = { ANSWER_WITHIN_MS, inTime };
