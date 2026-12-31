/**
 * Device Store
 *
 * Persistent storage for registered devices with atomic writes and backup.
 * Manages device registration, authentication, and settings persistence.
 *
 * Features:
 * - Atomic writes with automatic backup
 * - In-memory caching for performance
 * - Event emitter for device change notifications
 * - Hardware ID and Install ID tracking for device identity
 * - Secret-based authentication with SHA-256 hashing
 *
 * @module utils/deviceStore
 */

const path = require('path');
const { tidy } = require('./choices-before');
const { DATA_DIR } = require('../config/paths');
const crypto = require('crypto');
const EventEmitter = require('events');
const logger = require('./logger');
const SafeFileStore = require('./safeFileStore');
const { createMutex } = require('./asyncMutex');
const { deviceStatus, lastSeenMs } = require('./deviceStatus');

// Event emitter for device changes
const deviceEvents = new EventEmitter();

// In tests, isolate the device store per worker to avoid concurrent write contention
const testSuffix = process.env.NODE_ENV === 'test' ? `.test.${process.pid}` : '';
const defaultStore = path.join(DATA_DIR, `devices${testSuffix}.json`);
const storePath = process.env.DEVICES_STORE_PATH
    ? path.isAbsolute(process.env.DEVICES_STORE_PATH)
        ? process.env.DEVICES_STORE_PATH
        : path.join(DATA_DIR, process.env.DEVICES_STORE_PATH)
    : defaultStore;

// Initialize SafeFileStore for atomic writes and backup
// Disable locking in test environment to prevent test hangs
const fileStore = new SafeFileStore(storePath, {
    createBackup: true,
    indent: 2,
    useLocking: process.env.NODE_ENV !== 'test',
});

// Serializes every read-modify-write section, so concurrent changes cannot overwrite each other
const mutex = createMutex();
let cache = null; // in-memory cache of devices
let loadPromise = null; // shared by concurrent first reads
let replacing = null; // pending while replaceFile() swaps the file on disk

// Displays report every 20 seconds. What they report is kept in memory and only written now and
// then: after a crash just "last seen" and what was on screen are a little older.
const REPORTS_WRITE_MS = 5 * 60 * 1000;
let reportsTimer = null; // set while there are reports that were not written yet

function writeReportsLater() {
    if (reportsTimer) return;
    reportsTimer = setTimeout(() => void writeReports().catch(() => {}), REPORTS_WRITE_MS);
    reportsTimer.unref?.();
}

function reportsWritten() {
    clearTimeout(reportsTimer);
    reportsTimer = null;
}

function writeReports() {
    return mutate(async all => {
        if (reportsTimer) await writeAll(all);
    });
}

/**
 * Load the store from disk. Rejects when the file exists but cannot be read (permissions, I/O),
 * so a temporary read problem is never mistaken for an empty store and written back.
 */
async function loadFromDisk() {
    // SafeFileStore handles corruption detection and backup recovery
    let devices = (await fileStore.read()) || [];

    if (!Array.isArray(devices)) {
        logger.warn(`[Devices] Store content is not an array, resetting`);
        devices = [];
    }

    // Migration: fully remove legacy "groups" field from devices.
    // Persist the scrubbed store once to avoid carrying dead fields indefinitely.
    // (Groups feature has been removed.)
    let modified = false;
    for (const d of devices) {
        tidy(d?.settingsOverride?.cinema);
        if (d && Object.prototype.hasOwnProperty.call(d, 'groups')) {
            delete d.groups;
            modified = true;
        }
    }
    if (modified) {
        try {
            await fileStore.write(devices);
            logger.info('[Devices] Scrubbed legacy groups field from device store');
        } catch (e) {
            logger.warn('[Devices] Failed to persist groups scrub migration', {
                error: e && e.message ? e.message : String(e),
            });
        }
    }
    return devices;
}

async function loadCache() {
    if (cache) return cache;
    if (!loadPromise) {
        loadPromise = loadFromDisk()
            .then(devices => {
                cache = devices;
                return cache;
            })
            .finally(() => {
                loadPromise = null;
            });
    }
    return loadPromise;
}

