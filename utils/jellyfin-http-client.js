/**
 * Jellyfin HTTP Client
 * A lightweight alternative to the official Jellyfin SDK using direct HTTP calls
 */

const os = require('os');
const crypto = require('crypto');
const logger = require('./logger');
const { qualityFromSize } = require('./video-quality');
const config = require('../config/');
const BaseHttpClient = require('../lib/http-client-base');

let pkgVersion = '1.0.0';
try {
    // Resolve version for authorization metadata (Emby auth header)
    // Falls back silently if package.json cannot be loaded
    pkgVersion = require('../package.json').version || pkgVersion;
} catch (_) {
    // package.json not available; keep default version
}

class JellyfinHttpClient extends BaseHttpClient {
    constructor({
        hostname,
        port,
        apiKey,
        timeout = config.getTimeout('externalApiJellyfin'),
        basePath = '',
        protocol = undefined,
        insecure = false,
        insecureHttps = false,
        retryMaxRetries = config.getTimeout('externalApiMaxRetries'),
        retryBaseDelay = config.getTimeout('externalApiRetryDelay'),
    }) {
        // Call base constructor with Jellyfin-specific configuration
        super({
            hostname,
            port,
            timeout,
            basePath,
            protocol,
            insecure: insecure || insecureHttps || process.env.JELLYFIN_INSECURE_HTTPS === 'true',
            retryMaxRetries,
            retryBaseDelay,
            httpsPorts: new Set([443, '443', 8920, '8920']), // Jellyfin defaults: 8096 http, 8920 https
            debugEnvVar: 'JELLYFIN_HTTP_DEBUG',
            clientName: 'JellyfinHttpClient',
        });

        this.apiKey = apiKey;
        /** Base path found by trying, when the configuration has none */
        this.detectedBasePath = '';

        // Cached user id (best-effort) for endpoints that require /Users/{userId}/...
        this._cachedUserId = null;

        // Helper: Detect Cloudflare errors
        this._isCloudflareError = error => {
            const status = error.response?.status;
            const data = error.response?.data;

            // Cloudflare error pages often return plain text "error code: XXX"
            if (typeof data === 'string' && /^error code: \d+/i.test(data.trim())) {
                return { isCloudflare: true, message: data.trim() };
            }

            // Cloudflare-specific status codes
            if ([520, 521, 522, 523, 524, 525, 526, 527, 530].includes(status)) {
                return {
                    isCloudflare: true,
                    message: `Cloudflare error ${status}: ${this._cloudflareErrorName(status)}`,
                };
            }

            // Check for Cloudflare headers
            const cfRay = error.response?.headers?.['cf-ray'];
            if (cfRay) {
                return {
                    isCloudflare: true,
                    message: `Cloudflare error (CF-Ray: ${cfRay})`,
                    cfRay,
                };
            }

            return { isCloudflare: false };
        };

        this._cloudflareErrorName = code => {
            const names = {
                520: 'Web Server Returned an Unknown Error',
                521: 'Web Server Is Down',
                522: 'Connection Timed Out',
                523: 'Origin Is Unreachable',
                524: 'A Timeout Occurred',
                525: 'SSL Handshake Failed',
                526: 'Invalid SSL Certificate',
                527: 'Railgun Error',
                530: 'Origin DNS Error',
            };
            return names[code] || 'Unknown Error';
        };

        // Legacy compatibility: expose __jfDebug for existing code
        this.__jfDebug = this.__debug;

        // Compose Jellyfin/Emby authorization metadata header
        const deviceName = process.env.POSTERRAMA_DEVICE_NAME || os.hostname() || 'Posterrama';
        const deviceId =
            process.env.POSTERRAMA_DEVICE_ID ||
            `posterrama-${crypto.createHash('md5').update(deviceName).digest('hex').slice(0, 12)}`;
        const embyAuthHeader = `MediaBrowser Client="Posterrama", Device="${deviceName}", DeviceId="${deviceId}", Version="${pkgVersion}", Token="${this.apiKey}"`;

        // Create axios instance with Jellyfin-specific headers (base class handles agents)
        const UserAgentBuilder = require('./userAgent');
        this.http = this.createAxiosInstance({
            headers: {
                // Jellyfin 12 only accepts this header; the others are for older servers
                Authorization: embyAuthHeader,
                'X-Emby-Token': this.apiKey,
                'X-MediaBrowser-Token': this.apiKey,
                'X-Emby-Authorization': embyAuthHeader,
                Accept: 'application/json',
                'Content-Type': 'application/json',
                'User-Agent': UserAgentBuilder.forJellyfin(),
            },
        });

        // Append api_key to all requests as a reverse-proxy friendly fallback if headers are stripped
        this.http.interceptors.request.use(config => {
            if (this.__jfDebug) {
                const masked = val =>
                    typeof val === 'string' && val.length > 6
                        ? `${val.slice(0, 3)}…${val.slice(-2)}`
                        : '[redacted]';
                const hdrKeys = Object.keys(config.headers || {});
                logger.debug(
                    `[JellyfinHttpClient] Request: ${String(config.method || 'GET').toUpperCase()} ${config.url}`
                );
                logger.debug('[JellyfinHttpClient] Header keys:', hdrKeys);
                if (
                    config.headers &&
                    (config.headers['X-Emby-Token'] || config.headers['X-MediaBrowser-Token'])
                ) {
                    logger.debug(
                        '[JellyfinHttpClient] Token (masked):',
                        masked(
                            config.headers['X-Emby-Token'] || config.headers['X-MediaBrowser-Token']
                        )
                    );
                }
            }
            // `api_key` is the name older servers know, Jellyfin 12 only accepts `ApiKey`
            config.params = { ...config.params };
            for (const name of ['api_key', 'ApiKey']) {
                if (!(name in config.params)) config.params[name] = this.apiKey;
            }
            if (this.__jfDebug) {
                const paramsSafe = { ...(config.params || {}) };
                paramsSafe.api_key = paramsSafe.ApiKey = '[redacted]';
                logger.debug('[JellyfinHttpClient] Params:', paramsSafe);
            }
            return config;
        });
    }

