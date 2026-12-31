/** Whether an address is of this computer or its own network, and not of somebody on the internet */
const net = require('net');

const home = new net.BlockList();
for (const [address, bits] of /** @type {Array<[string, number]>} */ ([
    ['127.0.0.0', 8],
    ['10.0.0.0', 8],
    ['172.16.0.0', 12],
    ['192.168.0.0', 16],
    ['169.254.0.0', 16],
    ['100.64.0.0', 10], // Tailscale and other private networks
]))
    home.addSubnet(address, bits);
for (const [address, bits] of /** @type {Array<[string, number]>} */ ([
    ['::1', 128],
    ['fc00::', 7],
    ['fe80::', 10],
]))
    home.addSubnet(address, bits, 'ipv6');

/** @param {string|undefined} ip @returns {boolean} */
function isHomeAddress(ip) {
    const address = String(ip || '')
        .replace(/^::ffff:(?=\d+\.)/i, '')
        .replace(/%.*$/, '');
    const family = net.isIP(address);
    return family > 0 && home.check(address, family === 6 ? 'ipv6' : 'ipv4');
}

module.exports = { isHomeAddress };
