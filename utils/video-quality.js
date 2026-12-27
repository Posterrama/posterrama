/**
 * Quality label for a video of the given size, or null when the size is unknown.
 * The width counts as much as the height: a widescreen film is often stored without its black
 * bars, so 1920x800 is 1080p and 3840x1600 is 4K.
 *
 * @param {number|string|null} [width]
 * @param {number|string|null} [height]
 * @returns {'SD'|'720p'|'1080p'|'4K'|null}
 */
function qualityFromSize(width, height) {
    const w = Number(width) || 0;
    const h = Number(height) || 0;
    if (!w && !h) return null;
    if (w <= 1024 && h <= 576) return 'SD';
    if (w <= 1280 && h <= 962) return '720p';
    if (w <= 2560 && h <= 1440) return '1080p';
    return '4K';
}

module.exports = { qualityFromSize };
