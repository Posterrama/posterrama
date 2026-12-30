/**
 * Fetches the file with the extras of Front Row. It is in a public place, sealed; the licence has
 * the key that opens it. Nothing of the licence or its owner is sent.
 *
 * Only reads and checks. index.js decides when, and puts in place what comes out.
 */
const { TryLater, checkIndex, choose, openFile } = require('./download');
const { Bad, allowed } = require('./licence');
const { MAX_BYTES } = require('./package');

const MAX_LIST = 2 * 1024 * 1024;
const PATIENCE_MS = 60 * 1000;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}$/;

/** The other side did not answer as it should: no internet, or something is wrong over there */
class NoAnswer extends Error {}

/** One file, never more of it than was agreed */
async function get(url, most) {
    try {
        const response = await fetch(url, {
            headers: { 'User-Agent': 'Posterrama' },
            signal: AbortSignal.timeout(PATIENCE_MS),
            cache: 'no-store',
        });
        if (!response.ok || !response.body) throw new Error(`status ${response.status}`);
        const parts = [];
        let size = 0;
        for await (const part of response.body) {
            size += part.length;
            if (size > most) throw new Error('larger than expected');
            parts.push(part);
        }
        return Buffer.concat(parts);
    } catch (error) {
        throw new NoAnswer(error?.cause?.code || error?.message || 'no answer');
    }
}

/**
 * Files that belong to this licence, but that its key does not open: they are of a later month, or
 * of a newer secret. choose() leaves them out without a word.
 */
const lockedIn = ({ files }, fields) =>
    files.filter(
        ({ id, built, fix_for: fixFor = null }) =>
            allowed(fields, built, { fixFor }).ok &&
            (id !== fields.download.id || (fixFor || built).slice(0, 7) > fields.download.until)
    );
function chooseFrom(index, fields) {
    try {
        return choose(index, fields);
    } catch (error) {
        const last = fields.download && lockedIn(index, fields).pop();
        if (!last) throw error;
        throw new Bad(
            `version ${last.version} is there, but your licence does not open it. Please ask for a new licence`
        );
    }
}

/**
 * The newest file that belongs to this licence
 * @param {Object} about
 * @param {string} about.product
 * @param {string} about.url - Address of the folder with index.json
 * @param {string[]} about.keys - Public keys that the list may be signed with
 * @param {any} about.fields - What is in the licence
 * @param {number} about.serial - Of the newest list that was seen here
 * @param {(entry: any) => boolean} about.isWanted - Whether to fetch it, now that it is known which one it is
 * @returns {Promise<{serial: number, entry: any, bytes: Buffer|null, locked: any[]}>}
 */
async function fetchNewest({ product, url, keys, fields, serial, isWanted }) {
    const at = name => new URL(name, url.endsWith('/') ? url : `${url}/`).toString();
    const [raw, signature] = [
        await get(at('index.json'), MAX_LIST),
        await get(at('index.json.sig'), 4096),
    ];
    const index = checkIndex(product, raw, signature, keys, serial);
    const entry = chooseFrom(index, fields);
    const answer = { serial: index.serial, entry, bytes: null, locked: lockedIn(index, fields) };
    if (!NAME.test(entry.name) || !(entry.size <= MAX_BYTES * 1.1))
        throw new NoAnswer('the list has a file that cannot be right');
    if (!isWanted(entry)) return answer;
    const sealed = await get(at(entry.name), entry.size);
    return { ...answer, bytes: openFile(fields, entry, sealed) };
}

module.exports = { NoAnswer, TryLater, fetchNewest };
