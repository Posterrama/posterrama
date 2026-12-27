const fs = require('fs');
const path = require('path');

const DEFAULT_NAMES = {
    plex: 'Plex Server',
    jellyfin: 'Jellyfin Server',
    emby: 'Emby Server',
    romm: 'RomM Server',
    tmdb: 'TMDB',
    local: 'Local Media',
};

/**
 * Give every media server without a name a generated, unique one. Mutates the given object.
 * Names are the key the image proxy and media routes use to find a server.
 *
 * @param {object} rawConfig - Plain config.json content
 * @returns {boolean} True when a name was added
 */
function repairMediaServerNames(rawConfig) {
    const servers = rawConfig?.mediaServers;
    if (!Array.isArray(servers)) return false;

    const used = new Set(servers.map(s => s?.name).filter(Boolean));
    let changed = false;
    servers.forEach((server, index) => {
        if (!server || typeof server !== 'object' || server.name) return;
        const base = DEFAULT_NAMES[server.type] || 'Media Server';
        let name = index > 0 ? `${base} ${index + 1}` : base;
        for (let n = index + 2; used.has(name); n++) name = `${base} ${n}`;
        used.add(name);
        server.name = name;
        changed = true;
    });
    return changed;
}

/**
 * Persist missing media server names to config.json at startup.
 *
 * Works on the file's own content (never on the Config instance, which also carries defaults
 * and environment secrets) and replaces the file atomically, so an interrupted write cannot
 * leave a truncated config.json behind.
 *
 * @param {string} configPath - Absolute path to config.json
 * @returns {boolean} True when the file was updated
 */
function migrateMediaServerNames(configPath) {
    const rawConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (!repairMediaServerNames(rawConfig)) return false;

    const { mode } = fs.statSync(configPath);
    const tempPath = path.join(
        path.dirname(configPath),
        `.${path.basename(configPath)}.${process.pid}.tmp`
    );
    try {
        fs.writeFileSync(tempPath, JSON.stringify(rawConfig, null, 2), { mode });
        fs.renameSync(tempPath, configPath);
    } catch (error) {
        fs.rmSync(tempPath, { force: true });
        throw error;
    }
    return true;
}

module.exports = { repairMediaServerNames, migrateMediaServerNames };
