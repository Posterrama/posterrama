/**
 * The pictures of what is playing on Kodi and in Home Assistant.
 *
 * Their own addresses can hold a password of a network folder or a key, so a display gets a number
 * instead. The image proxy only fetches what has such a number: nobody can use it to look at
 * something else on Kodi or in Home Assistant.
 */

const crypto = require('crypto');

const MAX_IMAGES = 200;
const PREFIX = '/playing/';

/** @type {Map<string, string>} */
const known = new Map();

/**
 * @param {string} type - The kind of server
 * @param {string|null} path - Path on that server
 * @returns {string|null} The path to ask the image proxy for
 */
function rememberImage(type, path) {
    if (!path) return null;
    const key = `${type}:${crypto.createHash('sha256').update(path).digest('hex').slice(0, 32)}`;
    // To the end, so that what is on screen now is the last to go
    known.delete(key);
    known.set(key, path);
    if (known.size > MAX_IMAGES) known.delete(known.keys().next().value ?? '');
    return PREFIX + key.slice(type.length + 1);
}

/** The path on the server itself, or null when nothing with this picture was playing */
function originalImage(type, path) {
    if (!String(path).startsWith(PREFIX)) return null;
    return known.get(`${type}:${path.slice(PREFIX.length)}`) || null;
}

/** Address for a display */
const imageUrl = (server, path) => {
    const image = rememberImage(server.type, path);
    return image && `/image?server=${encodeURIComponent(server.name)}&path=${image}`;
};

module.exports = { rememberImage, originalImage, imageUrl };
