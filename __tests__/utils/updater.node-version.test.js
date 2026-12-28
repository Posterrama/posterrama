const fs = require('fs');
const os = require('os');
const path = require('path');
const AdmZip = require('adm-zip');
const updater = require('../../utils/updater');

const zipWith = (file, node) => {
    const zip = new AdmZip();
    const json = JSON.stringify({ version: '9.0.0', engines: { node } });
    zip.addFile(
        'posterrama-9.0.0/website/package.json',
        Buffer.from('{"engines":{"node":">=99"}}')
    );
    zip.addFile('posterrama-9.0.0/package.json', Buffer.from(json));
    zip.addFile('posterrama-9.0.0/server.js', Buffer.from(''));
    zip.addFile('posterrama-9.0.0/config.json', Buffer.from('{"from":"release"}'));
    zip.addFile('posterrama-9.0.0/lib/new.js', Buffer.from('new'));
    zip.writeZip(file);
};

describe('updater', () => {
    const saved = {};
    let dir;
    let zip;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-updater-'));
        zip = path.join(dir, 'release.zip');
        for (const key of ['appRoot', 'backupDir', 'tempDir', 'statusFile'])
            saved[key] = updater[key];
        updater.appRoot = path.join(dir, 'app');
        updater.backupDir = path.join(dir, 'backups');
        updater.tempDir = path.join(dir, 'temp');
        updater.statusFile = path.join(dir, 'status.json');
        fs.mkdirSync(updater.appRoot);
        fs.mkdirSync(updater.tempDir);
        updater.updateInProgress = false;
        updater.updateStatus.backupPath = null;
    });
    afterEach(() => {
        jest.restoreAllMocks();
        Object.assign(updater, saved);
        updater.updateInProgress = false;
        updater.updateStatus.backupPath = null;
        fs.rmSync(dir, { recursive: true, force: true });
    });

    test('explains which Node.js version the release needs', () => {
        zipWith(zip, '>=22.0.0');
        expect(() => updater.assertNodeVersion(zip, 'v20.11.1')).toThrow(
            /9\.0\.0 needs Node\.js 22 or newer, but this server runs v20\.11\.1\. Nothing was changed/
        );
        expect(() => updater.assertNodeVersion(zip, 'v22.0.0')).not.toThrow();

        zipWith(zip, '>=22.13.0');
        expect(() => updater.assertNodeVersion(zip, 'v22.5.1')).toThrow(
            /needs Node\.js 22\.13 or newer/
        );
    });

    test('stops before services or files are touched', async () => {
        jest.spyOn(updater, 'checkForUpdates').mockResolvedValue({
            hasUpdate: true,
            currentVersion: '3.0.1',
            latestVersion: '9.0.0',
        });
        jest.spyOn(updater, 'createBackup').mockResolvedValue(path.join(dir, 'backups', 'b'));
        jest.spyOn(updater, 'downloadUpdate').mockImplementation(async () => {
            zipWith(zip, '>=99.0.0');
            // The validation expects a package of realistic size
            jest.spyOn(fs.promises, 'stat').mockResolvedValue({ size: 1024 * 1024 });
            return zip;
        });
        const stop = jest.spyOn(updater, 'stopServices').mockResolvedValue();
        const apply = jest.spyOn(updater, 'applyUpdate').mockResolvedValue();
        const rollback = jest.spyOn(updater, 'rollback').mockResolvedValue();

        await expect(updater.startUpdate()).rejects.toThrow(/needs Node\.js 99/);
        expect(stop).not.toHaveBeenCalled();
        expect(apply).not.toHaveBeenCalled();
        expect(rollback).not.toHaveBeenCalled();
        expect(updater.getStatus().phase).toBe('error');
        expect(updater.getStatus().message).toMatch(/needs Node\.js 99/);
    });

    test('applying a release keeps settings and ignores leftovers of an earlier attempt', async () => {
        const stale = path.join(updater.tempDir, 'extracted', 'aaa-old');
        fs.mkdirSync(stale, { recursive: true });
        fs.writeFileSync(path.join(stale, 'package.json'), '{"version":"1.0.0"}');
        fs.writeFileSync(path.join(updater.appRoot, 'config.json'), '{"mine":true}');
        zipWith(zip, '>=22');
        await updater.applyUpdate(zip);
        const inApp = name => fs.readFileSync(path.join(updater.appRoot, name), 'utf8');
        expect(inApp('config.json')).toBe('{"mine":true}');
        expect(inApp('lib/new.js')).toBe('new');
        expect(JSON.parse(inApp('package.json')).version).toBe('9.0.0');
    });

    describe('after the restart', () => {
        const http = require('http');
        let server;
        let version;
        beforeEach(async () => {
            server = http.createServer((req, res) => res.end(JSON.stringify({ version })));
            await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
            fs.writeFileSync(
                path.join(updater.appRoot, '.env'),
                `SERVER_PORT=${server.address().port}\n`
            );
        });
        afterEach(() => server.close());

        test('waits until the new version answers', async () => {
            version = '3.0.1';
            setTimeout(() => (version = '9.0.0'), 300);
            await expect(updater.waitForApp('9.0.0', 5000)).resolves.toBe(true);
            await expect(updater.waitForApp('9.0.1', 500)).resolves.toBe(false);
        });

        test('a version that does not start fails the update', async () => {
            jest.spyOn(updater, 'waitForApp').mockResolvedValue(false);
            updater.servicesStarted = true;
            await expect(updater.confirmAppRuns('9.0.0')).rejects.toThrow(/did not start/);
            // Without PM2 the user restarts it
            updater.servicesStarted = false;
            await expect(updater.confirmAppRuns('9.0.0')).resolves.toBeUndefined();
            expect(updater.completionMessage('9.0.0')).toMatch(/Restart Posterrama/);
        });
    });

    describe('readStatus', () => {
        const write = status => fs.writeFileSync(updater.statusFile, JSON.stringify(status));
        const now = () => new Date().toISOString();

        test('follows an update in another process that is still alive', async () => {
            write({ phase: 'downloading', progress: 30, pid: process.ppid, ts: now() });
            expect(await updater.readStatus()).toMatchObject({
                isUpdating: true,
                status: { phase: 'downloading' },
            });
        });

        test.each([
            ['a process that is gone', { pid: 2 ** 30, ts: new Date().toISOString() }],
            ['a silent process', { pid: process.ppid, ts: '2020-01-01T00:00:00Z' }],
        ])('reports an update of %s as failed', async (_name, extra) => {
            write({ phase: 'applying', progress: 60, ...extra });
            expect(await updater.readStatus()).toMatchObject({
                isUpdating: false,
                status: { phase: 'error', message: expect.stringMatching(/stopped unexpectedly/) },
            });
        });

        test.each([
            ['restarting', 95],
            ['rollback', 90],
        ])('treats a finished restart (%s) as completed', async (phase, progress) => {
            jest.spyOn(process, 'uptime').mockReturnValue(60);
            write({ phase, progress, pid: 2 ** 30, ts: now() });
            expect(await updater.readStatus()).toMatchObject({
                isUpdating: false,
                status: { phase: 'completed', progress: 100 },
            });
        });

        test('is idle without a status file', async () => {
            expect((await updater.readStatus()).isUpdating).toBe(false);
        });
    });

    test('a failed update ends with the reason and the result of the rollback', async () => {
        jest.spyOn(updater, 'checkForUpdates').mockResolvedValue({
            hasUpdate: true,
            currentVersion: '3.0.1',
            latestVersion: '9.0.0',
        });
        jest.spyOn(updater, 'createBackup').mockResolvedValue(path.join(dir, 'backups', 'b'));
        jest.spyOn(updater, 'downloadUpdate').mockResolvedValue(zip);
        jest.spyOn(updater, 'validateDownload').mockResolvedValue();
        jest.spyOn(updater, 'stopServices').mockResolvedValue();
        jest.spyOn(updater, 'applyUpdate').mockRejectedValue(new Error('disk full'));
        jest.spyOn(updater, 'rollback').mockImplementation(async () => {
            updater.updateStatus.phase = 'rollback';
        });
        await expect(updater.startUpdate()).rejects.toThrow('disk full');
        const saved = JSON.parse(fs.readFileSync(updater.statusFile, 'utf8'));
        expect(saved.phase).toBe('error');
        expect(saved.message).toMatch(/disk full.*Rolled back/);
    });
});
