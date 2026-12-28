const os = require('os');
const path = require('path');
const { memoryLimits } = require('../../config/memory-limits');

const GB = 1024;

test.each([
    ['a 1 GB Raspberry Pi', 0.9 * GB, 512, 850],
    ['2 GB', 2 * GB, 1024, 1536],
    ['4 GB', 4 * GB, 2048, 3072],
    ['a large server', 64 * GB, 4096, 6144],
])('limits for %s', (_, memory, heapMb, restartMb) => {
    expect(memoryLimits(memory)).toEqual({ heapMb, restartMb });
});

test('a library of 30,000 titles (700 MB in all) never makes PM2 restart it', () => {
    for (const memory of [0.5, 1, 2, 4, 8, 64]) {
        expect(memoryLimits(memory * GB).restartMb).toBeGreaterThan(750);
    }
});

describe('ecosystem.config.js', () => {
    const load = () => {
        jest.resetModules();
        return require('../../ecosystem.config.js').apps[0];
    };
    afterEach(() => jest.restoreAllMocks());

    test('uses the memory of this machine', () => {
        jest.spyOn(os, 'totalmem').mockReturnValue(2 * GB * 1024 * 1024);
        const app = load();
        expect(app.env.NODE_OPTIONS).toBe('--max-old-space-size=1024');
        expect(app.max_memory_restart).toBe('1536M');
    });

    test('a container limit counts when it is lower', () => {
        jest.spyOn(os, 'totalmem').mockReturnValue(64 * GB * 1024 * 1024);
        jest.spyOn(process, 'constrainedMemory').mockReturnValue(1 * GB * 1024 * 1024);
        expect(load().env.NODE_OPTIONS).toBe('--max-old-space-size=512');
    });

    test('PM2 runs the server itself, so its memory limit is about the server', () => {
        const app = load();
        expect(path.resolve(app.cwd, app.script)).toBe(path.resolve('server.js'));
    });
});
