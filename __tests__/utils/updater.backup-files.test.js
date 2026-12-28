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

const updater = require('../../utils/updater');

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

afterEach(async () => {
    jest.restoreAllMocks();
    await Promise.all(servers.splice(0).map(server => new Promise(r => server.close(r))));
    Object.assign(updater, original);
    updater.updateStatus.backupPath = null;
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
