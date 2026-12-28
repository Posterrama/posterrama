/**
 * Tells which version of the API answers, and refuses requests for one that does not exist
 */

/**
 * @param {Object} options
 * @param {string} options.version - The version that runs
 * @returns {import('express').RequestHandler} Middleware
 */
module.exports = function apiVersion({ version }) {
    return (req, res, next) => {
        const currentVersion = version;
        const acceptedVersion = req.headers['accept-version'];

        // Always add current API version to response headers
        res.setHeader('X-API-Version', currentVersion);

        // Check if client requests specific version
        if (acceptedVersion) {
            // Clients may ask for the running major version, with or without minor and patch numbers.
            // The API is backwards compatible with 1.2, which older clients still send.
            const major = currentVersion.split('.')[0];
            const requested = String(acceptedVersion).trim();
            const isSupported =
                /^1\.2(\.[0-5])?$/.test(requested) ||
                (/^\d+(\.\d+){0,2}$/.test(requested) && requested.split('.')[0] === major);

            if (!isSupported) {
                return res.status(400).json({
                    error: `Unsupported API version: ${requested.slice(0, 20)}. Supported versions: 1.2.0, 1.2.1, 1.2.2, 1.2.3, 1.2.4, 1.2.5, ${currentVersion}`,
                });
            }
        }

        next();
    };
};
