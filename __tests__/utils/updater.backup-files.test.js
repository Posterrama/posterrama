/**
 * Backups with real files. The installer makes the app folder the home folder of the service user,
 * so files of other programs, such as the sockets of PM2, are in there too.
 */
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

jest.mock('../../utils/logger', () => ({
    info: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
}));

// Going back makes a backup of the settings, which must not end up in this project
const settingsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-settings-'));
process.env.POSTERRAMA_BACKUP_ROOT = settingsRoot;

const AdmZip = require('adm-zip');
const express = require('express');
const request = require('supertest');
const updater = require('../../utils/updater');
const { listBackups: listSettingsBackups } = require('../../utils/configBackup');
const createAdminUpdatesRouter = require('../../routes/admin-updates');

const PATHS = ['appRoot', 'backupDir', 'tempDir', 'statusFile'];
const original = Object.fromEntries(PATHS.map(key => [key, updater[key]]));
const servers = [];
let dir;

const inApp = (...parts) => path.join(updater.appRoot, ...parts);
const write = (file, content) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
};
const listen = file =>
    new Promise(resolve => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        servers.push(net.createServer().listen(file, resolve));
    });

beforeEach(() => {
    // Short: the path of a socket may be about 100 characters long
    dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'pr-'));
    updater.appRoot = path.join(dir, 'app');
    updater.backupDir = inApp('backups');
    updater.tempDir = inApp('temp');
    updater.statusFile = inApp('logs', 'updater-status.json');
    write(inApp('package.json'), '{"version":"1.0.0"}');
    write(inApp('lib', 'code.js'), 'old');
    write(inApp('config.json'), '{"mine":true}');
});

afterAll(() => {
    delete process.env.POSTERRAMA_BACKUP_ROOT;
    fs.rmSync(settingsRoot, { recursive: true, force: true });
});

afterEach(async () => {
    jest.restoreAllMocks();
    await Promise.all(servers.splice(0).map(server => new Promise(r => server.close(r))));
    Object.assign(updater, original);
    Object.assign(updater.updateStatus, { phase: 'idle', backupPath: null, startTime: null });
    updater.servicesStarted = false;
    fs.rmSync(dir, { recursive: true, force: true });
});

test('a backup leaves out the home folder of the service user', async () => {
    await listen(inApp('.pm2', 'rpc.sock'));
    write(inApp('.npm', '_cacache', 'big'), 'x');
    write(inApp('.cache', 'x'), 'x');

    const backup = await updater.createBackup();

    expect(fs.readdirSync(backup).sort()).toEqual([
        'backup-manifest.json',
        'config.json',
        'lib',
        'package.json',
    ]);
});

test('sockets and links to nothing do not stop a backup, wherever they are', async () => {
    await listen(inApp('lib', 'a.sock'));
    fs.symlinkSync(path.join(dir, 'gone'), inApp('lib', 'dangling'));

    const backup = await updater.createBackup();

    expect(fs.readdirSync(path.join(backup, 'lib'))).toEqual(['code.js']);
});

test('a failed backup leaves nothing behind', async () => {
    jest.spyOn(updater, 'copyDirectory').mockImplementation(async (from, to) => {
        write(path.join(to, 'half'), 'x');
        throw new Error('Disk full');
    });
    await expect(updater.createBackup()).rejects.toThrow('Disk full');
    expect(fs.readdirSync(updater.backupDir)).toEqual([]);
});

test('going back restores the code and stays away from the running PM2', async () => {
    write(inApp('.pm2', 'dump.pm2'), 'before');
    const backup = await updater.createBackup();
    // Older versions could save the home folder along
    write(path.join(backup, '.pm2', 'dump.pm2'), 'from an old backup');
    write(inApp('lib', 'code.js'), 'new');
    write(inApp('.pm2', 'dump.pm2'), 'now');
    for (const step of ['stopServices', 'startServices', 'updateDependencies']) {
        jest.spyOn(updater, step).mockResolvedValue();
    }

    updater.updateStatus.backupPath = backup;
    await updater.rollback();

    expect(fs.readFileSync(inApp('lib', 'code.js'), 'utf8')).toBe('old');
    expect(fs.readFileSync(inApp('.pm2', 'dump.pm2'), 'utf8')).toBe('now');
});

const skipServices = () => {
    for (const step of ['stopServices', 'startServices', 'updateDependencies'])
        jest.spyOn(updater, step).mockResolvedValue();
};

