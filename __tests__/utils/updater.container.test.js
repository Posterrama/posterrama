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
    expect(updater.refusal).toContain('Update the image instead');

    const looked = jest.spyOn(updater, 'checkForUpdates');
    await expect(updater.startUpdate()).rejects.toThrow('Update the image instead');
    await expect(updater.rollback()).rejects.toThrow('Update the image instead');
    expect(looked).not.toHaveBeenCalled();
    expect(updater.updateInProgress).toBe(false);
});
