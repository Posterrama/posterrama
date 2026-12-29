/** Two updaters work in the same folders, so there may only be one at a time */
const { spawnSync } = require('child_process');
const fs = require('fs');
const lockfile = require('proper-lockfile');
const { createAppFolder, startServer } = require('../../test-support/runningServer');

let dir, server;
beforeEach(() => {
    dir = createAppFolder();
    // No questions to GitHub from a test, and slow enough to be in the middle of it
    fs.writeFileSync(
        `${dir}/no-github.js`,
        `require('./utils/github').checkForUpdates = async () => {
            await new Promise(resolve => setTimeout(resolve, 1500));
            return { hasUpdate: true, currentVersion: '1.0.0', latestVersion: '99.0.0' };
        };`
    );
});
afterEach(async () => {
    await server?.stop('SIGKILL');
    server = null;
    fs.rmSync(dir, { recursive: true, force: true });
});
const env = () => ({ NODE_OPTIONS: `--require=${dir}/no-github.js` });
const workerLog = () => {
    const file = `${dir}/logs/updater-worker.log`;
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
};
const until = async check => {
    for (let i = 0; i < 150; i++) {
        if (await check()) return;
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('It did not get there');
};

test('clicking three times starts one, and after it another can start', async () => {
    server = await startServer(dir, { env: env() });
    const start = () =>
        server
            .admin('/api/admin/update/start', { method: 'POST', body: { dryRun: true } })
            .then(answer => answer.status);
    expect((await Promise.all([start(), start(), start()])).sort()).toEqual([200, 400, 400]);
    await until(() => workerLog().includes('completed successfully'));
    expect(workerLog().match(/update-runner starting/g)).toHaveLength(1);
    await until(async () => (await start()) === 200);
}, 60000);

test('one that is started by hand waits its turn, and leaves the status of the other alone', async () => {
    fs.mkdirSync(`${dir}/logs`, { recursive: true });
    const run = () =>
        spawnSync(process.execPath, [`${dir}/utils/update-runner.js`, '--dry-run'], {
            env: { ...process.env, NODE_ENV: 'production', ...env() },
        }).status;
    const unlock = await lockfile.lock(`${dir}/logs`, {
        lockfilePath: `${dir}/logs/updater.lock`,
    });
    expect(run()).toBe(1);
    expect(workerLog()).toContain('Another update is in progress');
    expect(fs.existsSync(`${dir}/logs/updater-status.json`)).toBe(false);
    await unlock();
    expect(run()).toBe(0);
    expect(fs.existsSync(`${dir}/logs/updater.lock`)).toBe(false);
}, 60000);
