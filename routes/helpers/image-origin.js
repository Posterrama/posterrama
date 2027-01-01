/**
 * Decides where the public /image proxy may fetch from, and fetches it.
 *
 * The proxy needs no login, so it must never reach anything else than the configured media
 * servers and the known artwork hosts, and must only ever return raster images.
 */

const https = require('https');
const nodeFetch = require('node-fetch');
const { comingSoonSources } = require('../../lib/coming-soon');
const {
    KODI,
    HOME_ASSISTANT,
    KALEIDESCAPE,
    ZIDOO,
    DUNE,
    DEVICE_TYPES,
    playerServers,
} = require('../../lib/players');
const { originalImage } = require('../../lib/playing-images');
const { coverAddress } = require('../../lib/player-covers');

const MAX_IMAGE_BYTES = 40 * 1024 * 1024;
const MAX_REDIRECTS = 3;

// Artwork hosts that end up in item data: the metadata providers that Plex, Jellyfin and RomM pass
// on as absolute URLs. A host also matches its subdomains.
const ARTWORK_HOSTS = [
    'thetvdb.com',
    'fanart.tv',
    'plex.tv',
    'media-amazon.com',
    'coverartarchive.org',
    'igdb.com',
    'steamgriddb.com',
    'mobygames.com',
    'screenscraper.fr',
    'retroachievements.org',
    'launchbox-app.com',
];

const HTTPS_PORTS = {
    plex: ['443'],
    jellyfin: ['443', '8920'],
    romm: ['443', '8443'],
};

// Radarr, Sonarr and Lidarr: covers of a title, nothing else
const ARR_COVERS = /^\/api\/v3\/mediacover\/\d+\/[\w-]+\.(jpg|png|gif)$/i;
const LIDARR_COVERS = /^\/api\/v1\/mediacover\/(album|artist)\/\d+\/[\w-]+\.(jpg|png|gif)$/i;
// These have one address, such as http://192.168.1.10:7878; the others a hostname and a port
const HAS_URL = ['romm', 'radarr', 'sonarr', 'lidarr', HOME_ASSISTANT];

// Only image endpoints: the request carries the server's token, and media servers also act on
// plain GET requests (library scans, watched state, ...).
const IMAGE_PATHS = {
    plex: /^\/(library\/(metadata|collections|parts|media|people)\/|library\/sections\/[^/]+\/(composite|thumb|art)\b|playlists\/[^/]+\/composite\b|composite\/|photo\/|:\/resources\/)/i,
    jellyfin: /\/(Images|UserImage)(\/|$)/i,
    romm: /^\/(assets|api\/raw\/assets)\//i,
    radarr: ARR_COVERS,
    sonarr: ARR_COVERS,
    lidarr: LIDARR_COVERS,
    [KODI]: /^\/image\/image%3A%2F%2F/i,
    [HOME_ASSISTANT]: /^\/api\/media_player_proxy\/media_player\.[a-z0-9_]+$/,
    [ZIDOO]: /^\/ZidooPoster\/v2\/get(Poster|Backdrop)$/,
    [DUNE]: /^\/cgi-bin\/do$/,
};
// Players that are operated in the same way as a picture is asked for: exactly these parameters
const DUNE_PICTURE = {
    cmd: /^get_file$/,
    path: /^(?!.*(\/|^)\.\.(\/|$)).+\.(jpe?g|png|gif|bmp)$/i,
};
const IMAGE_PARAMS = {
    [ZIDOO]: { id: /^\d{1,12}$/ },
    [DUNE]: DUNE_PICTURE,
};
// The players of a home cinema have no login
const NO_LOGIN = Object.keys(DEVICE_TYPES);
// Only pictures of what is playing, by the number they were given
const ONLY_PLAYING = [KODI, HOME_ASSISTANT, ...NO_LOGIN];
const PLEX_ACTIONS =
    /\/(refresh|analyze|match|unmatch|merge|split|rate|scrobble|unscrobble|progress|timeline)(\/|$)/i;

// Pictures that Plex keeps itself, such as /library/metadata/1/file?url=upload://posters/...
const PLEX_OWN = /^(upload|metadata|media):\/\//i;

