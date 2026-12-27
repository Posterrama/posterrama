/**
 * Restoring profiles.json through the API must also refresh the in-memory profile cache.
 * Uses the real backup utilities and profiles store against an isolated temp root.
 */

const os = require('os');
const path = require('path');
const fs = require('fs').promises;
const express = require('express');
const request = require('supertest');

jest.mock('../../utils/auditLogger', () => ({
    auditLog: jest.fn(),
    getAuditContext: jest.fn(() => ({})),
}));

describe('POST /api/admin/config-backups/restore (profiles.json)', () => {
    const originalEnv = {
        POSTERRAMA_BACKUP_ROOT: process.env.POSTERRAMA_BACKUP_ROOT,
        PROFILES_STORE_PATH: process.env.PROFILES_STORE_PATH,
    };
    let root;
    let app;
    let profilesStore;
    let cacheManager;

    beforeEach(async () => {
        jest.resetModules();
        root = await fs.mkdtemp(path.join(os.tmpdir(), 'posterrama-restore-profiles-'));
        process.env.POSTERRAMA_BACKUP_ROOT = root;
        process.env.PROFILES_STORE_PATH = path.join(root, 'profiles.json');
        await fs.writeFile(path.join(root, 'config.json'), '{"mediaServers":[]}');

        const backup = require('../../utils/configBackup');
        profilesStore = require('../../utils/profilesStore');
        cacheManager = { clear: jest.fn() };

        app = express();
        app.use(express.json());
        app.use(
            require('../../routes/config-backups')({
                isAuthenticated: (req, res, next) => next(),
                logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
                CFG_FILES: backup.FILE_WHITELIST,
                cfgListBackups: backup.listBackups,
                cfgCreateBackup: backup.createBackup,
                cfgCleanupOld: backup.cleanupOldBackups,
                cfgRestoreFile: backup.restoreFile,
                cfgDeleteBackup: backup.deleteBackup,
                cfgUpdateBackupMeta: backup.updateBackupMetadata,
                cfgReadSchedule: backup.readScheduleConfig,
                cfgWriteSchedule: backup.writeScheduleConfig,
                broadcastAdminEvent: jest.fn(),
                profilesStore,
                cacheManager,
            })
        );
    });

    afterEach(async () => {
        for (const [key, value] of Object.entries(originalEnv)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        await fs.rm(root, { recursive: true, force: true });
    });

    async function backupThenChange() {
        await profilesStore.createProfile({ id: 'tv', name: 'Original' });
        const { body } = await request(app).post('/api/admin/config-backups').expect(200);
        await profilesStore.patchProfile('tv', { name: 'Changed' });
        return body.id;
    }

    const restore = (backupId, file) =>
        request(app).post('/api/admin/config-backups/restore').send({ backupId, file });

    test('serves the restored profiles right away', async () => {
        const id = await backupThenChange();
        expect((await profilesStore.getById('tv')).name).toBe('Changed');

        await restore(id, 'profiles.json').expect(200, { ok: true });

        expect((await profilesStore.getById('tv')).name).toBe('Original');
        expect(cacheManager.clear).toHaveBeenCalledWith('GET');
    });

    test('a later profile change builds on the restored profiles', async () => {
        const id = await backupThenChange();
        await profilesStore.createProfile({ id: 'added-after-backup' });
        await restore(id, 'profiles.json').expect(200);

        await profilesStore.createProfile({ id: 'new' });

        const onDisk = JSON.parse(await fs.readFile(path.join(root, 'profiles.json'), 'utf8'));
        expect(onDisk.map(p => p.id)).toEqual(['tv', 'new']);
        expect(onDisk[0].name).toBe('Original');
    });

    test('restoring another file leaves the profile caches alone', async () => {
        const id = await backupThenChange();
        await restore(id, 'config.json').expect(200);

        expect((await profilesStore.getById('tv')).name).toBe('Changed');
        expect(cacheManager.clear).not.toHaveBeenCalled();
    });
});
