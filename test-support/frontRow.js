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
    return {
        pack: pack.privateKey,
        sale: sale.privateKey,
        trusted: {
            packageKeys: [String(pack.publicKey.export({ type: 'spki', format: 'pem' }))],
            licenceKeys: [
                sale.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
            ],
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

module.exports = { BUYER, makeKeys, makeLicence, makePackage };
