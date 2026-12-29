/**
 * Source Utilities
 * Helper functions for media source management
 */

/**
 * Check if a specific source type is enabled in config
 * @param {Object} config - Application configuration
 * @param {string} sourceType - Source type to check (e.g., 'plex', 'jellyfin', 'tmdb')
 * @returns {boolean} True if the source type is enabled
 */
function isSourceTypeEnabled(config, sourceType) {
    if (!config.mediaServers) {
        return false;
    }

    const server = config.mediaServers.find(s => s.type === sourceType);
    return server && server.enabled === true;
}

/**
 * The film and series libraries that are chosen for a server.
 * @param {any} server - Server from the configuration
 * @returns {string[]}
 */
const chosenLibraryNames = server => [
    ...new Set([...(server?.movieLibraryNames || []), ...(server?.showLibraryNames || [])]),
];

/**
 * Whether counts have to include a library: the chosen ones, or all when none are chosen.
 * @param {any} server - Server from the configuration
 * @returns {(name: string) => boolean}
 */
function libraryInUse(server) {
    const chosen = new Set(chosenLibraryNames(server));
    return name => chosen.size === 0 || chosen.has(name);
}

/**
 * Libraries that are chosen in the settings but that their server no longer has.
 * @param {any} config - Configuration with mediaServers
 * @param {{type: string, hostname: string, port: number|string}} asked - The server that gave
 *   `names`; not in the settings yet while the admin types its address
 * @param {string[]} names - The libraries that exist
 * @returns {Array<{server: string, type: string, name: string}>}
 */
function findMissingLibraries(config, asked, names) {
    const addressOf = ({ hostname, port }) =>
        `${String(hostname || '')
            .trim()
            .replace(/^https?:\/\//i, '')}:${port}`;
    const server = config.mediaServers?.find(
        s => s.type === asked.type && addressOf(s) === addressOf(asked)
    );
    if (!server) return [];
    const known = new Set(names);
    return [...new Set([...chosenLibraryNames(server), ...(server.musicLibraryNames || [])])]
        .filter(name => !known.has(name))
        .map(name => ({ server: server.name, type: server.type, name }));
}

module.exports = {
    isSourceTypeEnabled,
    libraryInUse,
    findMissingLibraries,
};
