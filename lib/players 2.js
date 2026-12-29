/**
 * Which players count for "Now playing", and the ones that are asked directly: Kodi, and the media
 * players that Home Assistant knows.
 */

const KODI = 'kodi';
const HOME_ASSISTANT = 'homeassistant';
const KODI_PORT = 8080;
// Both are kept in .env, like the token of Plex
const KODI_PASSWORD = 'KODI_PASSWORD';
const HOME_ASSISTANT_TOKEN = 'HOME_ASSISTANT_TOKEN';
const PLAYER_SECRETS = [KODI_PASSWORD, HOME_ASSISTANT_TOKEN];
// More would make every look at Home Assistant slow
const MAX_ENTITIES = 20;

const isEntity = id => /^media_player\.[a-z0-9_]+$/.test(String(id));

/**
 * Kodi and Home Assistant as far as they are in use. `name` is how the image proxy finds one
 * again, `label` is what people call it.
 * @param {any} config
 * @returns {Array<any>}
 */
function playerServers(config) {
    const { kodi, homeAssistant } = config?.players || {};
    const servers = [];
    if (kodi?.enabled === true && kodi.hostname)
        servers.push({
            type: KODI,
            name: 'now-playing-kodi',
            label: 'Kodi',
            hostname: String(kodi.hostname),
            port: kodi.port || KODI_PORT,
            username: kodi.username || '',
            password: process.env[KODI_PASSWORD] || '',
            insecureHttps: kodi.insecureHttps === true,
        });
    const token = process.env[HOME_ASSISTANT_TOKEN];
    if (homeAssistant?.enabled === true && homeAssistant.url && token)
        servers.push({
            type: HOME_ASSISTANT,
            name: 'now-playing-home-assistant',
            label: 'Home Assistant',
            url: String(homeAssistant.url),
            token,
            insecureHttps: homeAssistant.insecureHttps === true,
            entities: (Array.isArray(homeAssistant.entities) ? homeAssistant.entities : [])
                .filter(isEntity)
                .slice(0, MAX_ENTITIES),
        });
    return servers;
}

/**
 * The name of a player that stays the same: the number that the player gives itself. Only a player
 * without one goes by what it is called.
 * @param {string} source - 'plex', 'jellyfin', 'kodi' or 'homeassistant'
 * @param {{id?: any, name?: any}} player
 * @returns {string|null}
 */
function playerId(source, { id, name }) {
    if (id) return `${source}:${id}`;
    return name ? `${source}:name:${name}` : null;
}

/** The players in a setting; a list of plain ids is fine too */
const chosenPlayers = settings =>
    (Array.isArray(settings?.players) ? settings.players : [])
        .map(one => (typeof one === 'string' ? one : one?.id))
        .filter(id => typeof id === 'string' && id);

const chosenLibraries = settings =>
    (Array.isArray(settings?.libraries) ? settings.libraries : []).filter(
        name => typeof name === 'string' && name
    );

module.exports = {
    KODI,
    HOME_ASSISTANT,
    KODI_PORT,
    KODI_PASSWORD,
    HOME_ASSISTANT_TOKEN,
    PLAYER_SECRETS,
    MAX_ENTITIES,
    isEntity,
    playerServers,
    playerId,
    chosenPlayers,
    chosenLibraries,
};
