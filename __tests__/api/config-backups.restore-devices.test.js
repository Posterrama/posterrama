/**
 * Restoring devices.json through the API must also refresh the in-memory device store, and
 * heartbeats around the restore must not write the old devices back.
 * Uses the real backup utilities and device store against an isolated temp root.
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

describe('POST /api/admin/config-backups/restore (devices.json)', () => {
    const originalEnv = {
        POSTERRAMA_BACKUP_ROOT: process.env.POSTERRAMA_BACKUP_ROOT,
        DEVICES_STORE_PATH: process.env.DEVICES_STORE_PATH,
    };
    let root;
    let app;
    let backup;
    let deviceStore;
    let cacheManager;
    let restoreFile;
    let justBefore; // runs in the same tick as the route handler

    beforeEach(async () => {
        jest.resetModules();
        root = await fs.mkdtemp(path.join(os.tmpdir(), 'posterrama-restore-devices-'));
        process.env.POSTERRAMA_BACKUP_ROOT = root;
        process.env.DEVICES_STORE_PATH = path.join(root, 'devices.json');
        await fs.copyFile(
            path.join(__dirname, '../../config.example.json'),
            path.join(root, 'config.json')
        );
        await fs.writeFile(
            path.join(root, 'devices.json'),
            JSON.stringify([{ id: 'tv', name: 'Original' }])
        );

        backup = require('../../utils/configBackup');
        deviceStore = require('../../utils/deviceStore');
        cacheManager = { clear: jest.fn() };
        justBefore = null;
        restoreFile = jest.fn(backup.restoreFile);

        app = express();
        app.use(express.json());
        app.use(
            require('../../routes/config-backups')({
                isAuthenticated: (req, res, next) => {
                    justBefore?.();
                    next();
                },
                logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
                CFG_FILES: backup.FILE_WHITELIST,
                cfgListBackups: backup.listBackups,
                cfgCreateBackup: backup.createBackup,
                cfgCleanupOld: backup.cleanupOldBackups,
                cfgRestoreFile: restoreFile,
                cfgDeleteBackup: backup.deleteBackup,
                cfgUpdateBackupMeta: backup.updateBackupMetadata,
                cfgReadSchedule: backup.readScheduleConfig,
                cfgWriteSchedule: backup.writeScheduleConfig,
                broadcastAdminEvent: jest.fn(),
                deviceStore,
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
        const { body } = await request(app).post('/api/admin/config-backups').expect(200);
        await deviceStore.patchDevice('tv', { name: 'Changed' });
        return body.id;
    }

    const restore = (backupId, file = 'devices.json') =>
        request(app).post('/api/admin/config-backups/restore').send({ backupId, file });

    const onDisk = async () =>
        JSON.parse(await fs.readFile(path.join(root, 'devices.json'), 'utf8'));

    test('serves the restored devices right away', async () => {
        const id = await backupThenChange();
        expect((await deviceStore.getById('tv')).name).toBe('Changed');

        await restore(id).expect(200, { ok: true });

        expect((await deviceStore.getById('tv')).name).toBe('Original');
        expect(cacheManager.clear).toHaveBeenCalledWith('GET');
    });

    test('a later device change builds on the restored devices', async () => {
        const id = await backupThenChange();
        await deviceStore.registerDevice({ name: 'Added after backup' });
        await restore(id).expect(200);

        await deviceStore.patchDevice('tv', { location: 'Kitchen' });

        expect(await onDisk()).toEqual([
            expect.objectContaining({ id: 'tv', name: 'Original', location: 'Kitchen' }),
        ]);
    });

    test('writes still queued when the restore starts do not overwrite the file', async () => {
        const id = await backupThenChange();
        let pending;
        justBefore = () => {
            pending = [1, 2, 3, 4, 5].map(beat =>
                deviceStore.updateHeartbeat('tv', { currentState: { beat } })
            );
        };

        await restore(id).expect(200);
        await Promise.all(pending);

        expect(await onDisk()).toEqual([{ id: 'tv', name: 'Original' }]);
    });

    test('a heartbeat during the restore is applied to the restored devices', async () => {
        const id = await backupThenChange();
        let heartbeat;
        restoreFile.mockImplementationOnce(async (...args) => {
            heartbeat = deviceStore.updateHeartbeat('tv', { currentState: { beat: 1 } });
            return backup.restoreFile(...args);
        });

        await restore(id).expect(200);
        await heartbeat;

        expect(await onDisk()).toEqual([
            expect.objectContaining({ name: 'Original', status: 'online' }),
        ]);
    });

    test('a delete that was requested before the restore does not bring old devices back', async () => {
        await deviceStore.patchDevice('tv', { hardwareId: 'hw-1' });
        const id = await backupThenChange();
        await deviceStore.registerDevice({ name: 'Added after backup' });

        let deletion;
        justBefore = () => {
            deletion = deviceStore.deleteDevice('tv');
        };
        let before;
        let after;
        restoreFile.mockImplementationOnce(async (...args) => {
            before = await onDisk();
            await new Promise(resolve => setTimeout(resolve, 50));
            after = await onDisk();
            return backup.restoreFile(...args);
        });
        await restore(id).expect(200);
        await deletion;

        // The delete finishes first, nothing changes during the restore, and the backup wins
        expect(before.map(d => d.name)).toEqual(['Added after backup']);
        expect(after).toEqual(before);
        expect((await onDisk()).map(d => d.name)).toEqual(['Original']);
    });

    test('a failed restore keeps the current devices and the store usable', async () => {
        await backupThenChange();

        await restore('20000101-000000').expect(400);

        await deviceStore.patchDevice('tv', { location: 'Kitchen' });
        expect(await onDisk()).toEqual([
            expect.objectContaining({ name: 'Changed', location: 'Kitchen' }),
        ]);
        expect(cacheManager.clear).not.toHaveBeenCalled();
    });

    test('restoring another file leaves the device caches alone', async () => {
        const id = await backupThenChange();
        await restore(id, 'config.json').expect(200);

        expect((await deviceStore.getById('tv')).name).toBe('Changed');
        expect(cacheManager.clear).not.toHaveBeenCalled();
    });

    test('concurrent changes right after a restore are all kept', async () => {
        const id = await backupThenChange();
        await restore(id).expect(200);

        await Promise.all([
            deviceStore.patchDevice('tv', { location: 'Kitchen' }),
            deviceStore.updateHeartbeat('tv', { currentState: { beat: 1 } }),
            deviceStore.registerDevice({ name: 'New' }),
        ]);

        const devices = await onDisk();
        expect(devices.map(d => d.name)).toEqual(['Original', 'New']);
        expect(devices[0]).toMatchObject({ location: 'Kitchen', currentState: { beat: 1 } });
    });
});
