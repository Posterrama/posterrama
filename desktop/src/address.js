/** The address of this computer for a TV in the same house. */

// Networks inside this computer, of virtual machines, containers and VPNs: no TV is on those
const NOT_A_HOME =
    /^(lo|utun|awdl|llw|bridge|vmnet|vnic|docker|veth|virbr|tun|tap|ppp|wg|zt|tailscale)|vethernet|virtual|vmware|hyper-v|wsl|vpn|loopback|bluetooth/i;

/** The usual networks at home first; 100.64.0.0/10 is what VPNs such as Tailscale use */
function rank({ name, address }) {
    if (/^169\.254\./.test(address)) return 9;
    if (NOT_A_HOME.test(name)) return 8;
    if (/^192\.168\./.test(address)) return 1;
    if (/^10\./.test(address)) return 2;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(address)) return 3;
    return 4;
}

/**
 * @param {ReturnType<typeof import('os').networkInterfaces>} interfaces
 * @returns {string[]} IPv4 addresses, the most likely one first
 */
function homeAddresses(interfaces) {
    return Object.entries(interfaces)
        .flatMap(([name, all]) => (all || []).map(one => ({ name, ...one })))
        .filter(one => one.family === 'IPv4' && !one.internal)
        .map(one => ({ address: one.address, rank: rank(one) }))
        .filter(one => one.rank < 8)
        .sort((a, b) => a.rank - b.rank)
        .map(one => one.address);
}

module.exports = { homeAddresses };
