const path = require('path');
const crypto = require('crypto');
const SafeFileStore = require('./safeFileStore');
const deviceStore = require('./deviceStore');

/**
 * Device Profiles Store
 *
 * Manages device profiles - reusable settings bundles that can be assigned to devices.
 * Replaces the legacy device organization + presets model with a simpler, more powerful system.
 */

// Determine store path with test isolation
let resolvedProfilesPath;
if (process.env.PROFILES_STORE_PATH) {
    resolvedProfilesPath = path.isAbsolute(process.env.PROFILES_STORE_PATH)
        ? process.env.PROFILES_STORE_PATH
        : path.join(__dirname, '..', process.env.PROFILES_STORE_PATH);
} else if (process.env.NODE_ENV === 'test') {
    resolvedProfilesPath = path.join(__dirname, '..', 'profiles.test.json');
} else {
    resolvedProfilesPath = path.join(__dirname, '..', 'profiles.json');
}
const storePath = resolvedProfilesPath;

// Initialize SafeFileStore for atomic writes and backup
const fileStore = new SafeFileStore(storePath, {
    createBackup: true,
    indent: 2,
    useLocking: process.env.NODE_ENV !== 'test',
});

let writeQueue = Promise.resolve(); // settles after the last queued write; never rejects
let cache = null; // in-memory cache of profiles
let loading = null; // shared promise while the store is being read from disk

/**
 * Read all profiles from disk (uses cache if available)
 * @returns {Promise<Array>} Array of profile objects
 */
async function readAll() {
    // Concurrent callers must share one array: with separate copies the last write would
    // drop the changes made in the others. Read again if resetCache() discarded the load.
    while (!cache) {
        if (!loading) loading = loadFromDisk();
        await loading;
    }
    return cache;
}

/**
 * Read all profiles from disk into the cache
 * @returns {Promise<void>}
 */
function loadFromDisk() {
    const load = fileStore
        .read()
        .catch(() => [])
        .then(data => {
            // resetCache() was called during the read, so this data may be outdated
            if (loading !== load) return;
            cache = Array.isArray(data) ? data : [];
            loading = null;
        });
    return load;
}

/**
 * Write all profiles to disk (atomic with backup)
 * @param {Array} profiles - Array of profile objects
 * @returns {Promise<void>}
 */
async function writeAll(profiles) {
    cache = profiles;
    const write = writeQueue.then(async () => {
        await fileStore.write(profiles);
    });
    // The caller gets the error, but a failed write must not block the ones after it
    writeQueue = write.catch(() => {});
    return write;
}

/**
 * Get all profiles
 * @returns {Promise<Array>} Array of all profiles
 */
async function getAll() {
    return readAll();
}

/**
 * Get a profile by ID
 * @param {string} id - Profile ID
 * @returns {Promise<Object|null>} Profile object or null
 */
async function getById(id) {
    const all = await readAll();
    return all.find(p => p.id === id) || null;
}

/**
 * Create a new profile
 * @param {Object} data - Profile data
 * @param {string} [data.id] - Optional custom ID (auto-generated if not provided)
 * @param {string} [data.name] - Profile name
 * @param {string} [data.description] - Profile description
 * @param {Object} [data.settings] - Settings object to apply when profile is active
 * @returns {Promise<Object>} Created profile
 * @throws {Error} If profile with ID already exists
 */
async function createProfile({ id = '', name = '', description = '', settings = {} } = {}) {
    const all = await readAll();
    const now = new Date().toISOString();
    const pid = (id || '').toString().trim() || crypto.randomUUID();

    if (all.some(p => p.id === pid)) {
        throw new Error('profile_exists');
    }

    const profile = {
        id: pid,
        name: name.toString().slice(0, 256),
        description: description.toString().slice(0, 1024),
        settings: settings && typeof settings === 'object' ? settings : {},
        createdAt: now,
        updatedAt: now,
    };

    all.push(profile);
    await writeAll(all);
    return profile;
}

/**
 * Update a profile
 * @param {string} id - Profile ID
 * @param {Object} patch - Fields to update
 * @returns {Promise<Object|null>} Updated profile or null if not found
 */
async function patchProfile(id, patch = {}) {
    const all = await readAll();
    const idx = all.findIndex(p => p.id === id);

    if (idx === -1) return null;

    const now = new Date().toISOString();
    const allowed = ['name', 'description', 'settings'];
    const update = {};

    for (const k of allowed) {
        if (k in patch) update[k] = patch[k];
    }

    // Sanitize settings if provided
    if ('settings' in update) {
        update.settings =
            update.settings && typeof update.settings === 'object'
                ? update.settings
                : all[idx].settings || {};
    }

    all[idx] = { ...all[idx], ...update, updatedAt: now };
    await writeAll(all);
    return all[idx];
}

/**
 * Delete a profile
 * @param {string} id - Profile ID
 * @returns {Promise<boolean>} True if deleted, false if not found
 */
async function deleteProfile(id) {
    const all = await readAll();
    const next = all.filter(p => p.id !== id);

    if (next.length === all.length) return false;

    await writeAll(next);

    // Clear profileId from all devices that had this profile assigned
    try {
        const devices = await deviceStore.getAll();
        const affectedDevices = devices.filter(d => d.profileId === id);
        for (const device of affectedDevices) {
            await deviceStore.patchDevice(device.id, { profileId: null });
        }
    } catch (_err) {
        // Log but don't fail profile deletion if device cleanup fails
        console.error('[profilesStore] Failed to clear profileId from devices:', _err?.message);
    }

    return true;
}

/**
 * Reset in-memory cache so the next read comes from disk; a load that is still running is discarded
 * (used after profiles.json is restored from a backup, and in tests)
 */
function resetCache() {
    cache = null;
    loading = null;
}

module.exports = {
    storePath,
    getAll,
    getById,
    createProfile,
    patchProfile,
    deleteProfile,
    resetCache,
};
