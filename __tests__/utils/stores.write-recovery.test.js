/**
 * One failed write (disk full, file lock held) must not stop the device and profile stores
 * from saving later changes.
 */

const os = require('os');
const path = require('path');
const fs = require('fs').promises;

const STORES = [
    {
        name: 'deviceStore',
        envKey: 'DEVICES_STORE_PATH',
        load: () => require('../../utils/deviceStore'),
        patch: (store, id, patch) => store.patchDevice(id, patch),
    },
    {
        name: 'profilesStore',
        envKey: 'PROFILES_STORE_PATH',
        load: () => require('../../utils/profilesStore'),
        patch: (store, id, patch) => store.patchProfile(id, patch),
    },
];

describe.each(STORES)('$name after a failed write', ({ envKey, load, patch }) => {
    const originalPath = process.env[envKey];
    const diskFull = Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
    let dir;
    let store;
    let write;

    beforeEach(async () => {
        jest.resetModules();
        dir = await fs.mkdtemp(path.join(os.tmpdir(), 'posterrama-write-recovery-'));
        process.env[envKey] = path.join(dir, 'store.json');
        await fs.writeFile(
            process.env[envKey],
            JSON.stringify([
                { id: 'a', name: 'A' },
                { id: 'b', name: 'B' },
                { id: 'c', name: 'C' },
            ])
        );
        store = load();
        write = jest.spyOn(require('../../utils/safeFileStore').prototype, 'write');
    });

    afterEach(async () => {
        write.mockRestore();
        if (originalPath === undefined) delete process.env[envKey];
        else process.env[envKey] = originalPath;
        await fs.rm(dir, { recursive: true, force: true });
    });

    const namesOnDisk = async () =>
        JSON.parse(await fs.readFile(path.join(dir, 'store.json'), 'utf8')).map(x => x.name);

    test('the caller gets the error and the next write reaches the disk', async () => {
        write.mockRejectedValueOnce(diskFull);

        await expect(patch(store, 'a', { name: 'A2' })).rejects.toBe(diskFull);
        expect(await namesOnDisk()).toEqual(['A', 'B', 'C']);

        await patch(store, 'b', { name: 'B2' });

        // The change from the failed write is still in memory, so it is saved as well
        expect(await namesOnDisk()).toEqual(['A2', 'B2', 'C']);
    });

    test('queued writes still run one at a time and in order', async () => {
        const SafeFileStore = require('../../utils/safeFileStore');
        write.mockRestore();
        const realWrite = SafeFileStore.prototype.write;
        const events = [];
        let count = 0;
        write = jest
            .spyOn(SafeFileStore.prototype, 'write')
            .mockImplementation(async function (data) {
                const nr = ++count;
                events.push(`start ${nr}`);
                await new Promise(resolve => setTimeout(resolve, 10));
                if (nr !== 2) await realWrite.call(this, data);
                events.push(`end ${nr}`);
                if (nr === 2) throw diskFull;
            });

        await store.getAll(); // load the cache, so all changes share one array
        const results = await Promise.allSettled([
            patch(store, 'a', { name: 'A2' }),
            patch(store, 'b', { name: 'B2' }),
            patch(store, 'c', { name: 'C2' }),
        ]);

        expect(results.map(r => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
        expect(events).toEqual(['start 1', 'end 1', 'start 2', 'end 2', 'start 3', 'end 3']);
        expect(await namesOnDisk()).toEqual(['A2', 'B2', 'C2']);
    });
});