/**
 * Whether an address on a media server is a picture and nothing else. Plex also fetches what the
 * parameter "url" says, with its own rights: that has to be a picture as well.
 * @param {string} type - Type of the server
 * @param {string} serverPath - Path on the server, without its base path
 * @param {URLSearchParams} params
 */
function isImageAddress(type, serverPath, params) {
    if (!IMAGE_PATHS[type]?.test(serverPath)) return false;
    const exactly = IMAGE_PARAMS[type];
    if (exactly)
        return (
            [...params].length === Object.keys(exactly).length &&
            Object.entries(exactly).every(([name, right]) => right.test(params.get(name) ?? ''))
        );
    if (type !== 'plex') return true;
    // An encoded slash hides the rest of a path from these checks, not from the server
    if (PLEX_ACTIONS.test(serverPath) || /%(2f|5c|25)/i.test(serverPath)) return false;
    const inner = [...params].filter(([key]) => key.toLowerCase() === 'url');
    if (inner.length > 1) return false;
    return inner.every(([, value]) => {
        if (PLEX_OWN.test(value)) return true;
        if (/^https?:\/\//i.test(value)) {
            return URL.canParse(value) && isArtworkHost(new URL(value));
        }
        if (!/^\/[^/\\]/.test(value) || value.includes('\\')) return false;
        const url = new URL(value, 'http://plex');
        // One picture inside another is enough
        return (
            !/^\/photo\//i.test(url.pathname) &&
            isImageAddress(type, url.pathname, url.searchParams)
        );
    });
}

class ImageProxyError extends Error {
    constructor(reason, message, details = {}) {
        super(message);
        this.name = 'ImageProxyError';
        this.reason = reason;
        this.details = details;
    }
}

function normalizeBasePath(pathname) {
    const trimmed = (pathname || '').replace(/\/+$/, '');
    return trimmed && !trimmed.startsWith('/') ? `/${trimmed}` : trimmed;
}

/**
 * Work out the base URL of a media server, the same way the API clients do: https on the
 * server's usual TLS ports, otherwise the protocol written in the hostname, otherwise http.
 *
 * @param {object} server - Entry from config.mediaServers
 * @returns {{origin: string, hostname: string, port: string, basePath: string, insecure: boolean}|null}
 */
function resolveServerBase(server) {
    if (!server) return null;
    const hasUrl = HAS_URL.includes(server.type);
    let raw = String((hasUrl ? server.url : server.hostname) || '').trim();
    if (!raw) return null;

    const hasProtocol = /^https?:\/\//i.test(raw);
    let port = server.port ? String(server.port) : '';
    if (!hasProtocol) {
        const secure =
            server.protocol === 'https' ||
            (HTTPS_PORTS[server.type] || []).includes(port) ||
            (server.type === 'plex' && process.env.PLEX_USE_HTTPS === 'true');
        raw = `${secure ? 'https' : 'http'}://${raw}`;
    }

    let url;
    try {
        url = new URL(raw);
    } catch (_) {
        return null;
    }
    if (hasUrl) {
        port = url.port;
        if (port && HTTPS_PORTS[server.type]?.includes(port)) url.protocol = 'https:';
    } else {
        if (port) url.port = port;
        // The API clients talk https on these ports, whatever the hostname says
        if ((HTTPS_PORTS[server.type] || []).includes(port) && url.protocol === 'http:') {
            url.protocol = 'https:';
            url.port = port;
        }
    }

    const insecureEnv = { jellyfin: 'JELLYFIN_INSECURE_HTTPS', romm: 'ROMM_INSECURE_HTTPS' };
    return {
        origin: url.origin,
        hostname: url.hostname.toLowerCase(),
        port: url.port || (url.protocol === 'https:' ? '443' : '80'),
        basePath: normalizeBasePath(server.basePath || url.pathname),
        insecure: server.insecureHttps === true || process.env[insecureEnv[server.type]] === 'true',
    };
}

function secretFor(server) {
    if (server.type === 'romm') {
        return server.passwordEnvVar && process.env[server.passwordEnvVar]
            ? process.env[server.passwordEnvVar]
            : server.password;
    }
    if (server.type === KODI) return server.password;
    if (server.type === HOME_ASSISTANT) return server.token;
    if (HAS_URL.includes(server.type)) return server.apiKey;
    return server.token || process.env[server.tokenEnvVar];
}

