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
const crypto = require('crypto');
const EventEmitter = require('events');
const logger = require('./logger');
const SafeFileStore = require('./safeFileStore');

// Event emitter for device changes
const deviceEvents = new EventEmitter();

// In tests, isolate the device store per worker to avoid concurrent write contention
const testSuffix = process.env.NODE_ENV === 'test' ? `.test.${process.pid}` : '';
const defaultStore = path.join(__dirname, '..', `devices${testSuffix}.json`);
const storePath = process.env.DEVICES_STORE_PATH
    ? path.isAbsolute(process.env.DEVICES_STORE_PATH)
        ? process.env.DEVICES_STORE_PATH
        : path.join(__dirname, '..', process.env.DEVICES_STORE_PATH)
    : defaultStore;

// Initialize SafeFileStore for atomic writes and backup
// Disable locking in test environment to prevent test hangs
const fileStore = new SafeFileStore(storePath, {
    createBackup: true,
    indent: 2,
    useLocking: process.env.NODE_ENV !== 'test',
});

let writeQueue = Promise.resolve(); // settles after the last queued write; never rejects
let cache = null; // in-memory cache of devices
let loading = null; // shared promise while the store is being read from disk
let replacing = null; // pending while replaceFile() swaps the file on disk

async function readAll() {
    // Wait for a running replacement, so changes are applied to the new devices
    while (replacing) await replacing;
    if (cache) return cache;

    // Concurrent callers must share one array: with separate copies the last write would
    // drop the changes made in the others.
    if (!loading) {
        loading = loadFromDisk().finally(() => {
            loading = null;
        });
    }
    return loading;
}

async function loadFromDisk() {
    try {
        // SafeFileStore handles corruption detection and backup recovery
        const data = await fileStore.read();
        cache = data || [];

        if (!Array.isArray(cache)) {
            logger.warn(`[Devices] Store content is not an array, resetting`);
            cache = [];
        }

        // Migration: fully remove legacy "groups" field from devices.
        // Persist the scrubbed store once to avoid carrying dead fields indefinitely.
        // (Groups feature has been removed.)
        let modified = false;
        for (const d of cache) {
            if (d && Object.prototype.hasOwnProperty.call(d, 'groups')) {
                delete d.groups;
                modified = true;
            }
        }
        if (modified) {
            try {
                await fileStore.write(cache);
                logger.info('[Devices] Scrubbed legacy groups field from device store');
            } catch (e) {
                logger.warn('[Devices] Failed to persist groups scrub migration', {
                    error: e && e.message ? e.message : String(e),
                });
            }
        }
    } catch (error) {
        logger.error(`[Devices] Failed to read store, using empty array:`, error);
        cache = [];
    }

    return cache;
}

async function writeAll(devices) {
    cache = devices;
    const write = writeQueue.then(async () => {
        try {
            // SafeFileStore handles atomic writes, backup, and directory creation
            await fileStore.write(devices);
        } catch (error) {
            logger.error(`[Devices] Failed to write store:`, error);
            throw error;
        }
    });
    // The caller gets the error, but a failed write must not block the ones after it
    writeQueue = write.catch(() => {});
    return write;
}

/**
 * Reset in-memory cache so the next read comes from disk.
 * Does not stop writes that are already queued; use replaceFile() to swap the file safely.
 */
function resetCache() {
    cache = null;
}

/**
 * Replace the store file from outside this module (e.g. restore from a backup).
 * Queued writes finish first and new reads and changes wait until the file is replaced, so
 * heartbeats cannot write the old devices back over it. If `replace` fails, the current
 * devices stay active.
 * @param {() => Promise<any>} replace - Puts the new file in place; must not call this store
 * @returns {Promise<any>} Result of `replace`
 */
async function replaceFile(replace) {
    while (replacing) await replacing;
    let done = () => {};
    replacing = new Promise(resolve => {
        done = () => resolve(undefined);
    });
    try {
        if (loading) await loading;
        // Callers that already received the devices queue their write before this resumes
        await new Promise(resolve => setImmediate(resolve));
        await writeQueue;

        const result = await replace();
        resetCache();
        return result;
    } finally {
        replacing = null;
        done();
    }
}

