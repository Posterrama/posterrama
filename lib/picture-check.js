/**
 * Whether Kodi or Home Assistant really has the picture that it tells about. Often it has not, and
 * then your own posters are better than a sign that says so.
 */

const { playerServers } = require('./players');
const { buildServerImageRequest, fetchImage } = require('../routes/helpers/image-origin');

const KEEP = 200;
const FOUND_FOR_MS = 6 * 60 * 60 * 1000;
const MISSED_FOR_MS = 60 * 1000;
// What is playing on the others waits for it
const TIMEOUT_MS = 4000;

/**
 * @param {any} config
 * @returns {(url: string) => Promise<boolean>} For an address of our own image route
 */
function createPictureCheck(config) {
    /** @type {Map<string, {until: number, answer: boolean}>} */
    const kept = new Map();

    return async function isThere(url) {
        const before = kept.get(url);
        if (before && before.until > Date.now()) return before.answer;
        let answer = true;
        try {
            const { searchParams } = new URL(url, 'http://posterrama');
            const server = playerServers(config).find(
                one => one.name === searchParams.get('server')
            );
            const request = buildServerImageRequest(server, String(searchParams.get('path')));
            await fetchImage(request, { servers: [], timeoutMs: TIMEOUT_MS });
        } catch (_) {
            answer = false;
        }
        kept.delete(url);
        kept.set(url, { until: Date.now() + (answer ? FOUND_FOR_MS : MISSED_FOR_MS), answer });
        if (kept.size > KEEP) kept.delete(kept.keys().next().value ?? '');
        return answer;
    };
}

module.exports = { createPictureCheck };
