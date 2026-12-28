/**
 * TMDB hands out two keys on the same page: a short "API Key", which goes into the address, and a
 * long "API Read Access Token", which only works in a header. People copy either one.
 */

const isReadToken = key => /^eyJ[\w-]*\.[\w-]+\.[\w-]+$/.test(key || '');

/**
 * Arguments for fetch(), for an address that has the key as api_key
 * @param {string} address
 * @param {RequestInit} [options]
 * @returns {[string, RequestInit?]}
 */
function tmdbRequest(address, options) {
    const url = new URL(address);
    const key = url.searchParams.get('api_key')?.trim();
    if (!isReadToken(key)) return options ? [address, options] : [address];
    url.searchParams.delete('api_key');
    return [
        url.href,
        { ...options, headers: { ...options?.headers, Authorization: `Bearer ${key}` } },
    ];
}

const KEY_REFUSED =
    'TMDB does not accept this key. Copy the API Key or the API Read Access Token from themoviedb.org, under Settings > API. A key of IMDb or OMDb does not work here.';

module.exports = { tmdbRequest, KEY_REFUSED };