function hashSecret(secret) {
    return 'sha256:' + crypto.createHash('sha256').update(secret).digest('hex');
}

/**
 * Get all registered devices
 * @returns {Promise<Array>} Array of all device objects
 */
async function getAll() {
    const all = await readAll();
    return all;
}

/**
 * Get device by ID
 * @param {string} id - Device identifier
 * @returns {Promise<Object|null>} Device object or null if not found
 */
async function getById(id) {
    const all = await readAll();
    return all.find(d => d.id === id) || null;
}

/**
 * Register new device or re-register existing device
 * Matches devices by hardwareId (preferred) or installId to avoid duplicates.
 * @param {Object} params - Registration parameters
 * @param {string} [params.name=''] - Device display name
 * @param {string} [params.location=''] - Device physical location
 * @param {string} [params.installId=null] - Browser installation ID
 * @param {string} [params.hardwareId=null] - Hardware identifier
 * @returns {Promise<Object>} Object with {device, secret}
 */
async function registerDevice({
    name = '',
    location = '',
    installId = null,
    hardwareId = null,
} = {}) {
    const all = await readAll();
    const now = new Date().toISOString();
    // Prefer existing match by hardwareId (cross-browser on same physical device)
    if (hardwareId) {
        const byHwIdx = all.findIndex(d => d.hardwareId && d.hardwareId === hardwareId);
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
            };
            await writeAll(all);
            return { device: all[existingIdx], secret: newSecret };
        }
    }

    const id = crypto.randomUUID();
    const secret = crypto.randomBytes(32).toString('hex');
    const device = {
        id,
        installId: installId || null,
        hardwareId: hardwareId || null,
        secretHash: hashSecret(secret),
        name,
        location,
        tags: [],
        createdAt: now,
        updatedAt: now,
        lastSeenAt: null,
        status: 'unknown',
        clientInfo: {},
        profileId: null, // Reference to device profile
        currentState: {},
        pairing: {},
    };
    all.push(device);
    await writeAll(all);

    // Emit device registered event for MQTT
    deviceEvents.emit('device:registered', device);

    return { device, secret };
}

async function verifyDevice(id, secret) {
    const d = await getById(id);
    if (!d) return false;
    return d.secretHash === hashSecret(secret);
}

async function patchDevice(id, patch) {
    const all = await readAll();
    const idx = all.findIndex(d => d.id === id);
    if (idx === -1) return null;
    const now = new Date().toISOString();
    all[idx] = { ...all[idx], ...patch, updatedAt: now };
    await writeAll(all);

    // Emit device patched event for MQTT
    deviceEvents.emit('device:patched', all[idx]);

    return all[idx];
}

function genPairCode(len = 6) {
    // Numeric code, easy to read/type
    let s = '';
    for (let i = 0; i < len; i++) s += Math.floor(Math.random() * 10).toString();
    return s;
}

async function generatePairingCode(id, { ttlMs = 10 * 60 * 1000, requireToken = true } = {}) {
    const all = await readAll();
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

async function claimByPairingCode({ code, token, name, location } = /** @type {any} */ ({})) {
    if (!code) return null;
    const all = await readAll();
    const now = Date.now();
    const codeStr = String(code).trim();
    const idx = all.findIndex(d => d.pairing && String(d.pairing.code) === codeStr);
    if (idx === -1) return null;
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
        pairing: { lastPairedAt: new Date(now).toISOString() },
        updatedAt: new Date(now).toISOString(),
    };
    await writeAll(all);
    return { device: all[idx], secret: newSecret };
}

