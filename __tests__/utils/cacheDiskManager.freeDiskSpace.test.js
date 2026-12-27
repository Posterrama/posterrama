const fs = require('fs');
const os = require('os');
const path = require('path');

const { CacheDiskManager } = require('../../utils/cache');

describe('CacheDiskManager.getFreeDiskSpace (non-blocking + cached)', () => {
    let tempDir;

    beforeAll(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-cache-statfs-'));
    });

    afterAll(() => {
        try {
            fs.rmSync(tempDir, { recursive: true, force: true });
        } catch (_) {
            // best-effort
        }
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('uses fs.promises.statfs and returns bavail*bsize', async () => {
        const statfsSpy = jest
            .spyOn(fs.promises, 'statfs')
            .mockResolvedValue({ bavail: 10, bsize: 4096 });

        const mgr = new CacheDiskManager(tempDir, {});
        const bytes = await mgr.getFreeDiskSpace();

        expect(statfsSpy).toHaveBeenCalledTimes(1);
        expect(bytes).toBe(10 * 4096);
    });

    test('caches results for a short TTL (no repeated statfs calls)', async () => {
        const statfsSpy = jest
            .spyOn(fs.promises, 'statfs')
            .mockResolvedValue({ bavail: 1, bsize: 1024 });

        const mgr = new CacheDiskManager(tempDir, {});
        const a = await mgr.getFreeDiskSpace();
        const b = await mgr.getFreeDiskSpace();

        expect(a).toBe(1024);
        expect(b).toBe(1024);
        expect(statfsSpy).toHaveBeenCalledTimes(1);
    });

    test('dedupes concurrent in-flight statfs calls', async () => {
        let resolve;
        const statfsSpy = jest.spyOn(fs.promises, 'statfs').mockImplementation(
            () =>
                new Promise(r => {
                    resolve = r;
                })
        );

        const mgr = new CacheDiskManager(tempDir, {});

        const p1 = mgr.getFreeDiskSpace();
        const p2 = mgr.getFreeDiskSpace();

        expect(statfsSpy).toHaveBeenCalledTimes(1);

        resolve({ bavail: 2, bsize: 100 });

        const [v1, v2] = await Promise.all([p1, p2]);
        expect(v1).toBe(200);
        expect(v2).toBe(200);
    });

    test('an unknown amount of free space does not trigger the cleanup', async () => {
        jest.spyOn(fs.promises, 'statfs').mockRejectedValue(new Error('ENOSYS'));
        const image = path.join(tempDir, 'poster.jpg');
        fs.writeFileSync(image, 'image');

        const mgr = new CacheDiskManager(tempDir, {});
        expect(await mgr.getFreeDiskSpace()).toBeNull();
        expect(await mgr.cleanupCache()).toMatchObject({ cleaned: false, deletedFiles: 0 });
        expect(fs.existsSync(image)).toBe(true);
    });

    test('a disk that is really full is still cleaned', async () => {
        jest.spyOn(fs.promises, 'statfs').mockResolvedValue({ bavail: 0, bsize: 4096 });
        const image = path.join(tempDir, 'poster.jpg');
        fs.writeFileSync(image, 'image');

        await new CacheDiskManager(tempDir, {}).cleanupCache();
        expect(fs.existsSync(image)).toBe(false);
    });

    test('a picture that disappears while counting does not spoil the count', async () => {
        const dir = fs.mkdtempSync(path.join(tempDir, 'count-'));
        fs.writeFileSync(path.join(dir, 'a.jpg'), 'x'.repeat(100));
        fs.writeFileSync(path.join(dir, '.b.tmp'), 'x');
        const stat = fs.promises.stat;
        jest.spyOn(fs.promises, 'stat').mockImplementation(async file => {
            if (String(file).endsWith('.b.tmp'))
                throw Object.assign(new Error('gone'), { code: 'ENOENT' });
            return stat(file);
        });

        const usage = await new CacheDiskManager(dir, {}).getDiskUsage();
        expect(usage).toMatchObject({ totalSizeBytes: 100, fileCount: 1 });
    });
});
