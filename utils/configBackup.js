// Utilities for managing configuration backups (create/list/cleanup/restore) and schedule
const fsp = require('fs').promises;
const path = require('path');
const { DATA_DIR } = require('../config/paths');
const { auditLog } = require('./auditLogger');
const { FILE_MODE, replaceFileSync, restrictFile } = require('./privateFiles');
const fileLocks = require('./fileLocks');

// Only for tests: another folder for the files that are copied and for the copies. It does not move
// the backups of an installation; for a folder of their own see config/paths.js.
const ROOT = process.env.POSTERRAMA_BACKUP_ROOT
    ? path.resolve(String(process.env.POSTERRAMA_BACKUP_ROOT))
    : DATA_DIR;
const BACKUP_DIR = path.join(ROOT, 'backups', 'config');
const CONFIG_FILE = path.join(ROOT, 'config.json');

// Whitelisted config files at repo root
const FILE_WHITELIST = [
    // Core user configuration
    'config.json',
    // Legacy: presets were replaced by profiles, but older backups may still contain this file
    'device-presets.json',
    // User data mappings
    'devices.json',
    'profiles.json',
    // The licence of Front Row and what was chosen for it
    'front-row.json',
    // Secrets and API keys
    '.env',
];

async function ensureDir(dir) {
    try {
        await fsp.mkdir(dir, { recursive: true });
    } catch (_) {
        /* ignore mkdir error (race condition not critical) */
    }
}

function nowId(d = new Date()) {
    const pad = n => String(n).padStart(2, '0');
    const id = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    return id;
}

async function statIfExists(filePath) {
    try {
        return await fsp.stat(filePath);
    } catch (_) {
        return null;
    }
}

/**
 * Directory of an existing backup. IDs come from the admin API, so anything that is not an ID we
 * hand out ourselves (such as '../..') is refused.
 */
async function resolveBackupDir(backupId) {
    const id = String(backupId);
    if (!/^\d{8}-\d{6}(-pre-restore)*$/.test(id)) throw new Error('Backup not found');
    const dir = path.join(BACKUP_DIR, id);
    const st = await statIfExists(dir);
    if (!st || !st.isDirectory()) throw new Error('Backup not found');
    return dir;
}

/** A backup that is being made. When that fails it must not count as one. */
const UNFINISHED = /^\.unfinished-/;

async function createBackup(options = {}) {
    await ensureDir(BACKUP_DIR);
    let at = Date.now();
    while (await statIfExists(path.join(BACKUP_DIR, nowId(new Date(at))))) at += 1000;
    const id = nowId(new Date(at));
    const dir = await fsp.mkdtemp(path.join(BACKUP_DIR, '.unfinished-'));
    try {
        const meta = await fillBackup(id, dir, options);
        await fsp.rename(dir, path.join(BACKUP_DIR, id));
        auditLog(
            'backup.created',
            {
                backupId: id,
                label: meta.label,
                files: meta.files.length,
                trigger: options.label?.includes('Auto-backup') ? 'auto' : 'manual',
            },
            options.auditContext
        );
        return meta;
    } catch (error) {
        await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
        throw error;
    }
}

async function fillBackup(id, dir, options) {
    const files = [];
    for (const name of FILE_WHITELIST) {
        const src = path.join(ROOT, name);
        const st = await statIfExists(src);
        if (!st || !st.isFile()) continue;
        const dst = path.join(dir, name);
        await ensureDir(path.dirname(dst));
        await fsp.copyFile(src, dst);
        await restrictFile(dst);
        files.push({ name, size: st.size });
    }
    const meta = {
        id,
        createdAt: new Date().toISOString(),
        files,
        label: options.label ? String(options.label).slice(0, 100) : undefined,
        note: options.note ? String(options.note).slice(0, 500) : undefined,
    };
    // Remove undefined fields for cleaner JSON
    if (meta.label === undefined) delete meta.label;
    if (meta.note === undefined) delete meta.note;
    await fsp.writeFile(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2), {
        encoding: 'utf8',
        mode: FILE_MODE,
    });
    return meta;
}

async function listBackups() {
    await ensureDir(BACKUP_DIR);
    const entries = await fsp.readdir(BACKUP_DIR).catch(() => []);
    const items = [];
    for (const id of entries.filter(name => !UNFINISHED.test(name))) {
        const dir = path.join(BACKUP_DIR, id);
        const st = await statIfExists(dir);
        if (!st || !st.isDirectory()) continue;
        let meta = null;
        try {
            const m = await fsp.readFile(path.join(dir, 'meta.json'), 'utf8');
            meta = JSON.parse(m);
        } catch (_) {
            /* ignore malformed/missing meta.json */
        }
        const files = [];
        for (const name of FILE_WHITELIST) {
            const fp = path.join(dir, name);
            const fst = await statIfExists(fp);
            if (fst && fst.isFile()) files.push({ name, size: fst.size });
        }
        // Calculate total size from all files
        const sizeBytes = files.reduce((sum, f) => sum + (f.size || 0), 0);

        const item = {
            id,
            createdAt: meta?.createdAt || new Date(st.mtimeMs).toISOString(),
            sizeBytes,
            files,
        };
        // Include label and note if present (backwards compatible)
        if (meta?.label) item.label = meta.label;
        if (meta?.note) item.note = meta.note;
        items.push(item);
    }
    // Newest first
    items.sort((a, b) => String(b.id).localeCompare(String(a.id)));
    return items;
}

