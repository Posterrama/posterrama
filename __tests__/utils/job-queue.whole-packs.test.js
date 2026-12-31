/** A posterpack is there completely or not at all: a full disk must not replace a good one by half of one */
const fs = require('fs-extra');
const os = require('os');
const path = require('path');
const AdmZip = require('adm-zip');
const JobQueue = require('../../utils/job-queue');

let dir;
beforeEach(() => (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'packs-'))));
afterEach(() => {
    jest.restoreAllMocks();
    fs.removeSync(dir);
});

test('the pack that was there stays when the disk is full', async () => {
    const { writeWhole } = JobQueue;
    const file = path.join(dir, 'Paper Lantern (2024).zip');
    const zip = new AdmZip();
    zip.addFile('poster.jpg', Buffer.from('x'));
    await writeWhole(file, zip.toBuffer());
    expect(new AdmZip(file).getEntries()).toHaveLength(1);

    const write = fs.writeFile;
    jest.spyOn(fs, 'writeFile').mockImplementation(async name => {
        await write(name, 'half');
        throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
    });
    await expect(writeWhole(file, Buffer.from('new'))).rejects.toThrow('no space left');
    expect(new AdmZip(file).getEntries()).toHaveLength(1);
    expect(fs.readdirSync(dir)).toHaveLength(1);
});
