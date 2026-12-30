/**
 * Modern Plex client using @ctrl/plex
 * Replaces the deprecated plex-api package
 *
 * @ctrl/plex is based on python-plexapi and provides a more robust,
 * object-oriented interface to the Plex Media Server API.
 */
const logger = require('./logger');
const { qualityFromSize } = require('./video-quality');

// Cache for ESM import
let PlexServerClass = null;

/**
 * Lazy-load the ES module
 */
async function getPlexServer() {
    if (!PlexServerClass) {
        const plexModule = await import('@ctrl/plex');
        PlexServerClass = plexModule.PlexServer;
    }
    return PlexServerClass;
}

/**
 * Creates a modern Plex client using @ctrl/plex
 * @param {object} options - Connection options
 * @param {string} options.hostname - Plex server hostname or IP
 * @param {string|number} options.port - Plex server port
 * @param {string} options.token - Plex authentication token
 * @param {number} [options.timeout] - Request timeout in milliseconds
 * @returns {Promise<PlexServer>} Connected PlexServer instance
 * @throws {Error} If connection fails or parameters are invalid
 */
async function createModernPlexClient({ hostname, port, token, timeout }) {
    const PlexServer = await getPlexServer();
    if (!hostname || !port || !token) {
        throw new Error('Plex client creation failed: missing hostname, port, or token.');
    }

    // Sanitize hostname
    let sanitizedHostname = hostname.trim();
    try {
        const fullUrl = sanitizedHostname.includes('://')
            ? sanitizedHostname
            : `http://${sanitizedHostname}`;
        const url = new URL(fullUrl);
        sanitizedHostname = url.hostname;
    } catch (e) {
        sanitizedHostname = sanitizedHostname.replace(/^https?:\/\//, '');
    }

    // Construct base URL
    // Same rule as the image proxy (routes/helpers/image-origin.js)
    const secure =
        /^\s*https:\/\//i.test(hostname) ||
        String(port) === '443' ||
        process.env.PLEX_USE_HTTPS === 'true';
    const protocol = secure ? 'https' : 'http';
    const baseurl = `${protocol}://${sanitizedHostname}:${port}`;

    try {
        // Create and connect to server
        const plex = new PlexServer(baseurl, token, timeout || 30000);
        await plex.connect();

        // Only log connection in debug mode - getPlexClient() already logs once per session
        const isDebug = process.env.DEBUG === 'true';
        if (isDebug) {
            logger.debug(`Connected to Plex server: ${plex.friendlyName} (v${plex.version})`);
        }
        return plex;
    } catch (error) {
        logger.error(`Failed to connect to Plex server at ${baseurl}: ${error.message}`);
        // fetch hides the reason (ECONNREFUSED, ENOTFOUND, ...) in nested causes
        for (let cause = error; cause && !error.code; cause = cause.cause) {
            if (cause.code) error.code = cause.code;
        }
        throw error;
    }
}

/**
 * Plex reports timestamps in epoch seconds; @ctrl/plex turns them into Date objects.
 * @param {Date|number|string|undefined} value
 * @returns {number|undefined} Epoch seconds
 */
function toEpochSeconds(value) {
    const seconds = value instanceof Date ? Math.floor(value.getTime() / 1000) : Number(value);
    return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
}

/**
 * Convert a library item to the metadata format of the Plex API
 * @param {object} item - Item with the property names of @ctrl/plex
 * @returns {object} Legacy metadata object
 */
function toLegacyItem(item) {
    return {
        ratingKey: item.ratingKey,
        key: item.key,
        guid: item.guid,
        type: item.type,
        title: item.title,
        titleSort: item.titleSort,
        summary: item.summary,
        rating: item.rating,
        ratingImage: item.ratingImage,
        audienceRating: item.audienceRating,
        audienceRatingImage: item.audienceRatingImage,
        Rating: item.Rating,
        year: item.year,
        originallyAvailableAt: item.originallyAvailableAt,
        thumb: item.thumb,
        art: item.art,
        duration: item.duration,
        addedAt: toEpochSeconds(item.addedAt),
        updatedAt: toEpochSeconds(item.updatedAt),
        contentRating: item.contentRating,
        studio: item.studio,
        tagline: item.tagline,
        theme: item.theme,
        Image: item.Image,
        Guid: item.Guid,
        // Media array (needed for quality detection)
        Media:
            item.media?.map(m => {
                // @ctrl/plex leaves out Plex's own videoResolution
                const quality = qualityFromSize(m.width, m.height);
                const videoResolution = quality ? quality.toLowerCase().replace('p', '') : null;

                return {
                    videoResolution: videoResolution,
                    videoCodec: m.videoCodec,
                    audioCodec: m.audioCodec,
                    audioChannels: m.audioChannels,
                    width: m.width,
                    height: m.height,
                    bitrate: m.bitrate,
                    aspectRatio: m.aspectRatio,
                };
            }) || [],
        Genre: item.genres?.map(g => ({ tag: g.tag })) || [],
        Director: item.directors?.map(d => ({ tag: d.tag })) || [],
        Writer: item.writers?.map(w => ({ tag: w.tag })) || [],
        Role: item.roles?.map(r => ({ tag: r.tag })) || [],
        Country: item.countries?.map(c => ({ tag: c.tag })) || [],
    };
}

/**
 * Legacy compatibility adapter for plex-api interface
 * Wraps @ctrl/plex PlexServer to provide query() method
 */
class PlexClientAdapter {
    constructor(plexServer) {
        this.plex = plexServer;
        this.baseurl = plexServer.baseurl;
        this.token = plexServer.token;
    }

    /**
     * Legacy query interface for compatibility with plex-api
     * Maps old plex.query('/path') calls to new @ctrl/plex methods
     *
     * @param {string} path - API endpoint path
     * @returns {Promise<object>} Response data in legacy format
     */
    async query(path) {
        try {
            // Root query - get server info
            if (path === '/' || path === '') {
                // PlexServer is already loaded with server info
                return {
                    friendlyName: this.plex.friendlyName,
                    version: this.plex.version,
                    platform: this.plex.platform,
                    platformVersion: this.plex.platformVersion,
                    machineIdentifier: this.plex.machineIdentifier,
                    myPlex: this.plex.myPlex,
                    myPlexUsername: this.plex.myPlexUsername,
                    transcoderVideo: this.plex.transcoderVideo,
                    transcoderAudio: this.plex.transcoderAudio,
                };
            }

            // Library sections query
            if (path === '/library/sections' || path === '/library/sections/all') {
                const library = await this.plex.library();
                // Posterrama has no use for photo libraries
                const sections = (await library.sections()).filter(one => one.type !== 'photo');

                // Convert to legacy format with MediaContainer wrapper
                return {
                    MediaContainer: {
                        Directory: sections.map(section => ({
                            key: section.key,
                            title: section.title,
                            type: section.type,
                            agent: section.agent,
                            scanner: section.scanner,
                            language: section.language,
                            uuid: section.uuid,
                            updatedAt: section.updatedAt,
                            scannedAt: section.scannedAt,
                            // True while Plex scans the library
                            refreshing: section.refreshing === true,
                        })),
                    },
                };
            }

            // Section content query: /library/sections/{id}/all
            const sectionMatch = path.match(/^\/library\/sections\/(\d+)\/all(?:\?(.*))?$/);
            if (sectionMatch) {
                const [, sectionId, queryString] = sectionMatch;
                const params = new URLSearchParams(queryString || '');

                // Page of a section: let the server do the paging instead of loading everything
                if (params.has('X-Plex-Container-Start') || params.has('X-Plex-Container-Size')) {
                    if (!params.has('X-Plex-Container-Start')) {
                        params.set('X-Plex-Container-Start', '0');
                    }
                    const data = await this.plex.query({
                        path: `/library/sections/${sectionId}/all?${params}`,
                    });
                    const container = data?.MediaContainer || {};
                    const page = container.Metadata || [];
                    const start = Number(params.get('X-Plex-Container-Start')) || 0;

                    return {
                        MediaContainer: {
                            size: page.length,
                            totalSize: Number(container.totalSize ?? start + page.length),
                            Metadata: page.map(item =>
                                toLegacyItem({
                                    ...item,
                                    key: item.key?.replace('/children', ''),
                                    media: item.Media,
                                    genres: item.Genre,
                                    directors: item.Director,
                                    writers: item.Writer,
                                    roles: item.Role,
                                    countries: item.Country,
                                })
                            ),
                        },
                    };
                }

                const library = await this.plex.library();
                const section = await library.sectionByID(sectionId);
                const items = await section.all();

                // Convert to legacy format with MediaContainer wrapper
                return {
                    MediaContainer: {
                        size: items.length,
                        totalSize: items.length, // Important: needed for library counts in admin
                        Metadata: items.map(toLegacyItem),
                    },
                };
            }

            // Section details query: /library/sections/{id}
            const sectionDetailMatch = path.match(/^\/library\/sections\/(\d+)$/);
            if (sectionDetailMatch) {
                const sectionId = sectionDetailMatch[1];
                const library = await this.plex.library();
                const section = await library.sectionByID(sectionId);

                return {
                    key: section.key,
                    title: section.title,
                    type: section.type,
                    agent: section.agent,
                    scanner: section.scanner,
                    language: section.language,
                    uuid: section.uuid,
                    updatedAt: section.updatedAt,
                    scannedAt: section.scannedAt,
                };
            }

            // Now Playing sessions query: /status/sessions
            if (path === '/status/sessions' || path.startsWith('/status/sessions')) {
                const data = await this.plex.query({ path: '/status/sessions' });

                // data already contains MediaContainer from Plex API
                // Extract and normalize the sessions
                const sessions = data?.MediaContainer?.Metadata || [];

                return {
                    MediaContainer: {
                        size: sessions?.length || 0,
                        Metadata: sessions,
                    },
                };
            }

            // For unmapped paths, use debug level (these are common and non-critical)
            // Commented out to reduce log noise - unmapped paths use raw query fallback automatically
            // logger.debug(`Unmapped Plex query path: ${path}. Using raw query fallback.`);

            // Fallback: use raw query method if available
            if (typeof this.plex.query === 'function') {
                return await this.plex.query({ path });
            }

            throw new Error(
                `Legacy query path not yet mapped: ${path}. Please add explicit mapping.`
            );
        } catch (error) {
            logger.error(`Plex query failed for path ${path}: ${error.message}`);
            throw error;
        }
    }
}

/**
 * Creates a legacy-compatible Plex client
 * This wraps the modern @ctrl/plex PlexServer with a query() interface
 *
 * @param {object} options - Connection options (same as createModernPlexClient)
 * @returns {Promise<PlexClientAdapter>} Adapter with query() method
 */
async function createCompatiblePlexClient(options) {
    const plexServer = await createModernPlexClient(options);
    return new PlexClientAdapter(plexServer);
}

module.exports = {
    createModernPlexClient,
    createCompatiblePlexClient,
    PlexClientAdapter,
};
