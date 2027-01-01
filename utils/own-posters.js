/**
 * Own posters: pictures the owner shows once every so many titles, such as an announcement, house
 * rules or a cinema night poster. They are in a folder of their own, so they are not among the
 * titles, and they also work when the local directory is not used as a source.
 */

const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('../config/paths');
const logger = require('./logger');

const FOLDER = 'own';
const TYPES = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.bmp': 'image/bmp',
};
const EVERY = { min: 2, max: 100, usual: 10 };

const rootOf = config => path.resolve(DATA_DIR, config?.localDirectory?.rootPath || 'media');
const folderOf = config => path.join(rootOf(config), FOLDER);

/** Whether this can be the name of a picture in the folder, and of nothing else */
const isPictureName = name =>
    typeof name === 'string' &&
    !/^\.|[/\\\0]/.test(name) &&
    path.extname(name).toLowerCase() in TYPES;

/**
 * The pictures in the folder, by name
 * @param {any} config
 * @returns {Promise<Array<{name: string, title: string, url: string, size: number}>>}
 */
async function listOwnPosters(config) {
    const folder = folderOf(config);
    let entries;
    try {
        entries = await fs.promises.readdir(folder, { withFileTypes: true });
    } catch (error) {
        // Nothing was uploaded yet
        if (error.code !== 'ENOENT') {
            logger.warn('[Own posters] The folder cannot be read', { error: error.message });
        }
        return [];
    }
    const pictures = await Promise.all(
        entries
            .filter(entry => entry.isFile() && isPictureName(entry.name))
            .map(async ({ name }) => {
                const stat = await fs.promises.stat(path.join(folder, name)).catch(() => null);
                // Empty while it is being uploaded
                if (!stat?.size) return null;
                return {
                    name,
                    title: path.parse(name).name,
                    // Another address after it is replaced, or screens keep showing the old one
                    url: `/own-posters/${encodeURIComponent(name)}?v=${Math.round(stat.mtimeMs)}`,
                    size: stat.size,
                };
            })
    );
    return pictures
        .filter(picture => picture !== null)
        .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
}

/**
 * What a screen needs to know
 * @param {any} config - The configuration of the server, for the folder
 * @param {any} settings - ownPosters, as it is for this screen
 */
async function ownPostersForScreen(config, settings) {
    const every = Math.round(Number(settings?.every)) || EVERY.usual;
    const answer = {
        enabled: settings?.enabled === true,
        every: Math.min(EVERY.max, Math.max(EVERY.min, every)),
        order: settings?.order === 'random' ? 'random' : 'in-turn',
        pictures: /** @type {Array<{title: string, url: string}>} */ ([]),
    };
    if (answer.enabled) {
        answer.pictures = (await listOwnPosters(config)).map(({ title, url }) => ({ title, url }));
    }
    return answer;
}

const KEY = 'own-poster:';

/**
 * One picture as a title that can hang on a screen, by its key: own-poster:name.jpg
 * @param {any} config
 * @param {string} key
 * @returns {Promise<{key: string, type: string, title: string, posterUrl: string} | null | undefined>}
 *   null when the picture is not there, undefined for the key of something else
 */
async function findOwnPoster(config, key) {
    if (!key.startsWith(KEY)) return undefined;
    const found = (await listOwnPosters(config)).find(({ name }) => name === key.slice(KEY.length));
    // The name of the file is no title for on a screen
    return found ? { key, type: 'poster', title: '', posterUrl: found.url } : null;
}

module.exports = {
    FOLDER,
    TYPES,
    findOwnPoster,
    folderOf,
    isPictureName,
    listOwnPosters,
    ownPostersForScreen,
    rootOf,
};
