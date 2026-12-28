/** Can the server listen on a port? Only trying tells. */
const net = require('net');

const REASONS = {
    EADDRINUSE: 'is in use by another program',
    EACCES: 'may not be used by Posterrama: choose one above 1023',
};

/**
 * @param {number} port
 * @returns {Promise<string|null>} Why the port cannot be used, or null when it can
 */
function whyPortUnusable(port) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        return Promise.resolve('is not a number between 1 and 65535');
    }
    return new Promise(resolve => {
        const probe = net.createServer();
        probe.once('error', error => {
            const { code } = /** @type {NodeJS.ErrnoException} */ (error);
            resolve(REASONS[code || ''] || `cannot be used (${code || error.message})`);
        });
        // Without an address, the same as the server itself
        probe.listen(port, () => probe.close(() => resolve(null)));
    });
}

/**
 * Check the ports of settings that are about to be saved. A port that did not change is not checked:
 * it must not get in the way of other changes.
 * @param {Object} options
 * @param {any} options.before - Stored config
 * @param {any} options.after - Config about to be saved
 * @param {string} [options.envPort] - SERVER_PORT about to be saved
 * @param {number[]} [options.ownPorts] - Ports this server listens on itself
 * @returns {Promise<{field: string, message: string}|null>} What is wrong
 */
async function findPortProblem({ before, after, envPort, ownPorts = [] }) {
    const site = config =>
        config?.siteServer?.enabled ? Number(config.siteServer.port) || 4001 : 0;
    const envChanged = !!envPort && envPort !== process.env.SERVER_PORT;
    const mainPorts = [
        after.serverPort !== before.serverPort && after.serverPort != null
            ? { field: 'serverPort', port: Number(after.serverPort) }
            : null,
        envChanged ? { field: 'serverPort', port: Number(envPort) } : null,
    ].filter(one => one !== null);
    const sitePort = site(after);
    const wanted = [
        ...mainPorts,
        ...(sitePort && sitePort !== site(before)
            ? [{ field: 'siteServer.port', port: sitePort }]
            : []),
    ];

    for (const { field, port } of wanted) {
        // SERVER_PORT wins from config.json
        const mainPort = Number(envPort || process.env.SERVER_PORT || after.serverPort) || 4000;
        const other = field === 'serverPort' ? sitePort : mainPort;
        if (port === other) {
            return {
                field,
                message: `Port ${port} is used twice: Posterrama and its public page each need their own port`,
            };
        }
        const reason = ownPorts.includes(port) ? null : await whyPortUnusable(port);
        if (reason) return { field, message: `Port ${port} ${reason}. Nothing was saved.` };
    }
    return null;
}

module.exports = { findPortProblem, whyPortUnusable };
