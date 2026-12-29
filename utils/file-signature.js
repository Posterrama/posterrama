/**
 * Recognises the media files Posterrama works with by their first bytes, so a file is judged by its
 * content and not by its name.
 *
 * @module utils/file-signature
 */

const at = (buffer, offset, text) =>
    buffer.toString('latin1', offset, offset + text.length) === text;

/**
 * @param {Buffer} buffer - Start of the file; 64 bytes is enough
 * @returns {string|null} Extension of the real type, 'other' for a known type that is not a media
 *   file, or null when the content says nothing
 */
function detectExtension(buffer) {
    if (at(buffer, 0, '\xff\xd8\xff')) return 'jpg';
    if (at(buffer, 0, '\x89PNG\r\n\x1a\n')) return 'png';
    if (at(buffer, 0, 'GIF8')) return 'gif';
    if (at(buffer, 0, 'RIFF') && at(buffer, 8, 'WEBP')) return 'webp';
    if (at(buffer, 0, 'RIFF') && at(buffer, 8, 'AVI ')) return 'avi';
    if (at(buffer, 4, 'ftyp')) {
        const brand = buffer.toString('latin1', 8, 12);
        if (brand === 'avif' || brand === 'avis') return 'avif';
        if (/^(hei|hev|mif1|msf1)/.test(brand)) return 'other';
        return brand === 'qt  ' ? 'mov' : 'mp4';
    }
    if (at(buffer, 0, '\x1a\x45\xdf\xa3')) {
        return buffer.toString('latin1', 0, 64).includes('webm') ? 'webm' : 'mkv';
    }
    if (at(buffer, 0, 'PK\x03\x04') || at(buffer, 0, 'PK\x05\x06')) return 'zip';
    // "BM", then the file size, then four reserved bytes that are zero
    if (at(buffer, 0, 'BM') && at(buffer, 6, '\0\0\0\0')) return 'bmp';

    const other = ['%PDF', 'MZ', '\x7fELF', '\xcf\xfa\xed\xfe', '\xca\xfe\xba\xbe', '#!'];
    const archives = ['\x1f\x8b', 'Rar!', '7z\xbc\xaf', 'BZh', '\xfd7zXZ'];
    const media = ['II*\0', 'MM\0*', 'ID3', 'OggS', 'fLaC', '\0\0\x01\0'];
    if ([...other, ...archives, ...media].some(text => at(buffer, 0, text))) return 'other';
    // HTML, SVG and other XML can hold scripts
    if (/^(\xef\xbb\xbf)?\s*</.test(buffer.toString('latin1', 0, 64))) return 'other';
    return null;
}

// The video files that a browser can play
const PLAYABLE_VIDEOS = ['mp4', 'webm', 'm4v', 'mov'];

module.exports = { detectExtension, PLAYABLE_VIDEOS };
