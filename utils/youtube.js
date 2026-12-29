/**
 * The id of a video on YouTube, from the id itself or from the address of the video.
 * @param {any} value
 * @returns {string|undefined}
 */
function youtubeId(value) {
    const text = String(value || '').trim();
    if (/^[\w-]{11}$/.test(text)) return text;
    const [, id] =
        /^https?:\/\/(?:[\w-]+\.)?(?:youtube(?:-nocookie)?\.com\/(?:watch\?(?:.*&)?v=|embed\/|v\/|shorts\/)|youtu\.be\/)([\w-]{11})(?![\w-])/i.exec(
            text
        ) || [];
    return id;
}

module.exports = { youtubeId };
