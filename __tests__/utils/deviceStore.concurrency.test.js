/**
 * Regression tests: concurrent changes, stale array indexes and failed writes in deviceStore.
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

describe('deviceStore data safety', () => {
    let dir;
    let storePath;

    const load = devices => {
        if (devices) fs.writeFileSync(storePath, JSON.stringify(devices));
        jest.resetModules();
        process.env.DEVICES_STORE_PATH = storePath;
        const store = require('../../utils/deviceStore');
        delete process.env.DEVICES_STORE_PATH;
        return store;
    };
    const device = (id, extra = {}) => ({ id, name: id, ...extra });
    const onDisk = () => JSON.parse(fs.readFileSync(storePath, 'utf8'));
    const ids = list => list.map(d => d.id);

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-devices-'));
        storePath = path.join(dir, 'devices.json');
    });
    afterEach(() => {
        jest.restoreAllMocks();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    test('mergeDevices keeps unrelated devices when the source precedes the target', async () => {
        const store = load([device('src', { tags: ['x'] }), device('target'), device('other')]);
        const result = await store.mergeDevices('target', ['src']);
        expect(result.merged).toBe(1);
        expect(ids(await store.getAll())).toEqual(['target', 'other']);
        expect((await store.getById('target')).tags).toEqual(['x']);
        expect(ids(onDisk())).toEqual(['target', 'other']);
    });

    test('tells Home Assistant about devices that were merged into another one', async () => {
        const store = load([device('src'), device('target'), device('twin', { installId: 'I' })]);
        const events = [];
        for (const name of ['deleted', 'patched']) {
            store.deviceEvents.on(`device:${name}`, d => events.push(`${name} ${d.id}`));
        }
        store.queueCommand('src', { type: 'core.mgmt.reload' });

        const result = await store.mergeDevices('target', ['src', 'gone']);
        expect(events).toEqual(['deleted src', 'patched target']);
        expect(Object.keys(result).sort()).toEqual(['merged', 'ok', 'removedIds', 'target']);
        expect(store.popCommands('src')).toEqual([]);

        // The same browser under another id
        await store.updateHeartbeat('target', { installId: 'I' });
        expect(events.at(-1)).toBe('deleted twin');
    });

    test('updateHeartbeat updates the right device after pruning a duplicate', async () => {
        const store = load([
            device('dup', { installId: 'I' }),
            device('current'),
            device('third', { clientInfo: { userAgent: 'third' } }),
        ]);
        const updated = await store.updateHeartbeat('current', {
            installId: 'I',
            clientInfo: { userAgent: 'mine' },
        });
        expect(updated.id).toBe('current');
        expect(ids(await store.getAll())).toEqual(['current', 'third']);
        expect((await store.getById('current')).clientInfo.userAgent).toBe('mine');
        expect((await store.getById('third')).clientInfo.userAgent).toBe('third');
    });

    test('updateHeartbeat survives pruning when the device is last in the list', async () => {
        const store = load([device('dup', { hardwareId: 'H' }), device('current')]);
        await expect(
            store.updateHeartbeat('current', { hardwareId: 'H', clientInfo: { a: 1 } })
        ).resolves.toMatchObject({ id: 'current', clientInfo: { a: 1 } });
    });

    test('concurrent deletes remove every device', async () => {
        const store = load([
            device('a', { hardwareId: '1' }),
            device('b', { hardwareId: '2' }),
            device('c'),
        ]);
        await expect(
            Promise.all([store.deleteDevice('a'), store.deleteDevice('b')])
        ).resolves.toEqual([true, true]);
        expect(ids(await store.getAll())).toEqual(['c']);
        expect(ids(onDisk())).toEqual(['c']);
    });

    test('concurrent registrations on a cold cache are all kept', async () => {
        const store = load([device('a')]);
        await Promise.all(
            ['n1', 'n2', 'n3'].map(n => store.registerDevice({ name: n, installId: n }))
        );
        expect(onDisk().map(d => d.name)).toEqual(['a', 'n1', 'n2', 'n3']);
    });

    test('a failed write does not block later writes', async () => {
        const store = load([device('a')]);
        const SafeFileStore = require('../../utils/safeFileStore');
        jest.spyOn(SafeFileStore.prototype, 'write').mockRejectedValueOnce(new Error('ELOCKED'));
        await expect(store.patchDevice('a', { name: 'first' })).rejects.toThrow('ELOCKED');
        await expect(store.patchDevice('a', { location: 'second' })).resolves.toBeTruthy();
        // The change of the failed write is included in the next successful one
        expect(onDisk()[0]).toMatchObject({ name: 'first', location: 'second' });
    });

    test('an unreadable store is never overwritten with an empty list', async () => {
        const store = load([device('a')]);
        const SafeFileStore = require('../../utils/safeFileStore');
        jest.spyOn(SafeFileStore.prototype, 'read').mockRejectedValueOnce(new Error('EIO'));
        await expect(store.registerDevice({ name: 'new' })).rejects.toThrow('EIO');
        expect(ids(onDisk())).toEqual(['a']);
        await store.registerDevice({ name: 'new' });
        expect(onDisk().map(d => d.name)).toEqual(['a', 'new']);
    });

    test('flush waits for pending writes', async () => {
        const store = load([device('a')]);
        const pending = store.patchDevice('a', { name: 'renamed' });
        await store.flush();
        expect(onDisk()[0].name).toBe('renamed');
        await pending;
    });

    describe('replaceFile', () => {
        const prepare = async () => {
            const store = load([device('a', { name: 'Original' })]);
            const change = (name, location) =>
                store.patchDevice('a', { ...(name && { name }), ...(location && { location }) });
            return { store, change };
        };
        const swap = () =>
            fs.writeFileSync(storePath, JSON.stringify([device('a', { name: 'Restored' })]));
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
                expect.objectContaining({ name: 'Restored', location: 'During' }),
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
            expect(onDisk()[0]).toMatchObject({ name: 'Original', location: 'Later' });
        });
    });
});