/** Read-only access: an unreadable store is reported and treated as empty, but never cached. */
async function readAll() {
    while (replacing) await replacing;
    try {
        return await loadCache();
    } catch (error) {
        logger.error(`[Devices] Failed to read store:`, error);
        return [];
    }
}

/** Must only be called from inside a mutate() callback. */
async function writeAll(devices) {
    cache = devices;
    try {
        // SafeFileStore handles atomic writes, backup, and directory creation
        await fileStore.write(devices);
        reportsWritten();
    } catch (error) {
        logger.error(`[Devices] Failed to write store:`, error);
        throw error;
    }
}

/**
 * Run a read-modify-write section exclusively.
 * @param {(all: Array<any>) => Promise<any>} fn - Receives the current device list
 */
function mutate(fn) {
    return mutex.run(async () => fn(await loadCache()));
}

/**
 * Resolves when all pending changes have been written (or have failed). Use before shutdown.
 * @returns {Promise<void>}
 */
async function flush() {
    if (reportsTimer) await writeReports().catch(() => {});
    await mutex.idle();
}

/**
 * Replace the store file from outside this module (e.g. restore from a backup).
 * Changes requested earlier are written first; new reads and changes wait until the file is
 * replaced and then use the new devices, so they cannot write the old ones back over it.
 * If `replace` fails, the current devices stay active.
 * @param {() => Promise<any>} replace - Puts the new file in place; must not call this store
 * @returns {Promise<any>} Result of `replace`
 */
function replaceFile(replace) {
    return mutex.run(async () => {
        const replacement = (async () => {
            // Without a cache a failed replacement could leave nothing to fall back to
            await loadCache().catch(() => {});
            const result = await replace();
            cache = null;
            reportsWritten();
            return result;
        })();
        replacing = replacement.then(
            () => undefined,
            () => undefined
        );
        try {
            return await replacement;
        } finally {
            replacing = null;
        }
    });
}

function hashSecret(secret) {
    return 'sha256:' + crypto.createHash('sha256').update(secret).digest('hex');
}

/** Shows who asks that this server knows the secret of a screen, without telling it */
const proofFor = (device, question) =>
    crypto.createHmac('sha256', String(device.secretHash)).update(question).digest('hex');

/** A device as others see it: a copy, with the status it has right now */
const describe = device => ({ ...device, status: deviceStatus(device) });

/**
 * Get all registered devices
 * @returns {Promise<Array>} Array of all device objects
 */
async function getAll() {
    const all = await readAll();
    return all.map(describe);
}

/**
 * Get device by ID
 * @param {string} id - Device identifier
 * @returns {Promise<Object|null>} Device object or null if not found
 */
async function getById(id) {
    const found = (await readAll()).find(d => d.id === id);
    return found ? describe(found) : null;
}

/**
 * Register new device or re-register existing device
 * Matches devices by hardwareId (preferred) or installId to avoid duplicates.
 * @param {Object} params - Registration parameters
 * @param {string} [params.name=''] - Device display name
 * @param {string} [params.location=''] - Device physical location
 * @param {string} [params.installId=null] - Browser installation ID
 * @param {string} [params.hardwareId=null] - Hardware identifier
 * @param {string} [params.address=null] - Network address of the request
 * @returns {Promise<Object>} Object with {device, secret}
 */
async function registerDevice({
    name = '',
    location = '',
    installId = null,
    hardwareId = null,
    address = null,
} = {}) {
    const result = await mutate(all =>
        registerLocked(all, {
            name,
            location,
            installId,
            hardwareId,
            address: plainAddress(address),
        })
    );

    // Emit device registered event for MQTT
    if (result.created) deviceEvents.emit('device:registered', result.device);

    return { device: result.device, secret: result.secret };
}

/** Displays report every 20 seconds */
const isInUse = device => Date.now() - lastSeenMs(device) < 60 * 1000;

