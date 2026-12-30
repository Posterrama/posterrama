/** What the window of the admin decides without a screen, so that it can be tested. */

/**
 * Where an address opens: here, in the browser of the computer, or nowhere
 * @param {string} url
 * @param {string|null} base - The address of the server
 * @returns {'here' | 'browser' | 'nowhere'}
 */
function whereTo(url, base) {
    try {
        const { origin, protocol } = new URL(url);
        if (base && origin === new URL(base).origin) return 'here';
        return ['http:', 'https:', 'mailto:'].includes(protocol) ? 'browser' : 'nowhere';
    } catch (_) {
        return 'nowhere';
    }
}

/**
 * The place of the last time, unless that is on a display that is gone
 * @param {{x: number, y: number, width: number, height: number} | null | undefined} saved
 * @param {Array<{x: number, y: number, width: number, height: number}>} displays
 * @returns {{x?: number, y?: number, width?: number, height?: number}}
 */
function visibleBounds(saved, displays) {
    if (!saved || ![saved.x, saved.y, saved.width, saved.height].every(Number.isFinite)) return {};
    const { x, y, width, height } = saved;
    // Enough of the top edge to take hold of it
    const isSeen = displays.some(
        area =>
            x + width > area.x + 120 &&
            x < area.x + area.width - 120 &&
            y >= area.y - 10 &&
            y < area.y + area.height - 60
    );
    return isSeen ? { x, y, width, height } : { width, height };
}

module.exports = { whereTo, visibleBounds };