    /**
     * Best-effort resolve a user id for the current token.
     * Some Jellyfin/Emby deployments require user-scoped endpoints like /Users/{userId}/Items.
     *
     * @returns {Promise<string|null>}
     */
    async getCurrentUserId() {
        if (this._cachedUserId) return this._cachedUserId;

        // 1) Try /Users/Me when supported
        try {
            const me = await this.retryRequest(async () => {
                const resp = await this.http.get('/Users/Me');
                return resp.data;
            });
            const id = me?.Id ? String(me.Id).trim() : '';
            if (id) {
                this._cachedUserId = id;
                return id;
            }
        } catch (_) {
            // ignore; fall back to /Users
        }

        // 2) Fall back to /Users and pick the first enabled user
        try {
            const users = await this.retryRequest(async () => {
                const resp = await this.http.get('/Users');
                return resp.data;
            });
            const arr = Array.isArray(users) ? users : [];

            // Prefer first non-disabled user when possible
            const firstEnabled =
                arr.find(u => u && u.Policy && u.Policy.IsDisabled === false) ||
                arr.find(u => u && u.Policy == null) ||
                arr[0] ||
                null;

            const id = firstEnabled?.Id ? String(firstEnabled.Id).trim() : '';
            if (id) {
                this._cachedUserId = id;
                return id;
            }
        } catch (_) {
            // ignore
        }

        return null;
    }

