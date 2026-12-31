/**
 * The pictures of what is playing on Kodi, in Home Assistant and on the players of a home cinema.
 *
 * Their own addresses can hold a password of a network folder or a key, so a display gets a number
 * instead. The image proxy only fetches what has such a number: nobody can use it to look at
 * something else on a player. A number belongs to one player.
 */

const crypto = require('crypto');

const MAX_IMAGES = 200;
const PREFIX = '/playing/';

/** @type {Map<string, string>} */
const known = new Map();

/**
 * @param {string} server - Name of the server
 * @param {string|null} path - Path on that server
 * @param {string} [about] - What it is a picture of, when a player uses one path for several
 * @returns {string|null} The path to ask the image proxy for
 */
function rememberImage(server, path, about = '') {
    if (!path) return null;
    const number = crypto
        .createHash('sha256')
        .update(about ? `${path}\n${about}` : path)
        .digest('hex')
        .slice(0, 32);
    const key = `${server}:${number}`;
    // To the end, so that what is on screen now is the last to go
    known.delete(key);
    known.set(key, path);
    if (known.size > MAX_IMAGES) known.delete(known.keys().next().value ?? '');
    return PREFIX + number;
}

/** The path on the server itself, or null when nothing with this picture was playing */
function originalImage(server, path) {
    if (!String(path).startsWith(PREFIX)) return null;
    return known.get(`${server}:${path.slice(PREFIX.length)}`) || null;
}

/** Address for a display */
const imageUrl = (server, path, about) => {
    const image = rememberImage(server.name, path, about);
    return image && `/image?server=${encodeURIComponent(server.name)}&path=${image}`;
};

module.exports = { rememberImage, originalImage, imageUrl };
