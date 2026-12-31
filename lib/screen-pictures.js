/**
 * What a screen shows right now, for who looks at it in the admin. The screen sends a copy of its page
 * when it is asked, and that goes straight to who asked: nothing is kept.
 */
const WAIT = 8000;
/* A screen keeps a script it knows: after an update it has to take the new one */
const START = Date.now().toString(36);
const LARGEST = 6 * 1024 * 1024;

/** @param {{ sendCommand: (id: string, command: { type: string, payload?: any }) => boolean }} hub */
function createScreenPictures(hub, { wait = WAIT } = {}) {
    /** @type {Map<string, { answer: Promise<any>, give: (picture: any) => void }>} */
    const asked = new Map();

    return {
        /** Two who look at the same moment get the same picture. Null when the screen does not answer. */
        ask(/** @type {string} */ id) {
            const waiting = asked.get(id);
            if (waiting) return waiting.answer;
            if (!hub.sendCommand(id, { type: 'core.mgmt.picture', payload: { v: START } }))
                return Promise.resolve(null);
            /** @type {(picture: any) => void} */
            let give = () => {};
            const answer = new Promise(resolve => {
                const late = setTimeout(() => give(null), wait);
                give = picture => {
                    clearTimeout(late);
                    asked.delete(id);
                    resolve(picture);
                };
            });
            asked.set(id, { answer, give });
            return answer;
        },
        isAsked: (/** @type {string} */ id) => asked.has(id),
        /** False when it is no picture, or nobody waits for it */
        give(/** @type {string} */ id, /** @type {any} */ picture) {
            const waiting = asked.get(id);
            const { w, h, turn, html, paint, moves = [], films = [], worked = 0 } = picture || {};
            const isSize = (/** @type {any} */ size) =>
                Number.isInteger(size) && size > 0 && size < 20000;
            const isPicture =
                isSize(w) &&
                isSize(h) &&
                [0, 1, 2, 3].includes(turn) &&
                typeof html === 'string' &&
                [paint, moves, films].every(Array.isArray) &&
                Number.isFinite(worked) &&
                paint.every(one => typeof one === 'string' && /^(data:image\/|$)/.test(one));
            if (!waiting || !isPicture) return false;
            waiting.give({ w, h, turn, html, paint, moves, films, worked });
            return true;
        },
    };
}

module.exports = { createScreenPictures, LARGEST };
