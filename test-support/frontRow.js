/**
 * Licences and files for Front Row, signed with keys that are made for the test. Made here from the
 * description of Countersign, and not with the code that checks them.
 */
const crypto = require('crypto');
const AdmZip = require('adm-zip');
const { seal } = require('../lib/front-row/package');

const BUYER = { name: 'Robin Vale', mail: 'robin@example.com', order: 'PR-1042' };

function makeKeys() {
    const pack = crypto.generateKeyPairSync('ed25519');
    const sale = crypto.generateKeyPairSync('rsa', { modulusLength: 3072 });
    const list = crypto.generateKeyPairSync('rsa', { modulusLength: 3072 });
    const der = pair => pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    return {
        pack: pack.privateKey,
        sale: sale.privateKey,
        list: list.privateKey,
        /** The key of the last month, from which those of all others follow */
        months: crypto.randomBytes(32).toString('hex'),
        trusted: {
            packageKeys: [String(pack.publicKey.export({ type: 'spki', format: 'pem' }))],
            licenceKeys: [der(sale)],
            indexKeys: [der(list)],
            withdrawn: [],
        },
    };
}

/** What a buyer gets by mail */
function makeLicence(key, { product = 'posterrama', buyer = BUYER, ...fields } = {}) {
    const tidy = text => text.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const answers = [
        ['name', tidy(buyer.name)],
        ['mail', buyer.mail.toLowerCase()],
        ['order', tidy(buyer.order).replace(/O/g, '0').replace(/[IL]/g, '1')],
    ];
    const salt = crypto.randomBytes(16);
    const check = crypto.scryptSync(
        `${product}-owner-1\n${answers.map(([what, answer]) => `${what}=${answer}\n`).join('')}`,
        salt,
        32,
        { N: 2 ** 15, r: 8, p: 1, maxmem: 2 ** 26 }
    );
    const all = {
        id: 'PR-2026-000042',
        to: buyer.name,
        edition: 'front-row',
        issued: '2026-12-01',
        limits: {},
        owner: {
            asks: answers.map(([what]) => what),
            salt: salt.toString('base64'),
            check: check.toString('base64'),
        },
        ...fields,
    };
    const raw = Buffer.from(`${product}-licence-1\n${JSON.stringify(all)}`);
    const signature = crypto.sign('sha256', raw, key);
    const lines = `${raw.toString('base64')}.${signature.toString('base64')}`.match(/.{1,64}/g);
    const name = `${product.toUpperCase()} LICENCE`;
    return `-----BEGIN ${name}-----\n${lines.join('\n')}\n-----END ${name}-----`;
}

/** The file with the extras. `server` is the code of server.js. */
function makePackage(
    key,
    {
        server = 'exports.start = () => {};',
        version = '1.0.0',
        built = '2027-01-10',
        files = {},
        ...more
    } = {}
) {
    const zip = new AdmZip();
    zip.addFile('server.js', Buffer.from(server));
    for (const [name, text] of Object.entries(files)) zip.addFile(name, Buffer.from(text));
    return seal({ version, built, ...more }, zip.toBuffer(), key);
}

const LAST_MONTH = '2099-12';
/** The key of a month: that of the month after it, hashed */
function keyOf(months, month) {
    const count = text => Number(text.slice(0, 4)) * 12 + Number(text.slice(5, 7));
    let key = months;
    for (let i = count(LAST_MONTH) - count(month); i > 0; i--)
        key = crypto.createHash('sha256').update(key).digest('hex');
    return key;
}
/** What a licence has to open the files up to and including a month */
const downloadOf = (keys, until = LAST_MONTH) => ({
    id: 1,
    until,
    key: keyOf(keys.months, until),
});

/**
 * The folder that everybody can fetch from: { 'index.json': Buffer, … }. A file is
 * { version, built, fix_for, bytes }; bytes is what makePackage gives.
 */
function makeFolder(keys, files, { serial = files.length, product = 'posterrama' } = {}) {
    const folder = {};
    const lines = files.map(({ bytes, ...about }) => {
        const month = (about.fix_for || about.built).slice(0, 7);
        const salt = crypto.randomBytes(8);
        const secret = crypto.pbkdf2Sync(keyOf(keys.months, month), salt, 10000, 48, 'sha256');
        const lock = crypto.createCipheriv(
            'aes-256-cbc',
            secret.subarray(0, 32),
            secret.subarray(32)
        );
        const sealed = Buffer.concat([
            Buffer.from('Salted__'),
            salt,
            lock.update(bytes),
            lock.final(),
        ]);
        const name = `${product}-${about.version}-all-1.sealed`;
        folder[name] = sealed;
        const sha256 = crypto.createHash('sha256').update(sealed).digest('hex');
        return JSON.stringify({ ...about, id: 1, arch: 'all', name, size: sealed.length, sha256 });
    });
    const text = `{"product":"${product}","serial":${serial},"files":[\n${lines.join(',\n')}\n]}\n`;
    folder['index.json'] = Buffer.from(text);
    folder['index.json.sig'] = crypto.sign('sha256', folder['index.json'], keys.list);
    return folder;
}

module.exports = { BUYER, makeKeys, makeLicence, makePackage, downloadOf, makeFolder };