function authHeaders(server) {
    if (NO_LOGIN.includes(server.type)) return {};
    const secret = secretFor(server);
    if (server.type === 'plex') return { 'X-Plex-Token': secret };
    if (server.type === 'jellyfin') {
        // Jellyfin 12 only accepts the first, Emby only the second
        return { Authorization: `MediaBrowser Token="${secret}"`, 'X-Emby-Token': secret };
    }
    if (server.type === HOME_ASSISTANT) return { Authorization: `Bearer ${secret}` };
    // Kodi can be used without a password
    if (server.type === KODI && !server.username && !secret) return {};
    if (!['romm', KODI].includes(server.type)) return { 'X-Api-Key': secret };
    const basic = Buffer.from(`${server.username}:${secret}`).toString('base64');
    return { Authorization: `Basic ${basic}` };
}

/**
 * Build the request for an image path on a configured media server.
 *
 * @param {object} server - Entry from config.mediaServers
 * @param {string} imagePath - Path (and query) as stored in the item
 * @param {{quality?: number, width?: number, height?: number}} size - Requested size; default is
 *   full quality. The image covers this size; without a height it is taken for a 2:3 poster.
 * @returns {{url: string, headers: object, insecure: boolean, stays?: boolean}} With `stays` the
 *   answer has to come from that address itself
 */
function buildServerImageRequest(server, imagePath, { quality = 100, width = 0, height = 0 } = {}) {
    const incomplete = { plex: 'plexIncomplete', jellyfin: 'jellyfinIncomplete' };
    if (server.type === KALEIDESCAPE) {
        // It names whole addresses. Checked again here: this is what is fetched.
        const url = coverAddress(server, originalImage(server.name, imagePath));
        if (!url) throw new ImageProxyError('blocked', 'This is not playing');
        return { url, headers: {}, insecure: false, stays: true };
    }
    if (!IMAGE_PATHS[server.type]) {
        throw new ImageProxyError('unsupportedServer', 'Unsupported server type', {
            serverType: server.type,
        });
    }
    const base = resolveServerBase(server);
    const portKnown = HAS_URL.includes(server.type) || server.port;
    if (!base || !portKnown || (![KODI, ...NO_LOGIN].includes(server.type) && !secretFor(server))) {
        throw new ImageProxyError(
            incomplete[server.type] || 'unsupportedServer',
            'Connection details incomplete'
        );
    }

    if (ONLY_PLAYING.includes(server.type)) {
        const original = originalImage(server.name, imagePath);
        if (!original) throw new ImageProxyError('blocked', 'This is not playing');
        imagePath = original;
    }
    if (!imagePath.startsWith('/') || /^\/[/\\]/.test(imagePath) || imagePath.includes('\\')) {
        throw new ImageProxyError('blocked', 'Image path must be an absolute path');
    }
    const withBase =
        base.basePath && imagePath !== base.basePath && !imagePath.startsWith(`${base.basePath}/`)
            ? base.basePath + imagePath
            : imagePath;
    const url = new URL(withBase, base.origin);
    if (url.origin !== base.origin || !url.pathname.startsWith(base.basePath)) {
        throw new ImageProxyError('blocked', 'Image path leaves the media server');
    }
    const serverPath = url.pathname.slice(base.basePath.length);
    if (!isImageAddress(server.type, serverPath, url.searchParams)) {
        throw new ImageProxyError('blocked', 'Not an image path');
    }

    // The credential travels in a header only
    for (const key of ['api_key', 'ApiKey', 'apikey', 'X-Plex-Token', 'X-Emby-Token']) {
        url.searchParams.delete(key);
    }

    const fullQuality = quality >= 50 && width === 0;
    let target = url;
    if (server.type === 'plex' && !fullQuality) {
        const thumbWidth = width || 400;
        target = new URL(`${base.basePath}/photo/:/transcode`, base.origin);
        target.search = new URLSearchParams({
            width: String(thumbWidth),
            height: String(height || Math.round(thumbWidth * 1.5)), // Poster aspect ratio
            minSize: '1',
            upscale: '0',
            url: serverPath + url.search,
        }).toString();
    } else if (server.type === 'jellyfin') {
        // Jellyfin has no "cover": on a high screen a 16:9 background has to be wider than the screen
        const coverWidth = Math.max(
            width || 400,
            height === width ? 0 : Math.min(4000, Math.round((height * 16) / 9))
        );
        const defaults = fullQuality
            ? { maxWidth: 1000, maxHeight: 1500, quality: 100 }
            : { maxWidth: coverWidth, quality: Math.max(quality, 50) };
        const present = new Set([...url.searchParams.keys()].map(k => k.toLowerCase()));
        for (const [key, value] of Object.entries(defaults)) {
            if (!present.has(key.toLowerCase())) url.searchParams.set(key, String(value));
        }
    }
    if (server.type === ZIDOO) {
        // It makes the picture as large as it is asked for
        const isWide = serverPath.endsWith('Backdrop');
        const across = Math.min(fullQuality ? (isWide ? 1920 : 1000) : width || 400, 2000);
        url.searchParams.set('w', String(across));
        url.searchParams.set('h', String(Math.round(across * (isWide ? 9 / 16 : 1.5))));
    }
    return {
        url: target.href,
        headers: authHeaders(server),
        insecure: base.insecure,
        ...(NO_LOGIN.includes(server.type) && { stays: true }),
    };
}

