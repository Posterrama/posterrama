/**
 * Whether a cover may be fetched from the address that a Kaleidescape gives for it.
 *
 * The player names a whole address, and in a system with a server that is not the player itself. The
 * image proxy needs no login, so this keeps it from becoming a way to anything else in the house:
 * only the folder with covers, only on the player or on another device in the home network, and (see
 * playing-images.js) only an address that a player in use gave for what is playing.
 */

const net = require('net');

const COVER_PATH = /^\/panelcoverart(\/[\w-]+)+\.(jpe?g|png)$/i;

/** An address that only exists inside a house; not this computer itself */
function isHomeAddress(host) {
    if (net.isIP(host) !== 4) return false;
    const [a, b] = host.split('.').map(Number);
    return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

/**
 * @param {{hostname: string}} server - The player, from playerServers()
 * @param {any} address - What it gave as the address of the cover
 * @returns {string|null} The address to fetch
 */
function coverAddress(server, address) {
    if (typeof address !== 'string' || !URL.canParse(address)) return null;
    // The parser quietly repairs these, and what it makes of them is not what was given
    if (/[\\\s%]|\/\.{1,2}(\/|$)/.test(address)) return null;
    const url = new URL(address);
    if (url.protocol !== 'http:' || url.username || url.password || url.search || url.hash)
        return null;
    if (!COVER_PATH.test(url.pathname)) return null;
    const isPlayer = url.hostname.toLowerCase() === String(server?.hostname || '').toLowerCase();
    if (isPlayer) return url.href;
    return isHomeAddress(url.hostname) && !url.port ? url.href : null;
}

module.exports = { coverAddress, isHomeAddress };
