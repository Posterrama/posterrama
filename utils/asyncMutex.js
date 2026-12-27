/**
 * Minimal promise-based mutex.
 *
 * Serializes async read-modify-write sections. A rejected task is reported to its own caller only;
 * it never blocks or rejects the tasks queued after it.
 *
 * @module utils/asyncMutex
 */

/**
 * @returns {{ run: <T>(task: () => (Promise<T>|T)) => Promise<T>, idle: () => Promise<void> }}
 */
function createMutex() {
    let tail = Promise.resolve();

    return {
        /** Run a task once all previously queued tasks have settled. */
        run(task) {
            const result = tail.then(() => task());
            tail = result.then(
                () => undefined,
                () => undefined
            );
            return result;
        },

        /** Resolves when nothing is queued anymore, including tasks added while waiting. */
        async idle() {
            let seen;
            do {
                seen = tail;
                await seen;
            } while (seen !== tail);
        },
    };
}

module.exports = { createMutex };