function effectivePort(url) {
    return url.port || (url.protocol === 'https:' ? '443' : '80');
}

/** The configured server a URL points at (same host and port), if any. */
function findServerForUrl(url, servers) {
    const hostname = url.hostname.toLowerCase();
    const port = effectivePort(url);
    for (const server of servers || []) {
        const base = resolveServerBase(server);
        if (base && base.hostname === hostname && base.port === port) return { server, base };
    }
    return null;
}

function isArtworkHost(url) {
    if (!['80', '443'].includes(effectivePort(url))) return false;
    const hostname = url.hostname.toLowerCase();
    const extra = String(process.env.IMAGE_PROXY_ALLOWED_HOSTS || '')
        .split(',')
        .map(h => h.trim().toLowerCase())
        .filter(Boolean);
    return [...ARTWORK_HOSTS, ...extra].some(h => hostname === h || hostname.endsWith(`.${h}`));
}

/** Whether the proxy fetches this address, from an artwork host or one of these servers */
function isArtworkUrl(rawUrl, servers = []) {
    try {
        return Boolean(buildDirectImageRequest(rawUrl, servers));
    } catch (_) {
        return false;
    }
}

/**
 * Every server that images may come from: the media servers, Radarr, Sonarr and Lidarr, and the players.
 * @param {any} config
 * @returns {Array<any>}
 */
function imageServers(config) {
    const servers = Array.isArray(config?.mediaServers) ? config.mediaServers : [];
    return [...servers, ...comingSoonSources(config), ...playerServers(config)];
}

/**
 * Check a direct image URL against the allow-list.
 *
 * @param {string} rawUrl
 * @param {Array<object>} servers - config.mediaServers
 * @returns {{url: string, headers: object, insecure: boolean}}
 */
function buildDirectImageRequest(rawUrl, servers) {
    const url = new URL(rawUrl);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) {
        throw new ImageProxyError('blocked', 'URL not allowed', { host: url.hostname });
    }
    const match = findServerForUrl(url, servers);
    if (match) {
        const serverPath = url.pathname.startsWith(match.base.basePath)
            ? url.pathname.slice(match.base.basePath.length)
            : url.pathname;
        if (
            ONLY_PLAYING.includes(match.server.type) ||
            !isImageAddress(match.server.type, serverPath, url.searchParams)
        ) {
            throw new ImageProxyError('blocked', 'Not an image path', { host: url.hostname });
        }
        return { url: url.href, headers: {}, insecure: match.base.insecure };
    }
    if (isArtworkHost(url)) return { url: url.href, headers: {}, insecure: false };
    throw new ImageProxyError('blocked', 'Host is not a configured media server or artwork host', {
        host: url.hostname,
    });
}

const EXTENSION_BY_TYPE = {
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/pjpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/gif': '.gif',
    'image/avif': '.avif',
    'image/bmp': '.bmp',
    'image/x-icon': '.ico',
    'image/vnd.microsoft.icon': '.ico',
};
const TYPE_BY_EXTENSION = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.avif': 'image/avif',
    '.bmp': 'image/bmp',
    '.ico': 'image/x-icon',
};