/** IPv4 addresses also arrive in their IPv6 notation */
const plainAddress = address => String(address || '').replace(/^::ffff:/i, '') || null;

/**
 * The hardware id is no secret: it follows from the model and the settings of a display. It only
 * counts for a request from the address where that display was last seen. Displays that have not
 * reported since this check exists have no address yet.
 */
const seenAt = (device, address) =>
    !device.lastAddress || device.lastAddress === plainAddress(address);

// Far more than anybody has. Adding a screen needs no login, so without an end somebody at home
// could fill the disk and the list.
const MAX_DEVICES = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Makes room for a new screen: the oldest that was added but never came back, and has no choices */
function makeRoom(all) {
    if (all.length < MAX_DEVICES) return;
    const isLeft = d =>
        !d.lastSeenAt &&
        !d.profileId &&
        !Object.keys(d.settingsOverride || {}).length &&
        Date.now() - Date.parse(d.createdAt) > DAY_MS;
    const at = all.findIndex(isLeft);
    if (at === -1) throw Object.assign(new Error('too_many_screens'), { code: 'too_many_screens' });
    all.splice(at, 1);
}

async function registerLocked(all, { name, location, installId, hardwareId, address }) {
    const now = new Date().toISOString();
    // The same browser is always the same device. A match by hardwareId finds a device that lost its
    // browser data, but two TVs of one model share that id: never take over one that is in use.
    const known = installId && all.some(d => d.installId === installId);
    if (hardwareId && !known) {
        const byHwIdx = all.findIndex(
            d =>
                d.hardwareId === hardwareId &&
                seenAt(d, address) &&
                !(installId && d.installId && isInUse(d))
        );
        if (byHwIdx !== -1) {
            const newSecret = crypto.randomBytes(32).toString('hex');
            all[byHwIdx] = {
                ...all[byHwIdx],
                name: name || all[byHwIdx].name,
                location: location || all[byHwIdx].location,
                secretHash: hashSecret(newSecret),
                updatedAt: now,
                installId: installId || all[byHwIdx].installId || null,
                hardwareId,
                lastAddress: address || all[byHwIdx].lastAddress || null,
            };
            await writeAll(all);
            return { device: all[byHwIdx], secret: newSecret };
        }
    }
    // Fallback: match by installId (same browser profile)
    if (installId) {
        const existingIdx = all.findIndex(d => d.installId && d.installId === installId);
        if (existingIdx !== -1) {
            // Rotate secret for existing device and return existing id
            const newSecret = crypto.randomBytes(32).toString('hex');
            all[existingIdx] = {
                ...all[existingIdx],
                name: name || all[existingIdx].name,
                location: location || all[existingIdx].location,
                secretHash: hashSecret(newSecret),
                updatedAt: now,
                installId,
                hardwareId: hardwareId || all[existingIdx].hardwareId || null,
                lastAddress: address || all[existingIdx].lastAddress || null,
            };
            await writeAll(all);
            return { device: all[existingIdx], secret: newSecret };
        }
    }

    makeRoom(all);
    const id = crypto.randomUUID();
    const secret = crypto.randomBytes(32).toString('hex');
    const device = {
        id,
        installId: installId || null,
        hardwareId: hardwareId || null,
        secretHash: hashSecret(secret),
        name: name || `Device ${now.slice(0, 10)}`,
        location,
        tags: [],
        createdAt: now,
        updatedAt: now,
        lastSeenAt: null,
        lastAddress: address,
        status: 'unknown',
        clientInfo: {},
        profileId: null, // Reference to device profile
        currentState: {},
        pairing: {},
    };
    all.push(device);
    await writeAll(all);
    return { device, secret, created: true };
}

async function verifyDevice(id, secret) {
    const d = await getById(id);
    if (!d) return false;
    return d.secretHash === hashSecret(secret);
}

async function patchDevice(id, patch) {
    const patched = await mutate(async all => {
        const idx = all.findIndex(d => d.id === id);
        if (idx === -1) return null;
        const next = { ...all[idx], ...patch, updatedAt: new Date().toISOString() };
        all[idx] = next;
        await writeAll(all);
        return describe(next);
    });

    // Emit device patched event for MQTT
    if (patched) deviceEvents.emit('device:patched', patched);

    return patched;
}

