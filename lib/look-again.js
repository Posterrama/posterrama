/**
 * Tells the displays that something else is playing, so that they do not wait for their next look.
 *
 * Only a hint without contents: what plays is asked in the usual way, where it is decided what a
 * display may see. The position moves all the time and is no reason.
 */

const SOON_MS = 150;

/**
 * @param {(message: any) => void} send - To every display that is connected
 */
function createLookAgain(send) {
    /** @type {Map<string, string>} */
    const last = new Map();
    /** @type {NodeJS.Timeout|undefined} */
    let timer;

    /**
     * @param {string} source - Where these come from
     * @param {any[]} sessions - Everything that plays there now
     */
    return function changed(source, sessions) {
        const now = JSON.stringify(
            sessions.map(one => [
                one.playerId,
                one.ratingKey || one.key,
                one.posterUrl,
                one.state || one.playerState || one.Player?.state,
            ])
        );
        const before = last.get(source) ?? '[]';
        last.set(source, now);
        if (now === before || timer) return;
        // A film that starts comes with several changes
        timer = setTimeout(() => {
            timer = undefined;
            send({ kind: 'now-playing' });
        }, SOON_MS);
        timer.unref?.();
    };
}

module.exports = { createLookAgain };
