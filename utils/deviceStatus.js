/**
 * Whether a display is there follows from when it was last heard from. Nobody tells us that a
 * display was switched off, so a stored "online" means nothing later on.
 */

// Displays report every 20 seconds; a few missed reports in a row are not yet a problem
const OFFLINE_AFTER_MS = 150 * 1000;

/** When a display was last heard from, in milliseconds; 0 for never */
function lastSeenMs(device) {
    const time = device?.lastSeenAt ? new Date(device.lastSeenAt).getTime() : 0;
    return Number.isFinite(time) ? time : 0;
}

/**
 * @param {{id?: string, lastSeenAt?: string|null}} device
 * @returns {'unknown'|'online'|'offline'} unknown: never seen
 */
function deviceStatus(device) {
    const seen = lastSeenMs(device);
    if (seen && Date.now() - seen < OFFLINE_AFTER_MS) return 'online';
    if (require('./wsHub').isConnected(device?.id)) return 'online';
    return seen ? 'offline' : 'unknown';
}

module.exports = { OFFLINE_AFTER_MS, deviceStatus, lastSeenMs };