function genPairCode(len = 6) {
    // Numeric code, easy to read/type
    let s = '';
    for (let i = 0; i < len; i++) s += String(crypto.randomInt(10));
    return s;
}

async function generatePairingCode(id, { ttlMs = 10 * 60 * 1000, requireToken = true } = {}) {
    return mutate(all => generatePairingCodeLocked(all, id, { ttlMs, requireToken }));
}

async function generatePairingCodeLocked(all, id, { ttlMs, requireToken }) {
    const idx = all.findIndex(d => d.id === id);
    if (idx === -1) return null;
    const now = Date.now();
    const code = genPairCode(6);
    const expiresAt = new Date(now + ttlMs).toISOString();
    // Optional minimal shared-secret to complement short numeric code
    let token;
    let tokenHash;
    if (requireToken) {
        token = crypto.randomBytes(16).toString('hex');
        tokenHash = hashSecret(token);
    }
    const prev = all[idx].pairing || {};
    const nextPairing = { ...prev, code: String(code), expiresAt, requireToken: !!requireToken };
    if (requireToken && tokenHash) {
        nextPairing.tokenHash = tokenHash;
    } else {
        // Ensure old tokenHash is removed so code-only claims succeed
        if ('tokenHash' in nextPairing) delete nextPairing.tokenHash;
    }
    all[idx].pairing = nextPairing;
    all[idx].updatedAt = new Date(now).toISOString();
    await writeAll(all);
    // Return token directly; only store its hash server-side
    return { code, token, expiresAt };
}

/**
 * Give a device to the browser that knows its pairing code.
 * @param {Object} params
 * @param {string} params.code
 * @param {string} [params.token] - Needed when the code was made with one
 * @param {string} [params.name] - New name for the device
 * @param {string} [params.location] - New location for the device
 * @param {Array<string>} [params.browserIds] - Ids of the claiming browser, the lasting one first
 * @param {string} [params.hardwareId] - Hardware id of the claiming browser
 * @param {string} [params.address] - Network address of the request
 * @returns {Promise<{device: any, secret: string}|null>} null when the code (or token) is not right
 */
async function claimByPairingCode({ code, browserIds = [], ...claim } = /** @type {any} */ ({})) {
    if (!code) return null;
    return mutate(all =>
        claimLocked(all, {
            ...claim,
            ids: browserIds.filter(Boolean),
            code: String(code).trim(),
            address: plainAddress(claim.address),
        })
    );
}

/**
 * Codes that were used, until they expire. A screen that misses the answer (a reload, two tabs)
 * asks again with the same code and must get the same device with the same secret.
 */
const claimed = new Map(); // code -> { deviceId, secret, expiresAt, tokenHash, ids, ... }

function claimAgain(all, { code, token, ids, hardwareId, address }) {
    for (const [key, one] of claimed) if (one.expiresAt < Date.now()) claimed.delete(key);
    const earlier = claimed.get(code);
    if (!earlier) return null;
    if (earlier.tokenHash && (!token || hashSecret(String(token)) !== earlier.tokenHash)) {
        return null;
    }
    // The hardware id is easy to guess, so it only counts from the same address
    const sameBrowser =
        ids.length && earlier.ids.length
            ? ids.some(id => earlier.ids.includes(id))
            : !!hardwareId && hardwareId === earlier.hardwareId && address === earlier.address;
    const device = all.find(d => d.id === earlier.deviceId);
    // Paired once more or registered since then: that one is newer
    if (!sameBrowser || !device || device.secretHash !== hashSecret(earlier.secret)) return null;
    return { device, secret: earlier.secret };
}

