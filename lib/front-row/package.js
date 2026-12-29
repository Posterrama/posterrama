/**
 * The closed part of Posterrama Front Row is one signed file:
 * mark | 64 bytes of signature (Ed25519) | length of the header | header (JSON) | zip
 *
 * The signature tells that it comes from Posterrama and that nothing in it was changed. It covers
 * a text with its purpose too, so that nothing else that is signed can pass for such a file.
 */
const crypto = require('crypto');
const AdmZip = require('adm-zip');

const MARK = Buffer.from('POSTERRAMA-FRONT-ROW-1\n');
const PURPOSE = Buffer.from('posterrama front row package v1\0');
const SIGNATURE = 64;
/** What the closed part may use of Posterrama, see host.js. Another number is another agreement. */
const HOST_API = 1;
const MAX_BYTES = 30 * 1024 * 1024;

/** A file that cannot be used, with a sentence for the admin */
class PackageError extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}

/**
 * Makes the file
 * @param {{version: string, built: string, fixFor?: string, api?: number}} header - fixFor: a
 *   repair counts as the version of that day, so who has that one may use it
 * @param {Buffer} zip
 * @param {crypto.KeyLike} privateKey
 */
function seal(header, zip, privateKey) {
    const head = Buffer.from(JSON.stringify({ api: HOST_API, ...header }));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(head.length);
    const body = Buffer.concat([length, head, zip]);
    const signature = crypto.sign(null, Buffer.concat([PURPOSE, body]), privateKey);
    return Buffer.concat([MARK, signature, body]);
}

/**
 * Checks first and unpacks after. The bytes that were checked are the bytes that are used:
 * nothing is written to the disk in between.
 * @param {Buffer} bytes
 * @param {string[]} keys - Public keys that are trusted (PEM)
 * @returns {{header: {api: number, version: string, built: string, fixFor?: string}, files: Map<string, Buffer>}}
 */
function open(bytes, keys) {
    const start = MARK.length + SIGNATURE;
    if (bytes.length < start + 4 || !bytes.subarray(0, MARK.length).equals(MARK))
        throw new PackageError('not_a_package', 'This is not a file of Front Row');
    const signature = bytes.subarray(MARK.length, start);
    const signed = Buffer.concat([PURPOSE, bytes.subarray(start)]);
    if (!keys.some(key => crypto.verify(null, signed, key, signature)))
        throw new PackageError(
            'changed',
            'This file of Front Row is damaged, or it does not come from Posterrama'
        );
    const size = bytes.readUInt32BE(start);
    const header = JSON.parse(bytes.subarray(start + 4, start + 4 + size).toString());
    if (header.api !== HOST_API)
        throw new PackageError(
            'other_api',
            header.api > HOST_API
                ? 'This Front Row needs a newer Posterrama. Update Posterrama first'
                : 'This Front Row is too old for this Posterrama. A newer one is needed'
        );
    const files = new Map();
    for (const entry of new AdmZip(bytes.subarray(start + 4 + size)).getEntries())
        if (!entry.isDirectory) files.set(entry.entryName, entry.getData());
    return { header, files };
}

module.exports = { HOST_API, MAX_BYTES, PackageError, seal, open };
