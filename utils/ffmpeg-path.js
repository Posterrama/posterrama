/**
 * Which ffmpeg makes the moving posters: the one that came with the packages, or else the one of the
 * machine. The package is optional: it downloads ffmpeg itself, and an installation goes on when
 * that fails. Then the package can be there without the program.
 */
const fs = require('fs');

function ffmpegPath() {
    try {
        const own = /** @type {any} */ (require('ffmpeg-static'));
        if (typeof own === 'string' && fs.existsSync(own)) return own;
    } catch (_) {
        // The package is not there
    }
    return 'ffmpeg';
}

module.exports = { ffmpegPath };