async function claimLocked(all, /** @type {any} */ claim) {
    const { code, token, name, location, ids, hardwareId, address } = claim;
    const now = Date.now();
    const idx = all.findIndex(d => d.pairing && String(d.pairing.code) === code);
    if (idx === -1) return claimAgain(all, { code, token, ids, hardwareId, address });
    const exp = Date.parse(all[idx].pairing.expiresAt || 0) || 0;
    if (!exp || exp < now) return null;
    // If a tokenHash exists (newer codes), require matching token
    const storedTokenHash = all[idx].pairing && all[idx].pairing.tokenHash;
    const mustRequireToken = !!(all[idx].pairing && all[idx].pairing.requireToken);
    if (storedTokenHash && mustRequireToken) {
        if (!token) return null;
        const providedHash = hashSecret(String(token));
        if (providedHash !== storedTokenHash) return null;
    }
    // rotate secret and (optionally) update name/location
    const newSecret = crypto.randomBytes(32).toString('hex');
    all[idx] = {
        ...all[idx],
        secretHash: hashSecret(newSecret),
        name: name || all[idx].name,
        location: location || all[idx].location,
        // From now on the device is this browser, no longer the one that had it before
        installId: ids[0] || null,
        hardwareId: hardwareId || null,
        lastAddress: address,
        pairing: { lastPairedAt: new Date(now).toISOString() },
        updatedAt: new Date(now).toISOString(),
    };
    detachBrowser(all, all[idx]);
    await writeAll(all);
    claimed.set(code, {
        deviceId: all[idx].id,
        secret: newSecret,
        expiresAt: exp,
        tokenHash: mustRequireToken ? storedTokenHash : null,
        ids,
        hardwareId,
        address,
    });
    return { device: all[idx], secret: newSecret };
}

/** One browser is one device: another one it was before keeps its settings, but not the browser */
function detachBrowser(all, device) {
    if (!device.installId) return;
    all.forEach((other, i) => {
        if (other !== device && other.installId === device.installId) {
            all[i] = { ...other, installId: null };
        }
    });
}

async function revokePairingCode(id) {
    return mutate(all => revokeLocked(all, id));
}

async function revokeLocked(all, id) {
    const idx = all.findIndex(d => d.id === id);
    if (idx === -1) return false;
    const nowIso = new Date().toISOString();
    // Clear pairing details to immediately revoke
    const nextPairing = {};
    all[idx] = { ...all[idx], pairing: nextPairing, updatedAt: nowIso };
    await writeAll(all);
    return true;
}

async function getActivePairings() {
    const all = await readAll();
    const now = Date.now();
    const list = [];
    for (const d of all) {
        const p = d.pairing || {};
        const code = p.code ? String(p.code) : '';
        const exp = Date.parse(p.expiresAt || 0) || 0;
        if (code && exp && exp > now) {
            list.push({
                deviceId: d.id,
                name: d.name || '',
                location: d.location || '',
                code,
                expiresAt: new Date(exp).toISOString(),
                requireToken: !!p.requireToken,
                expiresInMs: Math.max(0, exp - now),
            });
        }
    }
    // Sort soonest-expiring first
    list.sort((a, b) => (a.expiresInMs || 0) - (b.expiresInMs || 0));
    return list;
}

/**
 * Update device heartbeat and status information
 * @param {string} id - Device identifier
 * @param {Object} params - Heartbeat parameters
 * @param {Object} [params.clientInfo] - Client information (browser, screen resolution, etc.)
 * @param {Object} [params.currentState] - Current device state
 * @param {string} [params.installId] - Installation ID
 * @param {Array<string>} [params.browserIds] - Ids of the reporting browser, the lasting one first
 * @param {string} [params.hardwareId] - Hardware ID
 * @param {string} [params.address] - Network address of the request
 * @returns {Promise<Object|null>} Updated device or null if not found
 */
