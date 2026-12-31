const path = require('path');
const { DATA_DIR } = require('../config/paths');
const crypto = require('crypto');
const SafeFileStore = require('./safeFileStore');
const deviceStore = require('./deviceStore');
const { createMutex } = require('./asyncMutex');
const { tidy } = require('./choices-before');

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
        : path.join(DATA_DIR, process.env.PROFILES_STORE_PATH);
} else if (process.env.NODE_ENV === 'test') {
    resolvedProfilesPath = path.join(DATA_DIR, 'profiles.test.json');
} else {
    resolvedProfilesPath = path.join(DATA_DIR, 'profiles.json');
}
const storePath = resolvedProfilesPath;

// Initialize SafeFileStore for atomic writes and backup
const fileStore = new SafeFileStore(storePath, {
    createBackup: true,
    indent: 2,
    useLocking: process.env.NODE_ENV !== 'test',
});

// Serializes every read-modify-write section, so concurrent changes cannot overwrite each other
const mutex = createMutex();
let cache = null; // in-memory cache of profiles
let loadPromise = null; // shared by concurrent first reads
let replacing = null; // pending while replaceFile() swaps the file on disk

/**
 * Load profiles from disk (uses cache if available). Rejects when the file exists but cannot be
 * read, so a temporary read problem is never mistaken for an empty store and written back.
 * @returns {Promise<Array>} Array of profile objects
 */
async function loadCache() {
    if (cache) return cache;
    if (!loadPromise) {
        loadPromise = fileStore
            .read()
            .then(data => {
                cache = Array.isArray(data) ? data : [];
                for (const profile of cache) tidy(profile?.settings?.cinema);
                return cache;
            })
            .finally(() => {
                loadPromise = null;
            });
    }
    return loadPromise;
}

/**
 * Read-only access: an unreadable store is reported and treated as empty, but never cached.
 * @returns {Promise<Array>} Array of profile objects
 */
async function readAll() {
    while (replacing) await replacing;
    try {
        return await loadCache();
    } catch (error) {
        console.error('[profilesStore] Failed to read store:', error?.message);
        return [];
    }
}

/**
 * Write all profiles to disk (atomic with backup). Only call from inside a mutate() callback.
 * @param {Array} profiles - Array of profile objects
 * @returns {Promise<void>}
 */
async function writeAll(profiles) {
    cache = profiles;
    await fileStore.write(profiles);
}

/**
 * Run a read-modify-write section exclusively.
 * @param {(all: Array<any>) => Promise<any>} fn - Receives the current profile list
 */
function mutate(fn) {
    return mutex.run(async () => fn(await loadCache()));
}

/**
 * Resolves when all pending changes have been written (or have failed). Use before shutdown.
 * @returns {Promise<void>}
 */
function flush() {
    return mutex.idle();
}

/**
 * Replace the store file from outside this module (e.g. restore from a backup).
 * Changes requested earlier are written first; new reads and changes wait until the file is
 * replaced and then use the new profiles, so they cannot write the old ones back over it.
 * If `replace` fails, the current profiles stay active.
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
    return mutate(async all => {
        const now = new Date().toISOString();
        const pid = (id || '').toString().trim() || crypto.randomUUID();

        if (all.some(p => p.id === pid)) {
            throw new Error('profile_exists');
        }

        const profile = {
            id: pid,
            name: String(name ?? '').slice(0, 256),
            description: String(description ?? '').slice(0, 1024),
            settings: settings && typeof settings === 'object' ? settings : {},
            createdAt: now,
            updatedAt: now,
        };

        all.push(profile);
        await writeAll(all);
        return profile;
    });
}

/**
 * Update a profile
 * @param {string} id - Profile ID
 * @param {Object} patch - Fields to update
 * @returns {Promise<Object|null>} Updated profile or null if not found
 */
async function patchProfile(id, patch = {}) {
    return mutate(async all => {
        const idx = all.findIndex(p => p.id === id);

        if (idx === -1) return null;

        const now = new Date().toISOString();
        const allowed = ['name', 'description', 'settings'];
        const update = {};

        for (const k of allowed) {
            if (k in patch) update[k] = patch[k];
        }
        for (const k of ['name', 'description']) if (update[k] === null) update[k] = '';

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
    });
}

/**
 * Delete a profile
 * @param {string} id - Profile ID
 * @returns {Promise<boolean>} True if deleted, false if not found
 */
async function deleteProfile(id) {
    const removed = await mutate(async all => {
        const next = all.filter(p => p.id !== id);
        if (next.length === all.length) return false;
        await writeAll(next);
        return true;
    });
    if (!removed) return false;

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
 * Reset in-memory cache so the next read comes from disk.
 * Does not stop changes that are already queued; use replaceFile() to swap the file safely.
 */
function resetCache() {
    cache = null;
}

module.exports = {
    storePath,
    getAll,
    getById,
    createProfile,
    patchProfile,
    deleteProfile,
    resetCache,
    flush,
    replaceFile,
};