function sniffExtension(buffer) {
    if (buffer.length < 12) return null;
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return '.jpg';
    if (buffer.readUInt32BE(0) === 0x89504e47) return '.png';
    const ascii = buffer.toString('latin1', 0, 12);
    if (ascii.startsWith('GIF8')) return '.gif';
    if (ascii.startsWith('RIFF') && ascii.endsWith('WEBP')) return '.webp';
    if (ascii.slice(4) === 'ftypavif' || ascii.slice(4) === 'ftypavis') return '.avif';
    return null;
}

/** File extension for a raster image response, or null when it is anything else. */
function imageExtension(contentType, buffer) {
    const declared = String(contentType || '')
        .split(';')[0]
        .trim()
        .toLowerCase();
    return sniffExtension(buffer) || EXTENSION_BY_TYPE[declared] || null;
}

// Only for a server on which the admin allowed a certificate of its own making
const insecureAgent = new https.Agent({ keepAlive: true, rejectUnauthorized: false });

async function readBody(body, expectedLength) {
    const chunks = [];
    let size = 0;
    for await (const chunk of body) {
        size += chunk.length;
        if (size > MAX_IMAGE_BYTES) {
            body.destroy?.();
            throw new ImageProxyError('invalidContent', 'Image is too large');
        }
        chunks.push(chunk);
    }
    if (expectedLength && size < expectedLength) {
        throw new Error(`Incomplete image: ${size} of ${expectedLength} bytes`);
    }
    return Buffer.concat(chunks);
}

/**
 * Fetch an image completely, following redirects only to places the proxy may reach itself.
 *
 * @param {{url: string, headers: object, insecure: boolean, stays?: boolean}} request
 * @param {{servers: Array<object>, timeoutMs: number, fetch?: Function}} options
 * @returns {Promise<{buffer: Buffer, extension: string, contentType: string}>}
 */
async function fetchImage(request, { servers, timeoutMs, fetch = nodeFetch }) {
    const signal = AbortSignal.timeout(timeoutMs);
    let current = request;

    for (let hop = 0; ; hop++) {
        const isHttps = current.url.startsWith('https:');
        const response = await fetch(current.url, {
            method: 'GET',
            headers: current.headers,
            redirect: 'manual',
            signal,
            ...(isHttps && current.insecure ? { agent: insecureAgent } : {}),
        });

        if ([301, 302, 303, 307, 308].includes(response.status)) {
            response.body?.destroy?.();
            const location = response.headers.get('location');
            if (!location || current.stays || hop >= MAX_REDIRECTS) {
                throw new ImageProxyError('httpError', 'Too many or invalid redirects', {
                    status: response.status,
                });
            }
            const from = new URL(current.url);
            const next = new URL(location, from);
            if (next.origin === from.origin) {
                current = { ...current, url: next.href };
            } else if (
                next.hostname === from.hostname &&
                next.protocol === 'https:' &&
                !next.username
            ) {
                // http to https on the same host: the credential stays with the server
                current = { ...current, url: next.href };
            } else {
                current = buildDirectImageRequest(next.href, servers);
            }
            continue;
        }

        if (!response.ok) {
            response.body?.destroy?.();
            throw new ImageProxyError('httpError', 'Image request failed', {
                status: response.status,
            });
        }

        const encoded = response.headers.get('content-encoding');
        const length = encoded ? 0 : Number(response.headers.get('content-length')) || 0;
        const buffer = await readBody(response.body, length);
        const extension = imageExtension(response.headers.get('content-type'), buffer);
        if (!extension) {
            throw new ImageProxyError('invalidContent', 'Response is not a supported image', {
                contentType: response.headers.get('content-type'),
            });
        }
        return { buffer, extension, contentType: TYPE_BY_EXTENSION[extension] };
    }
}

module.exports = {
    ImageProxyError,
    insecureAgent,
    MAX_REDIRECTS,
    authHeaders,
    TYPE_BY_EXTENSION,
    resolveServerBase,
    buildServerImageRequest,
    buildDirectImageRequest,
    imageServers,
    isArtworkUrl,
    fetchImage,
};
