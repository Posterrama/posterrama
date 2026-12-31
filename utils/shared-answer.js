/**
 * Answers that take a server a lot of work, such as every album of a library. Screens that ask at
 * the same time share one, for a while it is given again, and it stays when the next one fails.
 */

/**
 * @template T
 * @typedef {{value: T, keep: boolean}} Made - keep: complete enough to give again
 */

/**
 * @param {{freshMs: number, retryMs?: number, max?: number, clock?: () => number}} options
 *   retryMs: how long to leave a server alone after an answer that was not worth keeping
 */
function createSharedAnswers({ freshMs, retryMs = 0, max = 5, clock = Date.now }) {
    /** @type {Map<string, any>} */
    const known = new Map();

    /**
     * @template T
     * @param {any} what - Everything that decides what the answer is
     * @param {(before: T | undefined) => Promise<Made<T>>} make - Gets the last good answer
     * @returns {Promise<{value: T, age: number | null}>} age in milliseconds; null when it is new
     */
    async function get(what, make) {
        const key = JSON.stringify(what);
        const entry = known.get(key) || {};
        const now = clock();
        if (entry.busy) return entry.busy;
        if (now < entry.until) return { value: entry.value, age: now - entry.at };

        known.delete(key);
        known.set(key, entry);
        if (known.size > max) known.delete(known.keys().next().value);

        entry.busy = (async () => {
            let kept = false;
            try {
                const { value, keep } = await make(entry.good);
                const at = clock();
                if (keep) entry.good = value;
                kept = keep || retryMs > 0 || entry.good !== undefined;
                Object.assign(entry, { value, at, until: at + (keep ? freshMs : retryMs) });
                return { value, age: null };
            } finally {
                entry.busy = null;
                if (!kept && known.get(key) === entry) known.delete(key);
            }
        })();
        return entry.busy;
    }

    return { get };
}

module.exports = { createSharedAnswers };
