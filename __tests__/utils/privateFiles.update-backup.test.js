/** A backup of the updater holds the settings with their tokens */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { protectPrivateFiles } = require('../../utils/privateFiles');

test('only Posterrama can open it, other folders stay as they are', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'private-'));
    const modes = {};
    for (const name of ['posterrama-backup-2026', 'mine']) {
        const dir = path.join(root, 'backups', name);
        fs.mkdirSync(dir, { recursive: true });
        fs.chmodSync(dir, 0o755);
        modes[name] = () => fs.statSync(dir).mode & 0o777;
    }
    protectPrivateFiles(root);
    expect(modes['posterrama-backup-2026']()).toBe(0o700);
    expect(modes.mine()).toBe(0o755);
    fs.rmSync(root, { recursive: true, force: true });
});
