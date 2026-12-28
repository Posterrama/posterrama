/**
 * Run at most `limit` jobs at the same time; the others wait for their turn.
 * @param {number} limit
 * @param {number} [maxWaitMs] - A job that waited this long is refused, so that a server that
 *   does not answer cannot keep everybody waiting. Default: no limit
 * @returns {<T>(job: () => Promise<T>) => Promise<T>}
 */
function createLimiter(limit, maxWaitMs = Infinity) {
    let active = 0;
    const waiting = [];

    const next = () => {
        while (active < limit && waiting.length > 0) {
            const { job, resolve, reject, since } = waiting.shift();
            if (Date.now() - since > maxWaitMs) {
                reject(Object.assign(new Error('Waited too long'), { code: 'EQUEUETIMEOUT' }));
                continue;
            }
            active++;
            Promise.resolve()
                .then(job)
                .then(resolve, reject)
                .finally(() => {
                    active--;
                    next();
                });
        }
    };

    return job =>
        new Promise((resolve, reject) => {
            waiting.push({ job, resolve, reject, since: Date.now() });
            next();
        });
}

module.exports = { createLimiter };