    /**
     * Helper method to retry requests with exponential backoff
     */
    async retryRequest(
        requestFn,
        maxRetries = this.retryMaxRetries,
        baseDelay = this.retryBaseDelay
    ) {
        let lastError;

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            try {
                return await requestFn();
            } catch (error) {
                lastError = error;

                // Don't retry on authentication errors or client errors (4xx)
                if (error.response && error.response.status >= 400 && error.response.status < 500) {
                    throw error;
                }

                if (attempt === maxRetries) {
                    break;
                }

                // Exponential backoff: wait longer between retries
                const delay = baseDelay * Math.pow(2, attempt);
                if (this.__jfDebug && this.__retryLogEnabled) {
                    console.warn(
                        `[JellyfinClient] Request failed (attempt ${attempt + 1}/${maxRetries + 1}), retrying in ${delay}ms:`,
                        error.message
                    );
                }
                await new Promise(resolve => setTimeout(resolve, delay));
            }
        }

        throw lastError;
    }

    /**
     * Test the connection to the Jellyfin server
     */
    async testConnection() {
        logger.debug('[JellyfinHttpClient] Testing connection...', {
            baseUrl: this.baseUrl,
            insecure: this.insecure,
            hasApiKey: !!this.apiKey,
        });

        return this.retryRequest(async () => {
            // 1) Try public system info first (works even if auth is required elsewhere)
            let serverInfo;
            try {
                logger.debug('[JellyfinHttpClient] Attempting /System/Info/Public');
                const respPublic = await this.http.get('/System/Info/Public');
                serverInfo = respPublic.data;
                logger.debug('[JellyfinHttpClient] Public system info retrieved successfully', {
                    serverName: serverInfo.ServerName,
                    version: serverInfo.Version,
                });
            } catch (e) {
                logger.warn(
                    '[JellyfinHttpClient] /System/Info/Public failed, trying /System/Info',
                    {
                        error: e.message,
                        status: e.response?.status,
                    }
                );
                // Fallback to /System/Info for older servers or when public endpoint is restricted
                try {
                    const resp = await this.http.get('/System/Info');
                    serverInfo = resp.data;
                    logger.info('[JellyfinHttpClient] System info retrieved successfully', {
                        serverName: serverInfo.ServerName,
                        version: serverInfo.Version,
                    });
                } catch (e2) {
                    const cfCheck = this._isCloudflareError(e2);
                    if (cfCheck.isCloudflare) {
                        logger.error('[JellyfinHttpClient] ⚠️ CLOUDFLARE ERROR DETECTED', {
                            message: cfCheck.message,
                            cfRay: cfCheck.cfRay,
                            status: e2.response?.status,
                            originalError: e2.message,
                        });
                        const cfError = /** @type {any} */ (
                            new Error(`Cloudflare Proxy Error: ${cfCheck.message}`)
                        );
                        cfError.isCloudflare = true;
                        cfError.originalError = e2;
                        throw cfError;
                    }

                    logger.error('[JellyfinHttpClient] Both system info endpoints failed', {
                        error: e2.message,
                        status: e2.response?.status,
                        code: e2.code,
                    });
                    throw e2;
                }
            }

            // 2) Validate token by calling an authenticated endpoint accessible to normal users
            //    Use /Users which requires a valid token and lists users the token can access
            try {
                logger.debug('[JellyfinHttpClient] Testing authentication with /Users endpoint');
                if (this.__jfDebug) {
                    logger.debug(
                        `[JellyfinHttpClient] Testing auth with /Users, apiKey ${this.apiKey ? 'configured' : 'missing'}`
                    );
                }
                await this.http.get('/Users');
                logger.debug('[JellyfinHttpClient] Authentication successful');
            } catch (e) {
                logger.error('[JellyfinHttpClient] Authentication failed', {
                    status: e.response?.status,
                    statusText: e.response?.statusText,
                    error: e.message,
                    code: e.code,
                });
                if (this.__jfDebug) {
                    logger.debug(
                        `[JellyfinHttpClient] /Users failed:`,
                        e.response?.status,
                        e.message
                    );
                }
                if (e.response && (e.response.status === 401 || e.response.status === 403)) {
                    // Some reverse proxies can strip X-Emby-Token headers; try query-param fallback
                    try {
                        logger.debug('[JellyfinHttpClient] Retrying with query param fallback');
                        if (this.__jfDebug) {
                            logger.debug(`[JellyfinHttpClient] Retrying with query param fallback`);
                        }
                        await this.http.get('/Users', { headers: { Authorization: null } });
                        logger.debug(
                            '[JellyfinHttpClient] Authentication successful via query param'
                        );
                    } catch (e2) {
                        if (
                            e2.response &&
                            (e2.response.status === 401 || e2.response.status === 403)
                        ) {
                            logger.error('[JellyfinHttpClient] API key rejected by server', {
                                status: e2.response.status,
                                hint: 'Check if API key is valid and has correct permissions',
                            });
                            const err = /** @type {any} */ (
                                new Error('401 Unauthorized: Jellyfin API key rejected')
                            );
                            err.code = 'EJELLYFIN_UNAUTHORIZED';
                            throw err;
                        }
                        if (e2.response && e2.response.status === 404) {
                            logger.error('[JellyfinHttpClient] Endpoint not found', {
                                hint: 'Check if basePath is correctly configured',
                            });
                            const err = /** @type {any} */ (
                                new Error('404 Not Found: Check Jellyfin base path')
                            );
                            err.code = 'EJELLYFIN_NOT_FOUND';
                            throw err;
                        }
                        // TLS issues often surface here
                        if (
                            (e2.code &&
                                (e2.code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
                                    e2.code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE')) ||
                            (e2.message && /self[- ]signed|unable to verify/i.test(e2.message))
                        ) {
                            logger.error('[JellyfinHttpClient] TLS certificate error', {
                                code: e2.code,
                                hint: 'Enable "insecureHttps" option in config or install valid certificate',
                            });
                            const err = /** @type {any} */ (new Error('TLS certificate error'));
                            err.code = 'EJELLYFIN_CERT';
                            throw err;
                        }
                        throw e2;
                    }
                } else if (e.response && e.response.status === 404) {
                    logger.error('[JellyfinHttpClient] Endpoint not found', {
                        hint: 'Check if basePath is correctly configured',
                    });
                    const err = /** @type {any} */ (
                        new Error('404 Not Found: Check Jellyfin base path')
                    );
                    err.code = 'EJELLYFIN_NOT_FOUND';
                    throw err;
                } else if (
                    (e.code &&
                        (e.code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
                            e.code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE')) ||
                    (e.message && /self[- ]signed|unable to verify/i.test(e.message))
                ) {
                    logger.error('[JellyfinHttpClient] TLS certificate error', {
                        code: e.code,
                        hint: 'Enable "insecureHttps" option in config or install valid certificate',
                    });
                    const err = /** @type {any} */ (new Error('TLS certificate error'));
                    err.code = 'EJELLYFIN_CERT';
                    throw err;
                } else if (
                    e.code === 'ECONNREFUSED' ||
                    e.code === 'ETIMEDOUT' ||
                    e.code === 'ENOTFOUND'
                ) {
                    logger.error('[JellyfinHttpClient] Network connection error', {
                        code: e.code,
                        baseUrl: this.baseUrl,
                        hint: 'Check if Jellyfin server is running and accessible',
                    });
                    throw e;
                } else {
                    // Re-throw other errors to be handled by retry/backoff
                    logger.debug('[JellyfinHttpClient] Other error, rethrowing', {
                        message: e.message,
                        code: e.code,
                    });
                    throw e;
                }
            }

            logger.debug('[JellyfinHttpClient] Connection test successful');
            return {
                success: true,
                serverName: serverInfo.ServerName || serverInfo.serverName || 'Jellyfin',
                version: serverInfo.Version || serverInfo.version,
                id: serverInfo.Id || serverInfo.id,
            };
        });
    }

    /**
     * Get all virtual folders (libraries) from the server
     */
    async getLibraries() {
        return this.retryRequest(async () => {
            const response = await this.http.get('/Library/VirtualFolders');
            return response.data;
        });
    }

    /**
     * Get items from a specific library
     */
    async getItems({
        parentId = '',
        includeItemTypes = [],
        recursive = true,
        fields = [],
        sortBy = [],
        limit = 100,
        startIndex = 0,
    }) {
        return this.retryRequest(async () => {
            const params = new URLSearchParams({
                ParentId: parentId,
                Recursive: recursive.toString(),
                Limit: limit.toString(),
                StartIndex: startIndex.toString(),
            });

            if (includeItemTypes.length > 0) {
                params.append('IncludeItemTypes', includeItemTypes.join(','));
            }

            if (fields.length > 0) {
                params.append('Fields', fields.join(','));
            }

            if (sortBy.length > 0) {
                params.append('SortBy', sortBy.join(','));
            }

            // Large pages with full metadata take a while to build on the server
            const response =
                limit >= 500
                    ? await this.http.get(`/Items?${params}`, {
                          timeout: Math.max(this.timeout, 120000),
                      })
                    : await this.http.get(`/Items?${params}`);
            return response.data;
        });
    }

    /**
     * Get a single item by id
     * @param {string} itemId
     * @param {{fields?: string[], userId?: string}} [opts]
     */
    async getItem(itemId, opts = {}) {
        const id = String(itemId || '').trim();
        if (!id) throw new Error('itemId is required');
        const fields = Array.isArray(opts.fields) ? opts.fields : [];
        const userId = opts.userId ? String(opts.userId).trim() : '';

        return this.retryRequest(async () => {
            const params = {};
            if (fields.length > 0) {
                params.Fields = fields.join(',');
            }

            // An API key belongs to no user, and Jellyfin then answers 400 to /Items/{id}; other
            // versions answer 404. Asking on behalf of a user works for both.
            try {
                const response = await this.http.get(`/Items/${encodeURIComponent(id)}`, {
                    params,
                });
                return response.data;
            } catch (e) {
                if ([400, 404].includes(e?.response?.status)) {
                    const fallbackUserId = userId || (await this.getCurrentUserId());
                    if (fallbackUserId) {
                        const response = await this.http.get(
                            `/Users/${encodeURIComponent(fallbackUserId)}/Items/${encodeURIComponent(id)}`,
                            { params }
                        );
                        return response.data;
                    }
                }
                throw e;
            }
        });
    }

    /**
     * Get image URL for an item
     */
    getImageUrl(itemId, imageType = 'Primary', options = {}) {
        const params = new URLSearchParams();

        // Add API key for authentication (required for image access)
        if (this.apiKey) {
            params.append('api_key', this.apiKey);
            params.append('ApiKey', this.apiKey);
        }

        // Add optional parameters
        if (options.maxHeight) params.append('maxHeight', options.maxHeight);
        if (options.maxWidth) params.append('maxWidth', options.maxWidth);
        if (options.quality) params.append('quality', options.quality);
        if (options.tag) params.append('tag', options.tag);

        const queryString = params.toString();
        return `${this.baseUrl}/Items/${itemId}/Images/${imageType}${queryString ? '?' + queryString : ''}`;
    }

    /**
     * Get genres from specified libraries
     */
    async getGenres(libraryIds) {
        try {
            const genresSet = new Set();

            // Get all movies and series from the selected libraries
            for (const libraryId of libraryIds) {
                try {
                    // Use a broader approach to get all items from the library
                    const response = await this.http.get('/Items', {
                        params: {
                            ParentId: libraryId,
                            IncludeItemTypes: 'Movie,Series',
                            Fields: 'Genres',
                            Recursive: true,
                            Limit: 1000, // Increase limit to get more items
                        },
                    });

                    if (response.data.Items) {
                        response.data.Items.forEach(item => {
                            if (item.Genres && Array.isArray(item.Genres)) {
                                item.Genres.forEach(genre => {
                                    if (genre && genre.trim()) {
                                        genresSet.add(genre.trim());
                                    }
                                });
                            }
                        });
                    }
                } catch (error) {
                    this.warnThrottled(
                        `genres:${libraryId}`,
                        `Failed to fetch genres from library ${libraryId}:`,
                        error.message
                    );
                }
            }

            return Array.from(genresSet).sort();
        } catch (error) {
            throw new Error(`Failed to fetch genres: ${error.message}`);
        }
    }

    /**
     * Get all unique genres with counts from specified libraries
     * @param {Array<string>} libraryIds - Array of library IDs to scan
     * @param {boolean} [fullScan=false] - If true, scan all items; if false, use 50-item sample
     * @returns {Promise<{genres: Array, partial: boolean}>} Genre counts with partial flag
     */
    async getGenresWithCounts(libraryIds, fullScan = false) {
        try {
            const genreCounts = new Map();
            const sampleSize = fullScan ? 10000 : 50;
            let partial = false;

            // Process all libraries in parallel for faster response
            const libraryPromises = libraryIds.map(async libraryId => {
                const libraryGenres = new Map();

                try {
                    // Reduced limit from 1000 to 50 for faster genre detection
                    const response = await this.http.get('/Items', {
                        params: {
                            ParentId: libraryId,
                            IncludeItemTypes: 'Movie,Series',
                            Fields: 'Genres',
                            Recursive: true,
                            Limit: sampleSize,
                        },
                    });

                    if (response.data.TotalRecordCount > sampleSize) partial = true;
                    if (response.data.Items) {
                        response.data.Items.forEach(item => {
                            if (item.Genres && Array.isArray(item.Genres)) {
                                item.Genres.forEach(genre => {
                                    if (genre && genre.trim()) {
                                        const cleanGenre = genre.trim();
                                        libraryGenres.set(
                                            cleanGenre,
                                            (libraryGenres.get(cleanGenre) || 0) + 1
                                        );
                                    }
                                });
                            }
                        });
                    }

                    return libraryGenres;
                } catch (error) {
                    this.warnThrottled(
                        `genresCounts:${libraryId}`,
                        `Failed to fetch genres from library ${libraryId}:`,
                        error.message
                    );
                    return new Map();
                }
            });

            // Wait for all library queries in parallel
            const libraryResults = await Promise.all(libraryPromises);

            // Merge all library genre counts
            libraryResults.forEach(libraryGenres => {
                libraryGenres.forEach((count, genre) => {
                    genreCounts.set(genre, (genreCounts.get(genre) || 0) + count);
                });
            });

            // Convert to array of objects and sort by genre name
            const result = Array.from(genreCounts.entries())
                .map(([genre, count]) => ({ genre, count }))
                .sort((a, b) => a.genre.localeCompare(b.genre));

            return { genres: result, partial };
        } catch (error) {
            throw new Error(`Failed to fetch genres with counts: ${error.message}`);
        }
    }

    /**
     * Get all unique official ratings from specified libraries
     */
    async getRatings(libraryIds) {
        try {
            const ratingsSet = new Set();

            // Get all movies and series from the selected libraries
            for (const libraryId of libraryIds) {
                try {
                    // Get all items from the library with OfficialRating field
                    const response = await this.http.get('/Items', {
                        params: {
                            ParentId: libraryId,
                            IncludeItemTypes: 'Movie,Series',
                            Fields: 'OfficialRating',
                            Recursive: true,
                            Limit: 10000, // High limit to get all items
                        },
                    });

                    if (response.data.Items) {
                        response.data.Items.forEach(item => {
                            if (item.OfficialRating && item.OfficialRating.trim()) {
                                ratingsSet.add(item.OfficialRating.trim());
                            }
                        });
                    }
                } catch (error) {
                    this.warnThrottled(
                        `ratings:${libraryId}`,
                        `Failed to fetch ratings from library ${libraryId}:`,
                        error.message
                    );
                }
            }

            return Array.from(ratingsSet).sort();
        } catch (error) {
            throw new Error(`Failed to fetch ratings: ${error.message}`);
        }
    }

    /**
     * Get all unique official ratings with their counts from specified libraries
     */
    async getRatingsWithCounts(libraryIds) {
        try {
            const ratingsMap = new Map();

            // Get all movies and series from the selected libraries
            for (const libraryId of libraryIds) {
                try {
                    // Get all items from the library with OfficialRating field
                    const response = await this.http.get('/Items', {
                        params: {
                            ParentId: libraryId,
                            IncludeItemTypes: 'Movie,Series',
                            Fields: 'OfficialRating',
                            Recursive: true,
                            Limit: 10000, // High limit to get all items
                        },
                    });

                    if (response.data.Items) {
                        response.data.Items.forEach(item => {
                            if (item.OfficialRating && item.OfficialRating.trim()) {
                                const rating = item.OfficialRating.trim();
                                ratingsMap.set(rating, (ratingsMap.get(rating) || 0) + 1);
                            }
                        });
                    }
                } catch (error) {
                    this.warnThrottled(
                        `ratingsCounts:${libraryId}`,
                        `Failed to fetch ratings from library ${libraryId}:`,
                        error.message
                    );
                }
            }

            // Convert to array of objects and sort by rating
            return Array.from(ratingsMap.entries())
                .map(([rating, count]) => ({ rating, count }))
                .sort((a, b) => a.rating.localeCompare(b.rating));
        } catch (error) {
            throw new Error(`Failed to fetch ratings with counts: ${error.message}`);
        }
    }

    /**
     * Search for items by title (useful for future search functionality)
     */
    async searchItems(searchTerm, includeItemTypes = ['Movie', 'Series']) {
        try {
            const params = new URLSearchParams({
                SearchTerm: searchTerm,
                IncludeItemTypes: includeItemTypes.join(','),
                Recursive: 'true',
                Limit: '20',
            });

            const response = await this.http.get(`/Items?${params.toString()}`);
            return response.data.Items || [];
        } catch (error) {
            throw new Error(`Search failed: ${error.message}`);
        }
    }

    /**
     * Items linked to an item. Jellyfin wants to know for which user, also with an API key.
     * @param {string} itemId
     * @param {'SpecialFeatures'|'LocalTrailers'} kind
     * @returns {Promise<Array>}
     */
    async getItemExtras(itemId, kind) {
        const userId = await this.getCurrentUserId();
        const response = await this.http.get(`/Items/${itemId}/${kind}`, {
            params: userId ? { userId } : {},
        });
        const data = response.data;
        return Array.isArray(data) ? data : data?.Items || [];
    }

    /**
     * Get special features (trailers, behind the scenes, etc.) for an item
     * @param {string} itemId - The Jellyfin item ID
     * @returns {Promise<Array>} Array of special feature objects
     */
    async getSpecialFeatures(itemId) {
        try {
            return await this.getItemExtras(itemId, 'SpecialFeatures');
        } catch (error) {
            // Silently return empty array if endpoint fails (not all items have special features)
            this.debug(
                `[JellyfinHttpClient] No special features for item ${itemId}: ${error.message}`
            );
            return [];
        }
    }

    /**
     * Get local trailers for an item
     */
    async getLocalTrailers(itemId) {
        try {
            return await this.getItemExtras(itemId, 'LocalTrailers');
        } catch (error) {
            this.debug(
                `[JellyfinHttpClient] No local trailers for item ${itemId}: ${error.message}`
            );
            return [];
        }
    }

    /**
     * Get theme songs for an item
     */
    async getThemeSongs(itemId) {
        try {
            const response = await this.http.get(`/Items/${itemId}/ThemeSongs`);
            return response.data?.Items || [];
        } catch (error) {
            this.debug(`[JellyfinHttpClient] No theme songs for item ${itemId}: ${error.message}`);
            return [];
        }
    }

    /**
     * Get all unique quality/resolution values with counts from specified libraries
     * @param {Array<string>} libraryIds - Array of library IDs to scan
     * @param {boolean} [fullScan=false] - If true, scan all items; if false, use 50-item sample
     * @returns {Promise<{qualities: Array, partial: boolean}>} Quality counts with partial flag
     */
    async getQualitiesWithCounts(libraryIds, fullScan = false) {
        try {
            const qualityCounts = new Map();
            const sampleSize = fullScan ? 10000 : 50;
            let partial = false;

            this.debug(
                `[JellyfinHttpClient] Starting ${fullScan ? 'FULL' : 'SAMPLE'} quality scan (limit: ${sampleSize})`
            );

            // Process all libraries in parallel for faster response
            const libraryPromises = libraryIds.map(async libraryId => {
                const libraryQualities = new Map();

                try {
                    // Get items with media stream information
                    // Only scan Movies - Series don't have MediaStreams at series level
                    const response = await this.getItems({
                        parentId: libraryId,
                        includeItemTypes: ['Movie'],
                        fields: ['MediaStreams', 'MediaSources'],
                        limit: sampleSize,
                        recursive: true,
                    });

                    this.debug(
                        `[JellyfinHttpClient] Library ${libraryId}: Found ${response.Items ? response.Items.length : 0} items (includeItemTypes: ['Movie', 'Series']) - LIMIT: 50`
                    );

                    if (response.TotalRecordCount > sampleSize) partial = true;
                    if (response.Items) {
                        response.Items.forEach(item => {
                            let videoStream = null;

                            // First try direct MediaStreams on item level
                            if (item.MediaStreams && Array.isArray(item.MediaStreams)) {
                                videoStream = item.MediaStreams.find(
                                    stream => stream.Type === 'Video'
                                );
                            }

                            // If not found, try MediaSources > MediaStreams (nested)
                            if (
                                !videoStream &&
                                item.MediaSources &&
                                Array.isArray(item.MediaSources)
                            ) {
                                for (const source of item.MediaSources) {
                                    if (source.MediaStreams && Array.isArray(source.MediaStreams)) {
                                        videoStream = source.MediaStreams.find(
                                            stream => stream.Type === 'Video'
                                        );
                                        if (videoStream) break; // Use first video stream found
                                    }
                                }
                            }

                            // Process the video stream if found
                            if (videoStream && videoStream.Height) {
                                const quality = qualityFromSize(
                                    videoStream.Width,
                                    videoStream.Height
                                );

                                libraryQualities.set(
                                    quality,
                                    (libraryQualities.get(quality) || 0) + 1
                                );
                            }
                        });
                    }
                } catch (error) {
                    this.warnThrottled(
                        `qualities:${libraryId}`,
                        `Failed to fetch qualities from library ${libraryId}:`,
                        error.message
                    );
                }

                return libraryQualities;
            });

            // Wait for all library queries in parallel
            const libraryResults = await Promise.all(libraryPromises);

            // Merge all library quality counts
            libraryResults.forEach(libraryQualities => {
                libraryQualities.forEach((count, quality) => {
                    qualityCounts.set(quality, (qualityCounts.get(quality) || 0) + count);
                });
            });

            this.debug(
                `[JellyfinHttpClient] Final quality counts across all libraries: ${JSON.stringify(Array.from(qualityCounts.entries()))}`
            );

            // Convert to array of objects and sort by quality preference
            const qualityOrder = ['SD', '720p', '1080p', '4K'];
            const result = Array.from(qualityCounts.entries())
                .map(([quality, count]) => ({ quality, count }))
                .sort((a, b) => {
                    const aIndex = qualityOrder.indexOf(a.quality);
                    const bIndex = qualityOrder.indexOf(b.quality);

                    // If both are in the predefined order, sort by order
                    if (aIndex !== -1 && bIndex !== -1) {
                        return aIndex - bIndex;
                    }
                    // If only one is in predefined order, prioritize it
                    if (aIndex !== -1) return -1;
                    if (bIndex !== -1) return 1;
                    // If neither is in predefined order, sort alphabetically
                    return a.quality.localeCompare(b.quality);
                });

            return { qualities: result, partial };
        } catch (error) {
            throw new Error(`Failed to fetch qualities with counts: ${error.message}`);
        }
    }
}

module.exports = { JellyfinHttpClient };
