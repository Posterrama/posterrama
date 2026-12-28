/**
 * The public site passes a few addresses on to the main app. Such an address may not lead anywhere
 * else: "/local-media/../admin/login" would be the login page of the admin once it is resolved.
 */

const MAX_ENCODED_TIMES = 5;

/**
 * @param {string} originalUrl - Path and query as requested
 * @param {string} baseUrl - Address of the main app
 * @returns {string|null} Address to fetch, or null when the path is not to be trusted
 */
function mainAppAddress(originalUrl, baseUrl) {
    if (!originalUrl.startsWith('/')) return null;
    const [path] = originalUrl.split(/[?#]/, 1);

    // Encoded, and encoded again, it is still the same path for whoever decodes it
    let text = path;
    for (let times = 0; ; times++) {
        if (text.split(/[/\\]/).some(part => part === '.' || part === '..')) return null;
        let decoded;
        try {
            decoded = decodeURIComponent(text);
        } catch (_) {
            // Not encoded any more, like the name "100%". As requested it has to be right.
            if (times === 0) return null;
            break;
        }
        if (decoded === text) break;
        if (times === MAX_ENCODED_TIMES) return null;
        text = decoded;
    }

    const target = new URL(baseUrl);
    target.pathname = path;
    target.search = /\?[^#]*/.exec(originalUrl)?.[0] || '';
    return target.href;
}

module.exports = { mainAppAddress };
