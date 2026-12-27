/**
 * Calls that arrive while profiles.json is still being read must share one load. With a copy
 * per call, the last write drops the changes made in the others.
 */

const os = require('os');
const path = require('path');
const fs = require('fs').promises;

describe('profilesStore while the cache is empty', () => {
    const originalPath = process.env.PROFILES_STORE_PATH;
    let dir;
    let store;
    let read;

    const writeFile = profiles =>
        fs.writeFile(process.env.PROFILES_STORE_PATH, JSON.stringify(profiles));
    const namesOnDisk = async () =>
        JSON.parse(await fs.readFile(process.env.PROFILES_STORE_PATH, 'utf8')).map(p => p.name);

    beforeEach(async () => {
        jest.resetModules();
        dir = await fs.mkdtemp(path.join(os.tmpdir(), 'posterrama-concurrent-load-'));
        process.env.PROFILES_STORE_PATH = path.join(dir, 'profiles.json');
        await writeFile([
            { id: 'a', name: 'A' },
            { id: 'b', name: 'B' },
            { id: 'c', name: 'C' },
        ]);
        store = require('../../utils/profilesStore');
        read = jest.spyOn(require('../../utils/safeFileStore').prototype, 'read');
    });

    afterEach(async () => {
        read.mockRestore();
        if (originalPath === undefined) delete process.env.PROFILES_STORE_PATH;
        else process.env.PROFILES_STORE_PATH = originalPath;
        await fs.rm(dir, { recursive: true, force: true });
    });

    const patchAll = suffix =>
        Promise.all(
            ['a', 'b', 'c'].map(id =>
                store.patchProfile(id, { name: `${id.toUpperCase()}${suffix}` })
            )
        );

    test('concurrent changes after a start are all saved', async () => {
        await patchAll(2);

        expect(await namesOnDisk()).toEqual(['A2', 'B2', 'C2']);
        expect(read).toHaveBeenCalledTimes(1);
    });

    test('concurrent changes after resetCache() are all saved', async () => {
        await store.getAll();
        store.resetCache();
        await patchAll(3);

        expect(await namesOnDisk()).toEqual(['A3', 'B3', 'C3']);
    });

    test('a restore during the first load wins from a change that was already waiting', async () => {
        // Hold the first read after it has read the old file
        let finishOldRead;
        read.mockImplementationOnce(
            () =>
                new Promise(resolve => {
                    finishOldRead = () =>
                        resolve([
                            { id: 'a', name: 'old' },
                            { id: 'b', name: 'B' },
                        ]);
                })
        );
        const waiting = store.patchProfile('b', { name: 'B2' });
        const restoring = store.replaceFile(() =>
            writeFile([
                { id: 'a', name: 'restored' },
                { id: 'b', name: 'B' },
            ])
        );
        const later = store.patchProfile('b', { name: 'B3' });
        await new Promise(resolve => setImmediate(resolve));
        finishOldRead();

        expect(await waiting).toMatchObject({ id: 'b', name: 'B2' });
        await restoring;
        expect(await later).toMatchObject({ id: 'b', name: 'B3' });
        expect(await namesOnDisk()).toEqual(['restored', 'B3']);
    });
});
