/**
 * Reads one file out of a ZIP without reading the rest: a posterpack can hold a trailer of hundreds
 * of MB, and a browser asks for that in many parts.
 */
const { Readable, pipeline } = require('stream');
const fs = require('fs');
const zlib = require('zlib');

/** @typedef {{entryName: string, method: number, packedSize: number, size: number, offset: number, isEncrypted: boolean}} ZipEntry */

const END = 0x06054b50;
const END_64 = 0x06064b50;
const END_64_LOCATOR = 0x07064b50;
const LISTED_FILE = 0x02014b50;
const FILE = 0x04034b50;
const END_SIZE = 22;
const LOCATOR_SIZE = 20;
const MAX_COMMENT = 0xffff;
// Some 100,000 files; a posterpack has about ten
const MAX_LIST_BYTES = 10 * 1024 * 1024;
const REMEMBER_ZIPS = 200;
const REMEMBER_UP_TO = 100;

/** Lists of files that were read, by path @type {Map<string, {size: number, mtimeMs: number, entries: ZipEntry[]}>} */
const known = new Map();

const damaged = () => new Error('This is not a zip file, or it is damaged');

/** @param {fs.promises.FileHandle} handle */
async function readAt(handle, position, length) {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, position);
    if (bytesRead < length) throw damaged();
    return buffer;
}

/** Where the list of files is, which is written at the end */
async function findList(handle, size) {
    const start = Math.max(0, size - END_SIZE - MAX_COMMENT - LOCATOR_SIZE);
    const tail = await readAt(handle, start, size - start);
    let at = tail.length - END_SIZE;
    while (at >= 0 && tail.readUInt32LE(at) !== END) at--;
    if (at < 0) throw damaged();
    const locator = at - LOCATOR_SIZE;
    if (locator >= 0 && tail.readUInt32LE(locator) === END_64_LOCATOR) {
        const end = await readAt(handle, Number(tail.readBigUInt64LE(locator + 8)), 56);
        if (end.readUInt32LE(0) !== END_64) throw damaged();
        return { length: Number(end.readBigUInt64LE(40)), offset: Number(end.readBigUInt64LE(48)) };
    }
    return { length: tail.readUInt32LE(at + 12), offset: tail.readUInt32LE(at + 16) };
}

/** Sizes that do not fit in 32 bits are in the extra field, in this order and only those */
function readLargeSizes(extra, entry) {
    for (let at = 0; at + 4 <= extra.length; at += 4 + extra.readUInt16LE(at + 2)) {
        if (extra.readUInt16LE(at) !== 1) continue;
        let next = at + 4;
        for (const key of ['size', 'packedSize', 'offset']) {
            if (entry[key] !== 0xffffffff) continue;
            entry[key] = Number(extra.readBigUInt64LE(next));
            next += 8;
        }
        return;
    }
}

/** @returns {ZipEntry[]} */
function parseList(list) {
    const entries = [];
    for (let at = 0; at + 46 <= list.length;) {
        if (list.readUInt32LE(at) !== LISTED_FILE) throw damaged();
        const nameEnd = at + 46 + list.readUInt16LE(at + 28);
        const extraEnd = nameEnd + list.readUInt16LE(at + 30);
        const entry = {
            entryName: list.toString('utf8', at + 46, nameEnd),
            method: list.readUInt16LE(at + 10),
            packedSize: list.readUInt32LE(at + 20),
            size: list.readUInt32LE(at + 24),
            offset: list.readUInt32LE(at + 42),
            isEncrypted: (list.readUInt16LE(at + 8) & 1) === 1,
        };
        readLargeSizes(list.subarray(nameEnd, extraEnd), entry);
        entries.push(entry);
        at = extraEnd + list.readUInt16LE(at + 32);
    }
    return entries;
}

/**
 * The files in a ZIP.
 * @param {string} file
 * @returns {Promise<ZipEntry[]>}
 * @throws When it is no ZIP, or a damaged one
 */
async function listZip(file) {
    const handle = await fs.promises.open(file, 'r');
    try {
        const { size, mtimeMs } = await handle.stat();
        const before = known.get(file);
        known.delete(file);
        if (before?.size === size && before.mtimeMs === mtimeMs) {
            // To the end, so that what is used most is the last to go
            known.set(file, before);
            return before.entries;
        }
        const { length, offset } = await findList(handle, size);
        if (length > MAX_LIST_BYTES || offset + length > size) throw damaged();
        const entries = parseList(length ? await readAt(handle, offset, length) : Buffer.alloc(0));
        if (entries.length <= REMEMBER_UP_TO) known.set(file, { size, mtimeMs, entries });
        if (known.size > REMEMBER_ZIPS) known.delete(known.keys().next().value ?? '');
        return entries;
    } finally {
        await handle.close();
    }
}

/** Unpack from the start and pass on only the part that was asked for, so nothing is kept */
async function* unpack(file, dataStart, entry, start, end) {
    const packed = fs.createReadStream(file, {
        start: dataStart,
        end: dataStart + entry.packedSize - 1,
    });
    // The loop below gets the error, and ends both when it stops early
    const unpacked = pipeline(packed, zlib.createInflateRaw(), () => {});
    let at = 0;
    for await (const chunk of unpacked) {
        const part = chunk.subarray(Math.max(0, start - at), Math.max(0, end + 1 - at));
        if (part.length) yield part;
        at += chunk.length;
        if (at > end) return;
    }
    throw damaged();
}

/**
 * A stream of a file in a ZIP, or of a part of it.
 * @param {string} file
 * @param {ZipEntry} entry - From listZip()
 * @param {{start?: number, end?: number}} [range] - First and last byte, both included
 * @returns {Promise<Readable>}
 */
async function openZipEntry(file, entry, { start = 0, end = entry.size - 1 } = {}) {
    const isStored = entry.method === 0;
    if (entry.isEncrypted || !(isStored ? entry.packedSize === entry.size : entry.method === 8))
        throw new Error('This file in the zip is packed in a way that cannot be read');
    const handle = await fs.promises.open(file, 'r');
    let dataStart;
    try {
        const header = await readAt(handle, entry.offset, 30);
        if (header.readUInt32LE(0) !== FILE) throw damaged();
        dataStart = entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
    } finally {
        await handle.close();
    }
    return isStored
        ? fs.createReadStream(file, { start: dataStart + start, end: dataStart + end })
        : Readable.from(unpack(file, dataStart, entry, start, end), { objectMode: false });
}

module.exports = { listZip, openZipEntry };
