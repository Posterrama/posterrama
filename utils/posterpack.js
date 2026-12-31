/**
 * What is in a posterpack: which pictures, and its metadata.json. Only the list of files and that
 * one small file are read, once for every change of the pack: a pack can hold a film of hundreds of
 * MB, and a folder thousands of packs.
 */
const fs = require('fs');
const { LRUCache } = require('lru-cache');
const logger = require('./logger');
const { listZip, openZipEntry } = require('./zip-reader');

/** @typedef {{poster: boolean, background: boolean, thumbnail: boolean, clearlogo: boolean, trailer: boolean, theme: boolean, motion: boolean}} PackHas */
/** @typedef {{names: string[], has: PackHas, metadata: any, size: number, modified: Date}} Pack */

const MAX_METADATA_BYTES = 1024 * 1024;
const AT_ONCE = 8;

const IMAGE = 'jpg|jpeg|png|webp';
const VIDEO = 'mp4|mkv|avi|mov|webm|m4v';
const AUDIO = 'mp3|flac|wav|ogg|m4a|aac';
const file = (name, extensions) => new RegExp(`(^|/)${name}\\.(${extensions})$`, 'i');
const PARTS = {
    poster: file('poster', IMAGE),
    background: file('background', IMAGE),
    thumbnail: file('(thumb|thumbnail)', IMAGE),
    clearlogo: file('clearlogo', IMAGE),
    trailer: file('trailer', VIDEO),
    theme: file('theme', AUDIO),
    motion: file('motion', VIDEO),
};

/** Packs that were read, also the damaged ones, by path @type {LRUCache<string, any>} */
const known = new LRUCache({
    maxSize: 40 * 1024 * 1024,
    sizeCalculation: one => 500 + (one.weight || 0),
});

const plainObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const LISTS = [
    'genres',
    'genre',
    'cast',
    'directors',
    'writers',
    'producers',
    'directorsDetailed',
    'writersDetailed',
    'producersDetailed',
    'studios',
    'collections',
    'countries',
    'guids',
];
const TEXTS = [
    'title',
    'name',
    'originalTitle',
    'titleSort',
    'overview',
    'summary',
    'tagline',
    'contentRating',
    'platform',
    'itemType',
    'sourceId',
    'key',
];
const ADDRESSES = ['themeUrl', 'themeMusic', 'trailerUrl', 'bannerUrl', 'thumbUrl', 'discArtUrl'];

/**
 * A pack can come from anybody. What the screens count on has to be of the right kind, and an
 * address in it must not lead anywhere else.
 * @param {any} metadata - As read
 * @returns {any} null when it is none
 */
function cleanMetadata(metadata) {
    if (!plainObject(metadata)) return null;
    const result = { ...metadata };
    for (const key of TEXTS) {
        if (typeof result[key] === 'number') result[key] = String(result[key]);
        else if (typeof result[key] !== 'string') delete result[key];
    }
    for (const key of LISTS) {
        if (result[key] === undefined || result[key] === null) continue;
        const list = Array.isArray(result[key]) ? result[key] : [result[key]];
        result[key] = list.filter(
            one => (typeof one === 'string' && one.trim()) || plainObject(one)
        );
    }
    // A person without a name is nobody
    for (const key of ['cast', 'directorsDetailed', 'writersDetailed', 'producersDetailed'])
        if (result[key])
            result[key] = result[key].filter(
                one => typeof one === 'string' || typeof (one.name ?? one.tag) === 'string'
            );
    for (const key of ADDRESSES)
        if (result[key] && !/^\/[^/\\]/.test(String(result[key]))) result[key] = null;
    const imdb = /^https?:\/\/(?:www\.|m\.)?imdb\.com\/title\/(tt\d+)/i.exec(
        String(result.imdbUrl)
    );
    result.imdbUrl = imdb ? `https://www.imdb.com/title/${imdb[1]}` : null;
    return result;
}

/** @returns {Promise<string|null>} The text of metadata.json, at the top of the pack or in its folder */
async function readMetadataText(path, entries) {
    const isMetadata = entry => /(^|\/)metadata\.json$/i.test(entry.entryName);
    const all = entries.filter(isMetadata);
    const entry = all.find(one => !one.entryName.includes('/')) || all[0];
    if (!entry || !entry.size) return null;
    if (entry.size > MAX_METADATA_BYTES) {
        logger.warn('The metadata.json of a posterpack is too large to be real, left out', {
            path,
            bytes: entry.size,
        });
        return null;
    }
    const parts = [];
    for await (const part of await openZipEntry(path, entry)) parts.push(part);
    return Buffer.concat(parts).toString('utf8');
}

/**
 * @param {string} path
 * @returns {Promise<Pack>}
 * @throws When it is no zip file, or a damaged one
 */
async function readPack(path) {
    const { size, mtimeMs, mtime } = await fs.promises.stat(path);
    const before = known.get(path);
    if (before?.size === size && before.mtimeMs === mtimeMs) {
        if (before.error) throw before.error;
        return before.pack;
    }
    try {
        const entries = await listZip(path);
        let metadata = null;
        let text = null;
        try {
            text = await readMetadataText(path, entries);
            metadata = text && cleanMetadata(JSON.parse(text.replace(/^\uFEFF/, '')));
        } catch (error) {
            logger.debug(`Unreadable metadata.json in ${path}: ${error.message}`);
        }
        const names = entries.map(entry => entry.entryName).filter(name => !name.endsWith('/'));
        const has = /** @type {PackHas} */ (
            Object.fromEntries(
                Object.entries(PARTS).map(([part, is]) => [part, names.some(name => is.test(name))])
            )
        );
        const pack = { names, has, metadata, size, modified: mtime };
        const weight = 2 * (text?.length || 0) + names.reduce((sum, name) => sum + name.length, 0);
        known.set(path, { size, mtimeMs, pack, weight });
        return pack;
    } catch (error) {
        // Not again every time, until it is another file
        if (!error.code) known.set(path, { size, mtimeMs, error });
        throw error;
    }
}

/**
 * Several packs, a few at a time.
 * @param {string[]} paths
 * @returns {Promise<Array<Pack|null>>} In the same order; null for one that cannot be read
 */
async function readPacks(paths) {
    const packs = new Array(paths.length).fill(null);
    let next = 0;
    const work = async () => {
        while (next < paths.length) {
            const i = next++;
            packs[i] = await readPack(paths[i]).catch(error => {
                logger.debug(`Unreadable posterpack ${paths[i]}: ${error.message}`);
                return null;
            });
        }
    };
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, paths.length) }, work));
    return packs;
}

module.exports = { readPack, readPacks, cleanMetadata };