async function updateHeartbeat(
    id,
    { clientInfo, currentState, installId, browserIds = [], hardwareId, address } = {}
) {
    const removed = [];
    const updated = await mutate(async all => {
        const device = all.find(d => d.id === id);
        if (!device) return null;
        const now = new Date().toISOString();
        const lasting = () =>
            JSON.stringify([
                all.length,
                device.installId,
                device.hardwareId,
                device.lastAddress,
                device.clientInfo,
            ]);
        const before = lasting();
        const firstReport = !device.lastSeenAt;
        device.lastSeenAt = now;
        device.status = 'online';
        if (address) device.lastAddress = plainAddress(address);

        // Bind a new installId and drop other devices that share it
        if (installId && device.installId !== installId) {
            device.installId = installId;
            const kept = all.filter(d => d === device || d.installId !== installId);
            removed.push(...all.filter(d => !kept.includes(d)));
            if (removed.length) all.splice(0, all.length, ...kept);
        }
        // It has the secret, so this browser is the device. Earlier versions did not store that when
        // a screen was connected with a code.
        const ids = browserIds.filter(Boolean);
        if (ids.length && !ids.includes(device.installId)) {
            device.installId = ids[0];
            detachBrowser(all, device);
        }
        // Two displays of one model share this id, so it never removes another device
        if (hardwareId) device.hardwareId = hardwareId;

        if (clientInfo) device.clientInfo = { ...device.clientInfo, ...clientInfo };
        if (currentState) device.currentState = { ...device.currentState, ...currentState };
        device.updatedAt = now;
        if (firstReport || lasting() !== before) await writeAll(all);
        else writeReportsLater();
        return describe(device);
    });

    removed.forEach(announceRemoval);
    // Emit device update event for MQTT and other listeners
    if (updated) deviceEvents.emit('device:updated', updated);

    return updated;
}

/**
 * Delete device and emit event
 * @param {string} id - Device identifier
 * @returns {Promise<boolean>} True if device was deleted
 */
async function deleteDevice(id) {
    const device = await mutate(async all => {
        const found = all.find(d => d.id === id);
        if (!found) return null;
        await writeAll(all.filter(d => d.id !== id));
        return found;
    });
    if (!device) return false;

    announceRemoval(device);
    return true;
}

/** To call for every device that has left the list, also when another device took its place */
function announceRemoval(device) {
    // Clear any queued commands for this device
    commandQueue.delete(device.id);
    // Emit deletion event for MQTT cleanup
    deviceEvents.emit('device:deleted', device);
}

const isConnected = device => !!require('./wsHub').isConnected(device.id);

/** What belongs to the browser of a screen, and not to the choices somebody made for it */
const ofBrowser = ({
    id,
    secretHash,
    installId = null,
    hardwareId = null,
    lastAddress = null,
    lastSeenAt = null,
    status,
    clientInfo = {},
    currentState = {},
    pairing = {},
}) => ({
    id,
    secretHash,
    installId,
    hardwareId,
    lastAddress,
    lastSeenAt,
    status,
    clientInfo,
    currentState,
    pairing,
});

/**
 * Merge multiple devices into one.
 * - Keeps the name, place, look and settings of the target, and fills empty ones from the others
 * - Unions tags (unique)
 * - Keeps the id and secret of the record that was in use last: the browser of that screen goes on
 *   with those, and would not be let in with any others
 * - Deletes the other records
 * Refuses when more than one is connected: those are different screens, and only one could go on.
 * @param {string} targetId
 * @param {string[]} sourceIds
 * @returns {Promise<{ok: boolean, merged: number, reason?: string, target?: any, removedIds: string[]}>}
 */
async function mergeDevices(targetId, sourceIds = []) {
    if (!targetId || !Array.isArray(sourceIds) || sourceIds.length === 0)
        return { ok: false, merged: 0, removedIds: [] };
    const { removed, ...result } = await mutate(all => mergeLocked(all, targetId, sourceIds));
    // MQTT has the id in its topics
    for (const device of removed) {
        announceRemoval(device);
    }
    if (result.target) deviceEvents.emit('device:patched', result.target);
    return { ...result, removedIds: removed.map(d => d.id) };
}

