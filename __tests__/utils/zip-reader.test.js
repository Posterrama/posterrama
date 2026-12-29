const AdmZip = require('adm-zip');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { listZip, openZipEntry } = require('../../utils/zip-reader');

let folder;
beforeEach(() => (folder = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-zip-'))));
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

const save = (content, name = 'a.zip') => {
    const file = path.join(folder, name);
    fs.writeFileSync(file, content);
    return file;
};
const read = async (file, entry) =>
    Buffer.concat(await (await openZipEntry(file, entry)).toArray());

/** The same zip as a program writes that uses 64 bits for everything */
function largeFormat(content) {
    const local = Buffer.alloc(31);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(1, 26);
    local.write('a', 30);
    const listed = Buffer.alloc(47 + 28);
    listed.writeUInt32LE(0x02014b50, 0);
    listed.writeUInt32LE(0xffffffff, 20);
    listed.writeUInt32LE(0xffffffff, 24);
    listed.writeUInt16LE(1, 28);
    listed.writeUInt16LE(28, 30);
    listed.writeUInt32LE(0xffffffff, 42);
    listed.write('a', 46);
    listed.writeUInt16LE(1, 47);
    listed.writeUInt16LE(24, 49);
    listed.writeBigUInt64LE(BigInt(content.length), 51);
    listed.writeBigUInt64LE(BigInt(content.length), 59);
    const listAt = local.length + content.length;
    const end64 = Buffer.alloc(56);
    end64.writeUInt32LE(0x06064b50, 0);
    end64.writeBigUInt64LE(BigInt(listed.length), 40);
    end64.writeBigUInt64LE(BigInt(listAt), 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeBigUInt64LE(BigInt(listAt + listed.length), 8);
    const end = Buffer.alloc(22, 0xff);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(0, 20);
    return Buffer.concat([local, content, listed, end64, locator, end]);
}

test('names, sizes and content, also with a comment at the end', async () => {
    const zip = new AdmZip();
    zip.addFile('map/日本.txt', Buffer.from('hello'));
    zip.addZipComment('made for a test');
    const file = save(zip.toBuffer());
    const [entry] = await listZip(file);
    expect(entry).toMatchObject({ entryName: 'map/日本.txt', size: 5 });
    expect(String(await read(file, entry))).toBe('hello');
});

test('a zip in the format for large files', async () => {
    const file = save(largeFormat(Buffer.from('hello')));
    const [entry] = await listZip(file);
    expect(String(await read(file, entry))).toBe('hello');
});

test.each([
    ['nothing', Buffer.alloc(0)],
    ['words', Buffer.from('no zip at all, only words that go on')],
])('%s is no zip', async (_name, content) => {
    await expect(listZip(save(content))).rejects.toThrow('not a zip file');
});

test('a file that is shorter than the list says is an error, not a half picture', async () => {
    const zip = new AdmZip();
    zip.addFile('a.txt', Buffer.alloc(1000, 'ab'));
    const file = save(zip.toBuffer());
    const [entry] = await listZip(file);
    await expect(read(file, { ...entry, size: 2000 })).rejects.toThrow('damaged');
});
