/**
 * What screens that are always to show different posters (syncEnabled: 'different') know about each
 * other. Every screen chooses its own posters, see `apart` in public/core.js. With its heartbeat
 * it tells what it shows, and it gets back what the others show. When that changes, the others
 * hear it at once. Nothing here decides what a screen shows, so screens go on without the server.
 */

const crypto = require('crypto');
const { OFFLINE_AFTER_MS } = require('../utils/deviceStatus');

// A screen that is not heard from can still be on, showing titles of its own
const FORGET_AFTER_MS = 60 * 60 * 1000;
// Several changes at about the same moment are told in one go
const TELL_AFTER_MS = 100;

/** Screens know each other by this and not by their id, which gives access to things */
const shortId = id => crypto.createHash('sha256').update(String(id)).digest('hex').slice(0, 10);
const text = (value, length) => (typeof value === 'string' ? value.slice(0, length) : null);

/**
 * @param {{wsHub?: {isConnected: Function, sendToDevice: Function}, clock?: () => number}} [deps]
 */
function createOtherScreens({ wsHub = require('../utils/wsHub'), clock = Date.now } = {}) {
    /** @type {Map<string, any>} */
    const screens = new Map();
    let known = null; // The first time, with what was stored before a restart
    let telling = null;

    const note = (id, { shows, takes, stays }, seen) => {
        const before = screens.get(id);
        const now = {
            shows: text(shows, 40),
            takes: text(takes, 40) || '',
            stays: stays === true,
        };
        const isOther = now.shows !== before?.shows;
        screens.set(id, {
            id: shortId(id),
            ...now,
            was: isOther ? before?.shows || null : before.was,
            since: isOther ? clock() : before.since,
            seen,
        });
        return isOther || now.takes !== before.takes || now.stays !== before.stays;
    };

    async function readStored(deviceStore) {
        // The others can have the titles of a screen that was removed
        deviceStore.deviceEvents?.on('device:deleted', device => forget(device.id));
        for (const device of (await deviceStore.getAll()) || []) {
            const { apart, poweredOff } = device.currentState || {};
            const seen = Date.parse(device.lastSeenAt || '') || 0;
            if (apart && !poweredOff && clock() - seen < FORGET_AFTER_MS)
                note(device.id, apart, seen);
        }
    }

    /** For one screen: itself and the others */
    function answerFor(id) {
        const now = clock();
        for (const [one, { seen }] of screens)
            if (now - seen >= FORGET_AFTER_MS) screens.delete(one);
        const mine = screens.get(id);
        if (!mine) return null;
        return {
            now,
            me: mine.id,
            shows: mine.shows,
            since: mine.since,
            screens: [...screens]
                .filter(([one]) => one !== id)
                .map(([, { seen, ...one }]) => ({
                    ...one,
                    ...(now - seen >= OFFLINE_AFTER_MS && { gone: true }),
                })),
        };
    }

    function tell() {
        if (telling) return;
        telling = setTimeout(() => {
            telling = null;
            for (const id of screens.keys())
                if (wsHub.isConnected(id))
                    wsHub.sendToDevice(id, { kind: 'other-screens', payload: answerFor(id) });
        }, TELL_AFTER_MS);
        telling.unref?.();
    }

    function forget(id) {
        if (screens.delete(id)) tell();
    }

    /**
     * A heartbeat came in
     * @param {{getAll: () => Promise<any[]>, deviceEvents?: import('events').EventEmitter}} deviceStore
     * @param {string} id
     * @param {any} status - As the screen sent it
     * @returns {Promise<any>} What the others show, or null for a screen that does not take part
     */
    async function report(deviceStore, id, status) {
        if (!status?.apart || status.poweredOff) {
            forget(id);
            return null;
        }
        known ||= readStored(deviceStore).catch(() => {});
        await known;
        if (note(id, status.apart, clock())) tell();
        return answerFor(id);
    }

    return { report, forget };
}

module.exports = { createOtherScreens, FORGET_AFTER_MS };
