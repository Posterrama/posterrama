/**
 * Smaller copies of the pictures in the user's own folders and posterpacks. A poster there is often
 * several MB, and a TV that shows a wall of them would have to read hundreds of MB.
 *
 * The copies are kept with the pictures of the media servers in image_cache, which has its own limits.
 */

const crypto = require('crypto');
const fsp = require('fs').promises;
const path = require('path');
const { buffer } = require('stream/consumers');
const logger = require('../utils/logger');
const { createLimiter } = require('../utils/limiter');

const LONGEST = 4000;
const TYPES = { '.jpg': 'image/jpeg', '.png': 'image/png' };
// A few at a time: the server does more than this
const limit = createLimiter(3);
const underWay = new Map();

/** @type {typeof import('sharp').default | null | undefined} */
let sharp;
const loadSharp = () => {
    if (sharp === undefined)
        try {
            sharp = /** @type {any} */ (require('sharp'));
        } catch (error) {
            // Not on every computer. The pictures stay as large as they are.
            sharp = null;
            logger.warn('[Small Pictures] Cannot make pictures smaller', { error: error.message });
        }
    return sharp;
};

/**
 * The size that a page asks for (?width=360&height=540), or null for the picture as it is
 * @param {Record<string, any>} query
 */
function sizeOf(query) {
    const [width, height] = [query.width, query.height].map(value =>
        /^\d{1,4}$/.test(String(value ?? '')) ? Number(value) : 0
    );
    if (!width || width > LONGEST || height > LONGEST) return null;
    return { width, height };
}

async function make(original, { width, height }, folder, name) {
    if (!sharp) return null;
    const picture = sharp(original, { failOn: 'error' });
    const { hasAlpha, pages, width: wide = 0, height: high = 0 } = await picture.metadata();
    // Something that moves would stand still, and a picture that is small enough stays as it is
    if ((pages || 1) > 1 || (wide <= width && (!height || high <= height))) return null;
    // Large enough for the place where it hangs, whatever its shape is
    picture.rotate().resize({
        width,
        ...(height && { height, fit: 'outside' }),
        withoutEnlargement: true,
    });
    const isClear = hasAlpha && !(await picture.clone().stats()).isOpaque;
    const extension = isClear ? '.png' : '.jpg';
    const small = isClear
        ? await picture.png().toBuffer()
        : await picture.jpeg({ quality: 86, progressive: false }).toBuffer();
    const file = path.join(folder, `${name}${extension}`);
    const temporary = path.join(folder, `.${name}.${crypto.randomBytes(6).toString('hex')}.tmp`);
    try {
        await fsp.writeFile(temporary, small);
        await fsp.rename(temporary, file);
    } catch (error) {
        await fsp.unlink(temporary).catch(() => {});
        throw error;
    }
    return { file, type: TYPES[extension] };
}

/**
 * A copy of a picture that is just large enough, or null when the original has to do
 * @param {{key: string, size: {width: number, height: number},
 *   open: () => Promise<import('stream').Readable>, folder?: string}} wish - `key` says which
 *   picture it is, and changes when the file does
 * @returns {Promise<{file: string, type: string}|null>}
 */
async function smallPicture({ key, size, open, folder = path.join(process.cwd(), 'image_cache') }) {
    if (!loadSharp()) return null;
    const name = crypto
        .createHash('sha256')
        .update(`own|${key}|${size.width}|${size.height}`)
        .digest('hex');
    for (const [extension, type] of Object.entries(TYPES)) {
        const file = path.join(folder, `${name}${extension}`);
        if (await fsp.stat(file).catch(() => null)) return { file, type };
    }
    if (!underWay.has(name)) {
        const job = limit(async () => make(await buffer(await open()), size, folder, name))
            .catch(error => {
                logger.warn('[Small Pictures] Sending the original', { error: error.message });
                return null;
            })
            .finally(() => underWay.delete(name));
        underWay.set(name, job);
    }
    return underWay.get(name);
}

module.exports = { smallPicture, sizeOf };
