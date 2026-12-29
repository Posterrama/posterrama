'use strict';
/**
 * Get the file of a product that this licence is for, and open it: the same as download.py. Copy this file and licence.cjs into
 * the product; no packages needed.
 *
 *   const index = checkIndex('myproduct', raw, sig, INDEX_KEYS, lastSerial);   // buffers of index.json and index.json.sig
 *   const entry = choose(index, d);                                            // d: what licence.read() gave
 *   const data = openFile(d, entry, sealed);                                   // buffer in, buffer out
 *
 * The key in a licence opens all files up to and including its month and none of later. Never show it or write it to a log.
 */
const crypto = require('node:crypto');
const { Bad, allowed } = require('./licence');

/**
 * The list and its signature do not belong together: usually a new version is being published at this moment. Open nothing, keep
 * what is installed and try again later. Tell the owner only when it stays like this.
 */
class TryLater extends Bad {}

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const sha256 = x => crypto.createHash('sha256').update(x).digest('hex');
const dayOf = entry => entry.fix_for || entry.built;

/** The key of an earlier month. */
function stepBack(key, month, to) {
    const n = x => Number(x.slice(0, 4)) * 12 + Number(x.slice(5, 7));
    const steps = n(month) - n(to);
    if (steps < 0) throw new Bad('this file is newer than your licence');
    let k = key;
    for (let i = 0; i < steps; i += 1) k = sha256(k);
    return k;
}

/** The list of files. `seen`: the highest serial this installation had, so nobody can put back an older list and hide a repair. */
function checkIndex(product, raw, sig, keys, seen = 0) {
    const good = keys.some(k => {
        const key = crypto.createPublicKey({
            key: Buffer.from(k, 'base64'),
            format: 'der',
            type: 'spki',
        });
        return (
            key.asymmetricKeyType === 'rsa' &&
            key.asymmetricKeyDetails.modulusLength >= 3072 &&
            crypto.verify('sha256', raw, key, sig)
        );
    });
    if (!good)
        throw new TryLater(
            'the list of files does not fit its signature, please try again in a few minutes'
        );
    const index = JSON.parse(raw.toString('utf8'));
    if (index.product !== product) throw new Bad('the list of files is of another product');
    if (index.serial < seen) throw new Bad('the list of files is older than the one before');
    return index;
}

/**
 * The newest file that this licence may use, by day and not only by month.
 * @param {any} index
 * @param {any} d
 * @param {{arch?: string, today?: string}} [options]
 */
function choose(index, d, { arch = 'all', today } = {}) {
    if (!has(d, 'download'))
        throw new Bad('this licence has no key for the download, please ask for a new one');
    let why = 'there is no file for this licence';
    const good = index.files.filter(x => {
        if (x.id !== d.download.id || !['all', arch].includes(x.arch || 'all')) return false;
        const a = allowed(d, x.built, { fixFor: x.fix_for || null, ...(today ? { today } : {}) });
        if (!a.ok) why = a.why;
        return a.ok && dayOf(x).slice(0, 7) <= d.download.until;
    });
    if (!good.length) throw new Bad(why);
    // the newest day, and on the same day the higher version, as numbers: 1.10 is above 1.9. After that the last one in the list
    const rank = x => {
        const n = /^v?([0-9]+(?:\.[0-9]+)*|)/.exec(x.version)[1].split('.');
        return [
            dayOf(x),
            x.built,
            ...[0, 1, 2, 3].map(i => (n[i] || '').replace(/^0+/, '').padStart(20, '0')),
        ].join(' ');
    };
    return good.reduce((a, b) => (rank(b) >= rank(a) ? b : a));
}

/** Check the downloaded file and open it: openssl's own format, so `openssl enc -d` opens it as well. */
function openFile(d, entry, sealed) {
    if (sealed.length !== entry.size || sha256(sealed) !== entry.sha256)
        throw new Bad('the download is damaged, please try again');
    const key = stepBack(d.download.key, d.download.until, dayOf(entry).slice(0, 7));
    const secret = crypto.pbkdf2Sync(key, sealed.subarray(8, 16), 10000, 48, 'sha256');
    try {
        const open = crypto.createDecipheriv(
            'aes-256-cbc',
            secret.subarray(0, 32),
            secret.subarray(32)
        );
        return Buffer.concat([open.update(sealed.subarray(16)), open.final()]);
    } catch {
        throw new Bad('this licence does not open the download, please ask for a new one');
    }
}

module.exports = { TryLater, checkIndex, choose, openFile, stepBack };