async function revokePairingCode(id) {
    const all = await readAll();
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
 * @param {string} [params.hardwareId] - Hardware ID
 * @returns {Promise<Object|null>} Updated device or null if not found
 */
async function updateHeartbeat(id, { clientInfo, currentState, installId, hardwareId } = {}) {
    const all = await readAll();
    const idx = all.findIndex(d => d.id === id);
    if (idx === -1) return null;
    const now = new Date().toISOString();
    all[idx].lastSeenAt = now;
    all[idx].status = 'online';
    // Bind or update installId if provided and different
    if (installId && all[idx].installId !== installId) {
        all[idx].installId = installId;
        // Remove any other devices with the same installId, keep current
        const currentId = all[idx].id;
        const filtered = all.filter((d, i) => i === idx || d.installId !== installId);
        // Rebuild array while preserving current device
        if (filtered.length !== all.length) {
            // Ensure current device present
            const current = all[idx];
            all.length = 0;
            for (const d of filtered) all.push(d);
            // Guarantee current device is in list
            if (!all.find(d => d.id === currentId)) all.push(current);
        }
    }
    // Bind or update hardwareId; prune others sharing same hardwareId
    if (hardwareId && all[idx].hardwareId !== hardwareId) {
        all[idx].hardwareId = hardwareId;
        const currentId = all[idx].id;
        const filtered = all.filter((d, i) => i === idx || d.hardwareId !== hardwareId);
        if (filtered.length !== all.length) {
            const current = all[idx];
            all.length = 0;
            for (const d of filtered) all.push(d);
            if (!all.find(d => d.id === currentId)) all.push(current);
        }
    }
    if (clientInfo) all[idx].clientInfo = { ...all[idx].clientInfo, ...clientInfo };
    if (currentState) all[idx].currentState = { ...all[idx].currentState, ...currentState };
    all[idx].updatedAt = now;
    await writeAll(all);

    // Emit device update event for MQTT and other listeners
    deviceEvents.emit('device:updated', all[idx]);

    return all[idx];
}

/**
 * Delete device and emit event
 * @param {string} id - Device identifier
 * @returns {Promise<boolean>} True if device was deleted
 */
async function deleteDevice(id) {
    const all = await readAll();
    const device = all.find(d => d.id === id);

    // Before deleting, clear hardwareId to prevent auto-recovery via registerDevice
    if (device && device.hardwareId) {
        const idx = all.findIndex(d => d.id === id);
        if (idx !== -1) {
            all[idx] = { ...all[idx], hardwareId: null };
            await writeAll(all);
        }
    }

    // Read again: the store may have been replaced during the write above
    const current = await readAll();
    const next = current.filter(d => d.id !== id);
    const removed = next.length !== current.length;
    if (removed) {
        await writeAll(next);
        // Clear any queued commands for this device
        try {
            commandQueue.delete(id);
        } catch (_) {
            /* no-op */
        }
        // Emit deletion event for MQTT cleanup
        if (device) {
            deviceEvents.emit('device:deleted', device);
        }
    }
    return removed;
}

/**
 * Merge multiple devices into a target device record.
 * - Keeps target id and secretHash intact
 * - Merges name/location if target fields are empty
 * - Unions tags (unique)
 * - Copies non-null installId/hardwareId if target missing
 * - Preserves the newest timestamps (createdAt lowest, updatedAt/lastSeenAt highest)
 * - Deletes source device records after merge
 */
async function mergeDevices(targetId, sourceIds = []) {
    if (!targetId || !Array.isArray(sourceIds) || sourceIds.length === 0)
        return { ok: false, merged: 0 };
    const all = await readAll();
    const tIdx = all.findIndex(d => d.id === targetId);
    if (tIdx === -1) return { ok: false, merged: 0 };
    const nowIso = new Date().toISOString();
    const target = { ...all[tIdx] };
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

    target.updatedAt = nowIso;
    all[tIdx] = target;
    await writeAll(all);
    return { ok: true, merged: mergedCount, target };
}

async function findByInstallId(installId) {
    if (!installId) return null;
    const all = await readAll();
    return all.find(d => d.installId === installId) || null;
}

async function findByHardwareId(hardwareId) {
    if (!hardwareId) return null;
    const all = await readAll();
    return all.find(d => d.hardwareId === hardwareId) || null;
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

function queueCommand(id, cmd) {
    const list = commandQueue.get(id) || [];
    const cmdId = crypto.randomUUID();
    const entry = { id: cmdId, ...cmd, ts: Date.now() };
    list.push(entry);
    commandQueue.set(id, list);
    return entry;
}

function popCommands(id) {
    const list = commandQueue.get(id) || [];
    commandQueue.set(id, []);
    return list;
}

module.exports = {
    storePath,
    getAll,
    getById,
    registerDevice,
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
    resetCache,
    replaceFile,
    deviceEvents, // Export EventEmitter for MQTT and other integrations
};
