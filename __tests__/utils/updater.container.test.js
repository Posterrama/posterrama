const updater = require('../../utils/updater');
const { execFileSync } = require('child_process');
const path = require('path');

afterEach(() => {
    updater.refusal = null;
});

test('an update or rollback is refused in a container', async () => {
    const script =
        "console.log('RESULT' + require('./utils/updater').refusal + 'END'); process.exit(0)";
    const ask = env =>
        execFileSync(process.execPath, ['-e', script], {
            cwd: path.resolve(__dirname, '../..'),
            env: { PATH: process.env.PATH, ...env },
            encoding: 'utf8',
        }).match(/RESULT(.*)END/s)[1];
    expect(ask({})).toBe('null');
    updater.refusal = ask({ POSTERRAMA_IN_CONTAINER: 'true' });
    expect(updater.refusal).toContain('docker compose pull && docker compose up -d');

    expect(ask({ POSTERRAMA_IN_PROGRAM: 'true' })).toContain('Check for a newer version');

    const looked = jest.spyOn(updater, 'checkForUpdates');
    await expect(updater.startUpdate()).rejects.toThrow('a new version is a new image');
    await expect(updater.rollback()).rejects.toThrow('a new version is a new image');
    expect(looked).not.toHaveBeenCalled();
    expect(updater.updateInProgress).toBe(false);
});