async function cleanupOldBackups(keep = 5, maxAgeDays = 0) {
    await ensureDir(BACKUP_DIR);
    const list = await listBackups();

    // Determine backups to delete based on count and/or age
    const toDelete = [];
    const now = Date.now();
    // Left behind by a process that was stopped halfway
    for (const name of await fsp.readdir(BACKUP_DIR).catch(() => []))
        if (UNFINISHED.test(name)) {
            const dir = path.join(BACKUP_DIR, name);
            const st = await statIfExists(dir);
            if (st && now - st.mtimeMs > 60 * 60 * 1000)
                await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
        }
    const maxAgeMs = Number(maxAgeDays) > 0 ? Number(maxAgeDays) * 24 * 60 * 60 * 1000 : 0;

    for (let i = 0; i < list.length; i++) {
        const backup = list[i];
        const shouldDeleteByCount = i >= keep; // Beyond keep threshold

        let shouldDeleteByAge = false;
        if (maxAgeMs > 0) {
            try {
                const createdAt = new Date(backup.createdAt).getTime();
                shouldDeleteByAge = now - createdAt > maxAgeMs;
            } catch (_) {
                /* invalid date; skip age check */
            }
        }

        // Delete if either condition is met
        if (shouldDeleteByCount || shouldDeleteByAge) {
            toDelete.push(backup);
        }
    }

    let deleted = 0;
    for (const b of toDelete) {
        const dir = path.join(BACKUP_DIR, b.id);
        try {
            await fsp.rm(dir, { recursive: true, force: true });
            deleted++;
            auditLog('backup.deleted', { backupId: b.id, reason: 'cleanup' });
        } catch (_) {
            /* ignore delete failure; continue */
        }
    }

    if (deleted > 0) {
        auditLog('backup.cleanup', { deleted, kept: list.length - deleted, keep, maxAgeDays });
    }

    return { deleted, kept: list.length - deleted };
}

/** Posterrama does not start with a config.json that is damaged or has values out of range */
async function assertUsableConfig(file) {
    let restored;
    try {
        restored = JSON.parse(await fsp.readFile(file, 'utf8'));
    } catch (error) {
        throw new Error(`The config.json in this backup is damaged: ${error.message}`, {
            cause: error,
        });
    }
    const { checkConfigRanges } = require('../config/range-validation');
    const { errors, startupErrors } = checkConfigRanges(restored, null);
    if (errors.length || startupErrors.length) {
        const details = [
            ...errors.map(e => `${e.field} ${e.message}`),
            ...startupErrors.slice(0, 10),
        ].join('; ');
        throw new Error(`The config.json in this backup cannot be used: ${details}`);
    }
}

// The safety copy that was made last. The admin puts a backup back file by file, and what those
// files replace belongs together in one folder.
let lastSafety = { dir: '', backupId: '', at: 0 };

/** Folder for a safety copy of a file. Never one that holds that file already. */
async function safetyCopyDir(backupId, fileName) {
    const now = Date.now();
    const sameAction =
        lastSafety.backupId === String(backupId) && Math.abs(now - lastSafety.at) < 60 * 1000;
    if (
        sameAction &&
        (await statIfExists(lastSafety.dir)) &&
        !(await statIfExists(path.join(lastSafety.dir, fileName)))
    ) {
        return lastSafety.dir;
    }
    let dir;
    let at = now;
    do {
        dir = path.join(BACKUP_DIR, `${nowId(new Date(at))}-pre-restore`);
        at += 1000;
    } while (await statIfExists(dir));
    await ensureDir(dir);
    lastSafety = { dir, backupId: String(backupId), at: now };
    return dir;
}

async function restoreFile(backupId, fileName, auditContext) {
    const lock = { 'config.json': fileLocks.configFile, '.env': fileLocks.envFile }[fileName];
    const restore = () => restoreFileNow(backupId, fileName, auditContext);
    return lock ? lock.run(restore) : restore();
}

