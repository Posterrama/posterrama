/**
 * Whether Front Row is for sale to everybody. Until then, what gets published says nothing about it:
 * the online demo and docs/openapi-latest.json. Keys that are only on this machine, to develop with,
 * do not count.
 */
const fs = require('fs');
const path = require('path');
const { trusted } = require('../../lib/front-row/keys');

module.exports = function frontRowForSale() {
    let own = {};
    try {
        const file = path.join(__dirname, '..', '..', 'front-row-keys.local.json');
        own = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (_) {
        // The usual situation
    }
    const all = trusted();
    return ['packageKeys', 'licenceKeys'].every(
        kind => all[kind].length > (own[kind]?.length || 0)
    );
};