async function mergeLocked(all, targetId, sourceIds) {
    const existing = all.find(d => d.id === targetId);
    if (!existing) return { ok: false, merged: 0, removed: [] };
    const together = [existing, ...all.filter(d => d !== existing && sourceIds.includes(d.id))];
    if (together.filter(isConnected).length > 1)
        return { ok: false, merged: 0, reason: 'more_than_one_connected', removed: [] };
    // The target itself, unless another one is connected or was seen later
    const inUse =
        together.find(isConnected) ||
        together.reduce((last, d) => (lastSeenMs(d) > lastSeenMs(last) ? d : last));
    const nowIso = new Date().toISOString();
    let target = { ...existing };
    let mergedCount = 0;

    const uniq = arr => Array.from(new Set((arr || []).filter(Boolean)));
    const toTs = s => Date.parse(s || 0) || 0;

    for (const sid of sourceIds) {
        if (!sid || sid === targetId) continue;
        const sIdx = all.findIndex(d => d.id === sid);
        if (sIdx === -1) continue;
        const src = all[sIdx];

        // Merge simple fields
        if (!target.name && src.name) target.name = src.name;
        if (!target.location && src.location) target.location = src.location;

        // Merge identifiers conservatively: only fill missing
        if (!target.installId && src.installId) target.installId = src.installId;
        if (!target.hardwareId && src.hardwareId) target.hardwareId = src.hardwareId;

        // Union arrays
        target.tags = uniq([...(target.tags || []), ...(src.tags || [])]);

        // Prefer most recent currentState data
        try {
            const a = target.currentState || {};
            const b = src.currentState || {};
            // If src is more recent, take its fields when target is missing
            const ta = Math.max(toTs(target.updatedAt), toTs(target.lastSeenAt));
            const tb = Math.max(toTs(src.updatedAt), toTs(src.lastSeenAt));
            if (tb > ta) target.currentState = { ...a, ...b };
            else target.currentState = { ...b, ...a };
        } catch (_) {
            // keep target state
        }

        // Timestamps
        target.createdAt = new Date(
            Math.min(toTs(target.createdAt), toTs(src.createdAt) || Date.now())
        ).toISOString();
        target.updatedAt = new Date(
            Math.max(toTs(target.updatedAt), toTs(src.updatedAt) || 0)
        ).toISOString();
        if (toTs(src.lastSeenAt) > toTs(target.lastSeenAt)) target.lastSeenAt = src.lastSeenAt;

        // Delete src from list
        all.splice(sIdx, 1);
        mergedCount++;
    }

    if (inUse !== existing) target = { ...target, ...ofBrowser(inUse) };
    target.updatedAt = nowIso;
    // Removing sources shifts the list, so look the target up again
    all[all.findIndex(d => d.id === targetId)] = target;
    await writeAll(all);
    return {
        ok: true,
        merged: mergedCount,
        target: describe(target),
        removed: together.filter(d => d !== inUse),
    };
}

async function findByInstallId(installId) {
    if (!installId) return null;
    const found = (await readAll()).find(d => d.installId === installId);
    return found ? describe(found) : null;
}

/**
 * Find a device by its hardware id, for a browser that is not known (any more). Displays of one
 * model share that id, so this only finds a device when it is the only one with that id, was last
 * seen at the same address and is not in use by another browser.
 * @param {string} hardwareId
 * @param {string} [address] - Network address of the request
 * @returns {Promise<Object|null>}
 */
async function findByHardwareId(hardwareId, address) {
    if (!hardwareId) return null;
    const matches = (await readAll()).filter(d => d.hardwareId === hardwareId);
    const [device] = matches;
    if (matches.length !== 1 || !seenAt(device, address)) return null;
    if (device.installId && (isInUse(device) || require('./wsHub').isConnected(device.id))) {
        return null;
    }
    return describe(device);
}

function screensEqual(a, b) {
    if (!a || !b) return false;
    const aw = Number(a.w || a.width || 0);
    const ah = Number(a.h || a.height || 0);
    const ad = Number(a.dpr || a.scale || 1);
    const bw = Number(b.w || b.width || 0);
    const bh = Number(b.h || b.height || 0);
    const bd = Number(b.dpr || b.scale || 1);
    return aw === bw && ah === bh && ad === bd;
}