async function restoreFileNow(backupId, fileName, auditContext) {
    if (!FILE_WHITELIST.includes(fileName)) {
        throw new Error('File not allowed');
    }
    const dir = await resolveBackupDir(backupId);
    const src = path.join(dir, fileName);
    const srcSt = await statIfExists(src);
    if (!srcSt || !srcSt.isFile()) throw new Error('File not found in backup');
    if (fileName === 'config.json') await assertUsableConfig(src);
    const dst = path.join(ROOT, fileName);
    await ensureDir(path.dirname(dst));
    // Make an implicit safety copy of current file if exists
    const curSt = await statIfExists(dst);
    if (curSt && curSt.isFile()) {
        try {
            const safedir = await safetyCopyDir(backupId, fileName);
            await fsp.copyFile(dst, path.join(safedir, fileName));
            await restrictFile(path.join(safedir, fileName));
        } catch (cause) {
            // What is there now would be gone for good
            throw new Error(
                `Nothing was put back: the current ${fileName} could not be copied first (${cause.message})`,
                { cause }
            );
        }
    }
    replaceFileSync(dst, await fsp.readFile(src));

    auditLog('backup.restored', { backupId, fileName }, auditContext);

    return { ok: true };
}
async function deleteBackup(backupId, auditContext) {
    const dir = await resolveBackupDir(backupId);
    await fsp.rm(dir, { recursive: true, force: true });

    auditLog('backup.deleted', { backupId, reason: 'manual' }, auditContext);

    return { ok: true };
}
async function updateBackupMetadata(backupId, updates = {}) {
    const dir = await resolveBackupDir(backupId);

    const metaPath = path.join(dir, 'meta.json');
    let meta;
    try {
        const raw = await fsp.readFile(metaPath, 'utf8');
        meta = JSON.parse(raw);
    } catch (_) {
        // If meta.json doesn't exist, create minimal metadata
        meta = {
            id: backupId,
            createdAt: new Date((await fsp.stat(dir)).mtimeMs).toISOString(),
            files: [],
            label: '',
            note: '',
        };
    }

    // Update label and note (null/empty removes them)
    if ('label' in updates) {
        if (updates.label && String(updates.label).trim()) {
            meta.label = String(updates.label).slice(0, 100);
        } else {
            delete meta.label;
        }
    }
    if ('note' in updates) {
        if (updates.note && String(updates.note).trim()) {
            meta.note = String(updates.note).slice(0, 500);
        } else {
            delete meta.note;
        }
    }

    await fsp.writeFile(metaPath, JSON.stringify(meta, null, 2), {
        encoding: 'utf8',
        mode: FILE_MODE,
    });
    return meta;
}

async function readScheduleConfig() {
    try {
        const raw = await fsp.readFile(CONFIG_FILE, 'utf8');
        const config = JSON.parse(raw);
        const backups = config.backups || {};
        return {
            enabled: backups.enabled !== false,
            time: backups.time || '03:30',
            retention: Number.isFinite(backups.retention) ? backups.retention : 5,
            retentionDays: Number.isFinite(backups.retentionDays) ? backups.retentionDays : 0,
        };
    } catch (_) {
        return { enabled: true, time: '03:30', retention: 5, retentionDays: 0 };
    }
}

async function writeScheduleConfig(cfg) {
    return fileLocks.configFile.run(() => writeScheduleConfigNow(cfg));
}

async function writeScheduleConfigNow(cfg) {
    if (cfg?.time && !/^([01]?\d|2[0-3]):[0-5]\d$/.test(cfg.time)) {
        throw new Error('time must be between 00:00 and 23:59');
    }
    for (const field of ['retention', 'retentionDays']) {
        if (cfg?.[field] != null && !Number.isFinite(Number(cfg[field]))) {
            throw new Error(`${field} must be a number`);
        }
    }
    const backupConfig = {
        enabled: cfg && cfg.enabled !== false,
        time: (cfg && cfg.time) || '03:30',
        retention: Math.max(
            1,
            Math.min(60, Number(cfg && cfg.retention != null ? cfg.retention : 5))
        ),
        retentionDays: Math.max(
            0,
            Math.min(365, Number(cfg && cfg.retentionDays != null ? cfg.retentionDays : 0))
        ),
    };

    // Read current config.json and update backups section
    let config = {};
    try {
        config = JSON.parse(await fsp.readFile(CONFIG_FILE, 'utf8'));
    } catch (error) {
        // Without a config.json there is nothing to lose. Any other problem must not replace a
        // damaged or unreadable config with one that only holds the schedule.
        if (error.code !== 'ENOENT') {
            throw new Error(
                `Backup schedule not saved: cannot read config.json (${error.message})`,
                { cause: error }
            );
        }
    }

    config.backups = backupConfig;
    const tempFile = `${CONFIG_FILE}.${process.pid}.${Date.now()}.tmp`;
    try {
        await fsp.writeFile(tempFile, JSON.stringify(config, null, 2), {
            encoding: 'utf8',
            mode: FILE_MODE,
        });
        await fsp.rename(tempFile, CONFIG_FILE);
    } catch (error) {
        await fsp.rm(tempFile, { force: true }).catch(() => {});
        // A single file mounted into a container cannot be replaced, only overwritten
        if (error.code !== 'EBUSY' && error.code !== 'EXDEV') throw error;
        await fsp.writeFile(CONFIG_FILE, JSON.stringify(config, null, 2), 'utf8');
    }
    return backupConfig;
}

module.exports = {
    FILE_WHITELIST,
    createBackup,
    listBackups,
    cleanupOldBackups,
    restoreFile,
    deleteBackup,
    updateBackupMetadata,
    readScheduleConfig,
    writeScheduleConfig,
};
