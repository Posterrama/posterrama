const fs = require('fs');

jest.mock('../../utils/logger', () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
}));

describe('getCacheConfig', () => {
    test('does not copy config.json over the live configuration', async () => {
        const disk = JSON.stringify({ cache: { maxSizeGB: 7 }, mediaServers: ['from disk'] });
        jest.spyOn(fs.promises, 'readFile').mockResolvedValue(disk);
        const { getCacheConfig } = require('../../lib/cache-utils');
        const config = { cache: { maxSizeGB: 2 }, mediaServers: ['live'] };

        getCacheConfig({ config, cacheDiskManager: null });
        await new Promise(resolve => setImmediate(resolve));
        const result = getCacheConfig({ config, cacheDiskManager: null });

        expect(result.maxSizeGB).toBe(7);
        expect(config).toEqual({ cache: { maxSizeGB: 2 }, mediaServers: ['live'] });
    });
});
