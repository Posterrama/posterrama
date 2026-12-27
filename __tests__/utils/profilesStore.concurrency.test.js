/**
 * Regression tests: failed and concurrent writes in profilesStore.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

jest.mock('../../utils/logger', () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
}));

describe('profilesStore data safety', () => {
    let dir;
    let store;
    let SafeFileStore;
    let storePath;

    const onDisk = () => JSON.parse(fs.readFileSync(storePath, 'utf8'));

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-profiles-'));
        storePath = path.join(dir, 'profiles.json');
        jest.resetModules();
        process.env.PROFILES_STORE_PATH = storePath;
        process.env.DEVICES_STORE_PATH = path.join(dir, 'devices.json');
        store = require('../../utils/profilesStore');
        SafeFileStore = require('../../utils/safeFileStore');
        delete process.env.PROFILES_STORE_PATH;
        delete process.env.DEVICES_STORE_PATH;
    });
    afterEach(() => {
        jest.restoreAllMocks();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    test('a failed write does not block later writes', async () => {
        jest.spyOn(SafeFileStore.prototype, 'write').mockRejectedValueOnce(new Error('ENOSPC'));
        await expect(store.createProfile({ id: 'p1' })).rejects.toThrow('ENOSPC');
        await store.createProfile({ id: 'p2' });
        expect(onDisk().map(p => p.id)).toEqual(['p1', 'p2']);
    });

    test('concurrent creates and deletes are all applied', async () => {
        await Promise.all(['p1', 'p2', 'p3'].map(id => store.createProfile({ id })));
        await Promise.all([store.deleteProfile('p1'), store.deleteProfile('p3')]);
        expect(onDisk().map(p => p.id)).toEqual(['p2']);
    });

    test('flush waits for pending writes', async () => {
        const pending = store.createProfile({ id: 'p1' });
        await store.flush();
        expect(onDisk()).toHaveLength(1);
        await pending;
    });

    describe('replaceFile', () => {
        const prepare = async () => {
            await store.createProfile({ id: 'a', name: 'Original' });
            const change = (name, description) =>
                store.patchProfile('a', {
                    ...(name && { name }),
                    ...(description && { description }),
                });
            return { store, change };
        };
        const swap = () =>
            fs.writeFileSync(storePath, JSON.stringify([{ id: 'a', name: 'Restored' }]));
        const names = () => onDisk().map(entry => entry.name);

        test('changes around the replacement never bring the old file back', async () => {
            const { store, change } = await prepare();
            const before = change('Queued before');
            let during;
            let seen;
            await store.replaceFile(async () => {
                expect(names()).toEqual(['Queued before']);
                during = change(undefined, 'During');
                seen = store.getAll();
                await new Promise(resolve => setTimeout(resolve, 30));
                expect(names()).toEqual(['Queued before']);
                swap();
            });

            expect((await seen)[0].name).toBe('Restored');
            await Promise.all([before, during]);
            expect(onDisk()).toEqual([
                expect.objectContaining({ name: 'Restored', description: 'During' }),
            ]);
        });

        test('a failed replacement keeps the current data and the store usable', async () => {
            const { store, change } = await prepare();
            await expect(
                store.replaceFile(async () => {
                    throw new Error('Backup not found');
                })
            ).rejects.toThrow('Backup not found');

            expect((await store.getById('a')).name).toBe('Original');
            await change(undefined, 'Later');
            expect(onDisk()[0]).toMatchObject({ name: 'Original', description: 'Later' });
        });
    });
});
