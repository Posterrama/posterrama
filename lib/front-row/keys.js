/**
 * Who Posterrama trusts for Front Row. As long as there are no keys here, Front Row is not for
 * sale and nothing of it is shown.
 *
 * front-row-keys.local.json, next to config.json, adds keys while developing. Whoever puts it there
 * can change this program too, so that gives nothing away; and the closed part has its own check.
 */
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('../../config/paths');

/** Public keys for the signature of the file (Ed25519, PEM) */
const PACKAGE_KEYS = [];
/** Public keys for the licences, from Countersign (RSA, base64) */
const LICENCE_KEYS = [];
/** Public keys for the list of files that can be fetched, from Countersign (RSA, base64) */
const INDEX_KEYS = [];
/** The folder on the internet with that list and the sealed files */
const DOWNLOAD_URL = '';
/** Numbers of licences that were paid back */
const WITHDRAWN = [];

function extra() {
    try {
        return JSON.parse(
            fs.readFileSync(path.join(DATA_DIR, 'front-row-keys.local.json'), 'utf8')
        );
    } catch (_) {
        return {};
    }
}

function trusted() {
    const { packageKeys = [], licenceKeys = [], indexKeys = [], downloadUrl } = extra();
    return {
        indexKeys: [...INDEX_KEYS, ...indexKeys],
        downloadUrl: downloadUrl || DOWNLOAD_URL,
        packageKeys: [...PACKAGE_KEYS, ...packageKeys],
        licenceKeys: [...LICENCE_KEYS, ...licenceKeys],
        withdrawn: WITHDRAWN,
    };
}

/** Whether there is a Front Row to show at all */
function isForSale() {
    const { packageKeys, licenceKeys } = trusted();
    return packageKeys.length > 0 && licenceKeys.length > 0;
}

module.exports = { trusted, isForSale };