// Best-effort duplicate pruning to counter early multi-tab races
async function pruneLikelyDuplicates(
    { keepId, userAgent, screen, hardwareId, maxDelete = 5 } = /** @type {any} */ ({})
) {
    try {
        const all = await readAll();
        const keep = all.find(d => d.id === keepId);
        if (!keep) return { deleted: 0 };
        const kIid = keep.installId || null;
        const kHw = keep.hardwareId || hardwareId || null;
        const keyUA = userAgent || keep.clientInfo?.userAgent || null;
        const keyScreen = screen || keep.clientInfo?.screen || null;

        // Group candidates: same installId (if present) OR same UA+screen and missing installId
        const candidates = all
            .filter(d => d.id !== keepId)
            .filter(d => {
                // Strongest signal: same hardwareId
                if (kHw && d.hardwareId && d.hardwareId === kHw) return true;
                const sameInstall = kIid && d.installId && d.installId === kIid;
                const uaMatch = keyUA && d.clientInfo && d.clientInfo.userAgent === keyUA;
                const scMatch =
                    keyScreen && d.clientInfo && screensEqual(d.clientInfo.screen, keyScreen);
                const missingInstall = kIid && (!d.installId || d.installId === null);
                return sameInstall || (uaMatch && scMatch && (sameInstall || missingInstall));
            });

        if (!candidates.length) return { deleted: 0 };

        // Delete up to maxDelete oldest candidates, keep current keepId
        const sorted = candidates
            .map(d => ({
                d,
                ts: Date.parse(d.updatedAt || d.lastSeenAt || d.createdAt || 0) || 0,
            }))
            .sort((a, b) => a.ts - b.ts);

        const capped = Math.max(0, Math.min(maxDelete, sorted.length));
        const toDelete = sorted.slice(0, capped).map(x => x.d.id);
        let deleted = 0;
        for (const id of toDelete) {
            const ok = await deleteDevice(id);
            if (ok) deleted++;
        }
        // Metrics: record histogram-like event (best-effort)
        try {
            const metrics = require('./metrics');
            if (metrics && typeof metrics.recordRequest === 'function') {
                // Use a synthetic endpoint label for internal events
                metrics.recordRequest(
                    'INTERNAL',
                    `/devices/pruneLikelyDuplicates?deleted=${deleted}&capped=${capped}`.slice(
                        0,
                        200
                    ),
                    0,
                    200,
                    false
                );
            }
        } catch (_) {
            // ignore metrics errors
        }
        return { deleted };
    } catch (e) {
        try {
            logger.warn('[Devices] pruneLikelyDuplicates failed', e);
        } catch (_) {
            /* no-op */
        }
        return { deleted: 0 };
    }
}

// In-memory command queue
const commandQueue = new Map(); // id -> [{id,type,payload,ts}]
// A screen can stay away for months while a schedule keeps sending: only the last ones wait
const MAX_WAITING_COMMANDS = 50;

function queueCommand(id, cmd) {
    const list = commandQueue.get(id) || [];
    const cmdId = crypto.randomUUID();
    const entry = { id: cmdId, ...cmd, ts: Date.now() };
    list.push(entry);
    commandQueue.set(id, list.slice(-MAX_WAITING_COMMANDS));
    return entry;
}

function popCommands(id) {
    const list = commandQueue.get(id) || [];
    commandQueue.set(id, []);
    return list;
}

module.exports = {
    plainAddress,
    seenAt,
    isInUse,
    storePath,
    getAll,
    getById,
    registerDevice,
    proofFor,
    verifyDevice,
    patchDevice,
    updateHeartbeat,
    deleteDevice,
    findByInstallId,
    findByHardwareId,
    pruneLikelyDuplicates,
    queueCommand,
    popCommands,
    generatePairingCode,
    claimByPairingCode,
    revokePairingCode,
    getActivePairings,
    mergeDevices,
    flush,
    replaceFile,
    deviceEvents, // Export EventEmitter for MQTT and other integrations
};
