/**
 * Small facts about the video and audio of a title, the same for every media server.
 */

/**
 * Aspect ratio as a plain number in text, such as "2.39".
 * @param {...any} candidates - "2.35", 1.78, "2.39:1", "16:9" or [width, height]; the first usable wins
 * @returns {string|null}
 */
function aspectRatioText(...candidates) {
    for (const value of candidates) {
        const [width, height = 1] = Array.isArray(value) ? value : String(value ?? '').split(':');
        const ratio = Number(width) / Number(height);
        if (Number.isFinite(ratio) && ratio > 0) return String(Math.round(ratio * 100) / 100);
    }
    return null;
}

/**
 * Whether an audio track carries Dolby Atmos. TrueHD and Dolby Digital Plus exist with and
 * without it, so only a stream that says so counts.
 * @param {...any} descriptions - Profile and titles of the stream
 * @returns {boolean}
 */
const hasAtmos = (...descriptions) =>
    descriptions.some(text => /\batmos\b|\bjoc\b/i.test(String(text ?? '').replace(/_/g, ' ')));

module.exports = { aspectRatioText, hasAtmos };
