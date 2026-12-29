/**
 * Unit tests for config backup utilities
 *
 * These tests run against an isolated temp root via POSTERRAMA_BACKUP_ROOT
 * to avoid writing to the repo's real config/backups.
 */

const os = require('os');
const path = require('path');
const fs = require('fs').promises;

jest.mock('../../utils/auditLogger', () => ({
    auditLog: jest.fn(),
}));

describe('configBackup utilities', () => {
    /** @type {string} */
    let root;

    beforeEach(async () => {
        jest.resetModules();

        root = await fs.mkdtemp(path.join(os.tmpdir(), 'posterrama-config-backup-'));
        process.env.POSTERRAMA_BACKUP_ROOT = root;

        // Create a few whitelisted files in the temp root
        await fs.writeFile(path.join(root, 'config.json'), JSON.stringify({ foo: 'bar' }, null, 2));
        await fs.writeFile(
            path.join(root, 'devices.json'),
            JSON.stringify({ devices: [] }, null, 2)
        );
        await fs.writeFile(path.join(root, '.env'), 'A=1\n');
    });

    afterEach(async () => {
        delete process.env.POSTERRAMA_BACKUP_ROOT;
        if (root) {
            await fs.rm(root, { recursive: true, force: true });
        }
        jest.useRealTimers();
    });

    test('createBackup writes meta + copies whitelisted files', async () => {
        const { createBackup, listBackups } = require('../../utils/configBackup');

        const meta = await createBackup({ label: 'Manual backup test' });

        expect(meta).toHaveProperty('id');
        expect(String(meta.id)).toMatch(/^\d{8}-\d{6}$/);
        expect(meta).toHaveProperty('createdAt');
        expect(Array.isArray(meta.files)).toBe(true);
        expect(meta.files.length).toBe(3);

        const backups = await listBackups();
        expect(backups).toHaveLength(1);
        expect(backups[0].id).toBe(meta.id);
        expect(backups[0].files.map(f => f.name)).toEqual(
            expect.arrayContaining(['config.json', 'devices.json', '.env'])
        );
    });

    test('profiles.json is backed up, listed and restored', async () => {
        const { createBackup, listBackups, restoreFile } = require('../../utils/configBackup');
        const profilesPath = path.join(root, 'profiles.json');
        const original = JSON.stringify([{ id: 'p1', name: 'Original' }]);
        const changed = JSON.stringify([{ id: 'p1', name: 'Changed' }]);
        await fs.writeFile(profilesPath, original);

        const meta = await createBackup();
        expect(meta.files.map(f => f.name)).toContain('profiles.json');
        const [listed] = await listBackups();
        expect(listed.files).toContainEqual({ name: 'profiles.json', size: original.length });

        await fs.writeFile(profilesPath, changed);
        await expect(restoreFile(meta.id, 'profiles.json')).resolves.toEqual({ ok: true });
        expect(await fs.readFile(profilesPath, 'utf8')).toBe(original);

        // The overwritten version is kept as a safety copy
        const safetyCopy = path.join(
            root,
            'backups',
            'config',
            `${meta.id}-pre-restore`,
            'profiles.json'
        );
        expect(await fs.readFile(safetyCopy, 'utf8')).toBe(changed);
    });

    test('device-presets.json from an older backup can still be listed and restored', async () => {
        const { listBackups, restoreFile } = require('../../utils/configBackup');
        const id = '20250101-000000';
        const dir = path.join(root, 'backups', 'config', id);
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(path.join(dir, 'device-presets.json'), '[]');

        const [listed] = await listBackups();
        expect(listed.files.map(f => f.name)).toEqual(['device-presets.json']);
        await restoreFile(id, 'device-presets.json');
        expect(await fs.readFile(path.join(root, 'device-presets.json'), 'utf8')).toBe('[]');
    });

    test('updateBackupMetadata updates label/note and can remove them', async () => {
        const { createBackup, updateBackupMetadata } = require('../../utils/configBackup');

        const meta = await createBackup();

        const updated = await updateBackupMetadata(meta.id, {
            label: 'My label',
            note: 'My note',
        });
        expect(updated.label).toBe('My label');
        expect(updated.note).toBe('My note');

        const removed = await updateBackupMetadata(meta.id, { label: '', note: null });
        expect(removed.label).toBeUndefined();
        expect(removed.note).toBeUndefined();
    });

    test('cleanupOldBackups deletes old backups by count', async () => {
        jest.useFakeTimers();

        const {
            createBackup,
            listBackups,
            cleanupOldBackups,
        } = require('../../utils/configBackup');

        jest.setSystemTime(new Date('2025-01-01T00:00:00Z'));
        const a = await createBackup({ label: 'A' });

        jest.setSystemTime(new Date('2025-01-01T00:00:01Z'));
        const b = await createBackup({ label: 'B' });

        const before = await listBackups();
        expect(before.map(x => x.id)).toEqual(expect.arrayContaining([a.id, b.id]));

        const result = await cleanupOldBackups(1, 0);
        expect(result).toEqual({ deleted: 1, kept: 1 });

        const after = await listBackups();
        expect(after).toHaveLength(1);
    });

    test('readScheduleConfig and writeScheduleConfig round-trip', async () => {
        const { readScheduleConfig, writeScheduleConfig } = require('../../utils/configBackup');

        // Default when backups section missing
        const defaults = await readScheduleConfig();
        expect(defaults).toMatchObject({
            enabled: true,
            time: '03:30', // As in the schema and in the admin
            retention: 5,
            retentionDays: 0,
        });

        const written = await writeScheduleConfig({
            enabled: true,
            time: '03:15',
            retention: 7,
            retentionDays: 10,
        });
        expect(written).toMatchObject({
            enabled: true,
            time: '03:15',
            retention: 7,
            retentionDays: 10,
        });

        const reread = await readScheduleConfig();
        expect(reread).toMatchObject({
            enabled: true,
            time: '03:15',
            retention: 7,
            retentionDays: 10,
        });
    });

    test.each(['..', '../..', '.', '', 'x/../..', '20250101-000000/../..'])(
        'refuses the backup id %p',
        async id => {
            const backups = require('../../utils/configBackup');
            await backups.createBackup();
            await fs.mkdir(path.join(root, 'backups', 'config'), { recursive: true });
            await expect(backups.deleteBackup(id)).rejects.toThrow('Backup not found');
            await expect(backups.restoreFile(id, 'config.json')).rejects.toThrow(
                'Backup not found'
            );
            await expect(backups.updateBackupMetadata(id, { label: 'x' })).rejects.toThrow(
                'Backup not found'
            );
            await expect(fs.stat(path.join(root, 'config.json'))).resolves.toBeDefined();
            expect(await backups.listBackups()).toHaveLength(1);
        }
    );

    test('saving the schedule never replaces a config.json it cannot read', async () => {
        const { writeScheduleConfig } = require('../../utils/configBackup');
        const file = path.join(root, 'config.json');
        await writeScheduleConfig({ enabled: false });
        expect(JSON.parse(await fs.readFile(file, 'utf8'))).toMatchObject({
            foo: 'bar',
            backups: { enabled: false },
        });
        await fs.writeFile(file, '{"foo": "bar", damaged');
        await expect(writeScheduleConfig({ enabled: true })).rejects.toThrow(
            /cannot read config.json/
        );
        expect(await fs.readFile(file, 'utf8')).toBe('{"foo": "bar", damaged');
    });
});
