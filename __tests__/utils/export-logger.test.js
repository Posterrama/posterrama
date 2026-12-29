/**
 * The log of an export.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

jest.mock('../../utils/logger', () => ({ warn: jest.fn(), info: jest.fn(), debug: jest.fn() }));
const logger = require('../../utils/logger');
const { createExportLogger } = require('../../utils/export-logger');

let dir;
beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'export-logger-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

test('a log that cannot be written does not stop the job, and is said once', async () => {
    const rootPath = path.join(dir, 'media');
    fs.writeFileSync(rootPath, 'a file where the folder should be');
    const log = createExportLogger({ localDirectory: { rootPath } }, 'job');
    await log.info('one');
    await log.error('two');
    expect(logger.warn).toHaveBeenCalledTimes(1);

    fs.rmSync(rootPath);
    await log.info('three', { items: 3 });
    expect(fs.readFileSync(log.jobFile, 'utf8')).toContain('INFO three {"items":3}');
});