test('going back leaves the settings, screens and passwords of now alone', async () => {
    const mine = ['config.json', 'devices.json', 'profiles.json', '.env'];
    for (const file of mine) write(inApp(file), 'before the update');
    // Only the files of the user in the app folder itself
    write(inApp('lib', 'config.json'), 'old code');
    updater.updateStatus.backupPath = await updater.createBackup();
    for (const file of mine) write(inApp(file), 'changed since');
    write(inApp('lib', 'config.json'), 'new code');
    write(path.join(settingsRoot, 'config.json'), '{"changed":"since"}');
    skipServices();

    await updater.rollback();

    for (const file of mine)
        expect([file, fs.readFileSync(inApp(file), 'utf8')]).toEqual([file, 'changed since']);
    expect(fs.readFileSync(inApp('lib', 'config.json'), 'utf8')).toBe('old code');
    // The older version may drop what it does not know, so they are also kept
    const [kept] = await listSettingsBackups();
    expect(kept.label).toBe('Before going back to version 1.0.0');
    expect(kept.files.map(file => file.name)).toEqual(['config.json']);
});

test('going back brings a settings file back that is gone', async () => {
    updater.updateStatus.backupPath = await updater.createBackup();
    fs.rmSync(inApp('config.json'));
    skipServices();
    await updater.rollback();
    expect(fs.readFileSync(inApp('config.json'), 'utf8')).toBe('{"mine":true}');
});

test('going back after an update that failed is not reported as a success on the way', async () => {
    skipServices();
    jest.spyOn(updater, 'checkForUpdates').mockResolvedValue({
        hasUpdate: true,
        currentVersion: '1.0.0',
        latestVersion: '2.0.0',
    });
    jest.spyOn(updater, 'downloadUpdate').mockResolvedValue('');
    jest.spyOn(updater, 'validateDownload').mockResolvedValue();
    jest.spyOn(updater, 'applyUpdate').mockRejectedValue(new Error('disk full'));
    const phases = [];
    const write = updater.writeStatus.bind(updater);
    jest.spyOn(updater, 'writeStatus').mockImplementation(() => {
        phases.push(updater.updateStatus.phase);
        return write();
    });

    await expect(updater.startUpdate()).rejects.toThrow('disk full');

    // A page that follows the update would stop at "completed"
    expect(phases).toContain('rollback');
    expect(phases).not.toContain('completed');
    expect((await updater.readStatus()).status.message).toBe(
        'Update failed: disk full (Rolled back to previous version)'
    );
});

test('an update without internet for npm still starts the old version again', async () => {
    jest.spyOn(updater, 'downloadUpdate').mockResolvedValue('made-up.zip');
    jest.spyOn(updater, 'validateDownload').mockResolvedValue();
    jest.spyOn(updater, 'applyUpdate').mockResolvedValue();
    skipServices();
    updater.updateDependencies.mockRejectedValue(new Error('no internet'));

    await expect(updater.startUpdate('2.0.0')).rejects.toThrow('no internet');
    expect(updater.startServices).toHaveBeenCalledTimes(1);
    const { message } = (await updater.readStatus()).status;
    expect(message).toContain(
        'Update failed: no internet (Rolled back to previous version, but npm'
    );
});

