/**
 * Which players count for "Now playing", and the ones that are asked directly: Kodi, the media
 * players that Home Assistant knows, and the players of a home cinema.
 */

const net = require('net');

const KODI = 'kodi';
const HOME_ASSISTANT = 'homeassistant';
const KALEIDESCAPE = 'kaleidescape';
const ZIDOO = 'zidoo';
const DUNE = 'dune';
const KODI_PORT = 8080;
// Both are kept in .env, like the token of Plex
const KODI_PASSWORD = 'KODI_PASSWORD';
const HOME_ASSISTANT_TOKEN = 'HOME_ASSISTANT_TOKEN';
const PLAYER_SECRETS = [KODI_PASSWORD, HOME_ASSISTANT_TOKEN];
// More would make every look at Home Assistant slow
const MAX_ENTITIES = 20;

/**
 * The players of a home cinema. There can be several of one kind, and none of them has a login.
 * @type {Object<string, {name: string, port: number}>}
 */
const DEVICE_TYPES = {
    [KALEIDESCAPE]: { name: 'Kaleidescape', port: 10000 },
    [ZIDOO]: { name: 'Zidoo', port: 9529 },
    [DUNE]: { name: 'Dune HD', port: 80 },
};
const MAX_DEVICES = 20;
const isDeviceId = id => /^[a-z0-9-]{1,40}$/.test(String(id));

const isPort = port => Number.isInteger(port) && port > 0 && port < 65536;

const isEntity = id => /^media_player\.[a-z0-9_]+$/.test(String(id));
/** What film night may turn on in Home Assistant */
const isLight = id => /^(scene|script)\.[a-z0-9_]+$/.test(String(id));

/** "http://192.168.1.30:8080/" is typed as often as "192.168.1.30". IPv6 gets the brackets of a URL. */
function splitAddress(address) {
    const text = String(address || '')
        .trim()
        .replace(/^[a-z]+:\/\//i, '')
        .replace(/\/.*$/, '');
    if (net.isIPv6(text)) return { host: `[${text}]`, port: 0 };
    const [, host = text, port] = /^([^:]+|\[.+\]):(\d{1,5})$/.exec(text) || [];
    return { host, port: Number(port) || 0 };
}

/** One player of a home cinema, or null when it is not complete */
function deviceServer({ id, type, name, hostname, port } = /** @type {any} */ ({})) {
    const about = Object.hasOwn(DEVICE_TYPES, String(type)) && DEVICE_TYPES[type];
    const { host, port: typed } = splitAddress(hostname);
    if (!about || !host || !isDeviceId(id)) return null;
    return {
        id: String(id),
        type,
        name: `now-playing-${type}-${id}`,
        label: String(name || '').trim() || about.name,
        hostname: host,
        port: [Number(port), typed].find(isPort) || about.port,
    };
}

/** @returns {Array<any>} The players of a home cinema that are in use; every id once */
function deviceServers(config) {
    const devices = config?.players?.devices;
    const seen = new Set();
    return (Array.isArray(devices) ? devices : [])
        .filter(one => one?.enabled === true)
        .map(deviceServer)
        .filter(one => one && !seen.has(one.id) && seen.add(one.id))
        .slice(0, MAX_DEVICES);
}

/**
 * Every player that is in use. `name` is how the image proxy finds one again, `label` is what
 * people call it.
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
    return [...servers, ...deviceServers(config)];
}

/** The Home Assistant that is connected, or undefined */
const homeAssistantServer = config =>
    playerServers(config).find(one => one.type === HOME_ASSISTANT);

/**
 * The name of a player that stays the same: the number that the player gives itself. Only a player
 * without one goes by what it is called.
 * @param {string} source - 'plex', 'jellyfin', 'kodi', 'homeassistant' or a type of DEVICE_TYPES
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
    KALEIDESCAPE,
    ZIDOO,
    DUNE,
    KODI_PORT,
    KODI_PASSWORD,
    HOME_ASSISTANT_TOKEN,
    PLAYER_SECRETS,
    MAX_ENTITIES,
    MAX_DEVICES,
    DEVICE_TYPES,
    isEntity,
    isLight,
    isDeviceId,
    deviceServer,
    deviceServers,
    playerServers,
    homeAssistantServer,
    playerId,
    chosenPlayers,
    chosenLibraries,
};