describe('going back from the admin', () => {
    const app = express().use(
        createAdminUpdatesRouter({
            isAuthenticated: (req, res, next) => next(),
            asyncHandler: handler => handler,
        })
    );
    const status = async () => (await request(app).get('/api/admin/update/status')).body;
    const until = async check => {
        for (let i = 0; i < 100; i++) {
            const now = await status();
            if (check(now)) return now;
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        throw new Error('It did not get there');
    };

    test('answers at once, and the status tells how it goes', async () => {
        await updater.createBackup();
        skipServices();
        let install;
        updater.updateDependencies.mockReturnValue(new Promise(resolve => (install = resolve)));

        const answer = await request(app).post('/api/admin/update/rollback');
        expect([answer.status, answer.body.message]).toEqual([200, 'Rollback started']);
        expect(await status()).toMatchObject({ phase: 'rollback', isUpdating: true });
        // Not twice at the same time
        expect((await request(app).post('/api/admin/update/rollback')).status).toBe(400);

        install();
        const end = await until(now => !now.isUpdating);
        expect(end).toMatchObject({
            phase: 'completed',
            progress: 100,
            message: 'The previous version is back. Restart Posterrama to use it.',
            restartNeeded: true,
        });

        // The next process is younger than the end of the rollback
        await new Promise(resolve => setTimeout(resolve, 20));
        jest.spyOn(process, 'uptime').mockReturnValue(0.001);
        const later = await status();
        expect(later.phase).toBe('completed');
        expect(later).not.toHaveProperty('restartNeeded');
    });

    test('a failure ends with the reason, after which an update can start', async () => {
        await updater.createBackup();
        skipServices();
        updater.stopServices.mockRejectedValue(new Error('no permission'));

        expect((await request(app).post('/api/admin/update/rollback')).status).toBe(200);
        const end = await until(now => !now.isUpdating);
        expect(end).toMatchObject({ phase: 'error', message: 'Rollback failed: no permission' });
        expect(updater.isUpdating()).toBe(false);
    });

    test('without npm the old version is back and started, and the status says what is missing', async () => {
        await updater.createBackup();
        write(inApp('lib', 'code.js'), 'new');
        skipServices();
        updater.updateDependencies.mockRejectedValue(new Error('no internet'));

        expect((await request(app).post('/api/admin/update/rollback')).status).toBe(200);
        const end = await until(now => !now.isUpdating);
        expect(fs.readFileSync(inApp('lib', 'code.js'), 'utf8')).toBe('old');
        expect(updater.startServices).toHaveBeenCalled();
        expect(end).toMatchObject({ phase: 'error', error: 'no internet' });
        expect(end.message).toContain('The previous version is back, but npm could not install');
    });
});

test('the list in the admin has the size of what is in a copy', async () => {
    write(inApp('lib', 'large.js'), 'x'.repeat(50000));
    await updater.createBackup();
    const [listed] = await updater.listBackups({ sizes: true });
    expect(listed.size).toBeGreaterThan(50000);
    expect(listed.size).toBeLessThan(52000);
});

(process.platform === 'win32' ? describe.skip : describe)('permissions', () => {
    const modeOf = (...parts) => (fs.statSync(inApp(...parts)).mode & 0o777).toString(8);

    test('an update leaves files that only their owner can change', async () => {
        const zip = new AdmZip();
        const code = Buffer.from('new');
        zip.addFile('posterrama-2.0.0/server.js', code);
        zip.addFile('posterrama-2.0.0/lib/code.js', code, '', 0o644);
        zip.addFile('posterrama-2.0.0/install.sh', code, '', 0o755);
        // As in a zip of GitHub: normal files have no permissions in it
        zip.getEntry('posterrama-2.0.0/server.js').header.attr = 0;
        const file = path.join(dir, 'release.zip');
        zip.writeZip(file);

        await updater.applyUpdate(file);

        expect(fs.readFileSync(inApp('lib', 'code.js'), 'utf8')).toBe('new');
        expect([modeOf('server.js'), modeOf('lib', 'code.js'), modeOf('install.sh')]).toEqual([
            '644',
            '644',
            '755',
        ]);
    });

    test('what earlier updates left open for everybody is repaired once', async () => {
        const files = [
            ['server.js'],
            ['lib', 'code.js'],
            ['scripts', 'help.sh'],
            ['media', 'a.jpg'],
        ];
        for (const file of files) {
            write(inApp(...file), 'x');
            fs.chmodSync(inApp(...file), 0o666);
        }
        write(inApp('.env'), 'x');
        fs.chmodSync(inApp('.env'), 0o600);

        expect(await updater.repairPermissions()).toBe(3);
        expect(files.map(file => modeOf(...file))).toEqual(['644', '644', '755', '666']);
        expect(modeOf('.env')).toBe('600');
        expect(await updater.repairPermissions()).toBe(0);
    });
});

describe('settings in a folder of their own', () => {
    test('are used to find the port of the new version, and stay out of the backup', async () => {
        const data = inApp('data');
        write(path.join(data, 'config.json'), '{}');
        const server = require('http')
            .createServer((req, res) => res.end('{"version":"2.0.0"}'))
            .listen(0);
        servers.push(server);
        await new Promise(resolve => server.once('listening', resolve));
        write(path.join(data, '.env'), `SERVER_PORT=${server.address().port}\n`);

        process.env.POSTERRAMA_DATA_DIR = data;
        try {
            let separate;
            jest.isolateModules(() => (separate = require('../../utils/updater')));
            for (const key of PATHS) separate[key] = updater[key];
            expect(await separate.waitForApp('2.0.0', 2000)).toBe(true);
            expect(fs.existsSync(path.join(await separate.createBackup(), 'data'))).toBe(false);
        } finally {
            delete process.env.POSTERRAMA_DATA_DIR;
        }
    });
});

describe('old backups', () => {
    const makeBackups = count => {
        for (let i = 0; i < count; i++) {
            const backup = path.join(updater.backupDir, `backup-${i}`);
            write(path.join(backup, 'lib', 'code.js'), 'x');
            write(
                path.join(backup, 'backup-manifest.json'),
                JSON.stringify({ version: '1.0.0', timestamp: new Date(2026, 0, i + 1) })
            );
        }
    };

    test('are deleted with everything in them, keeping the newest', async () => {
        makeBackups(8);
        expect(await updater.cleanupOldBackups(5)).toEqual({ deleted: 3, kept: 5 });
        expect(fs.readdirSync(updater.backupDir).sort()).toEqual(
            [3, 4, 5, 6, 7].map(i => `backup-${i}`)
        );
    });

    test('stay when there are not too many', async () => {
        makeBackups(2);
        expect(await updater.cleanupOldBackups(5)).toEqual({ deleted: 0, kept: 2 });
        expect(fs.readdirSync(updater.backupDir)).toHaveLength(2);
    });
});
