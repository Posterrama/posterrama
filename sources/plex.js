/**
 * Plex media source for posterrama.app
 * Handles fetching and processing media from a Plex server.
 */
const logger = require('../utils/logger');
const { RequestDeduplicator } = require('../utils/request-deduplicator');
const { logSourceError, metadataExtractors } = require('../utils/source-error-context');
const { executeWithRetry } = require('../utils/source-error-handler');
const { completeGenres, ALBUM } = require('../utils/plex-genres');

// Initialize deduplicator for Plex requests
// The client enforces the timeout of each attempt; this one spans all retries together,
// so it only guards against a request that hangs.
const deduplicator = new RequestDeduplicator({ keyPrefix: 'plex', timeout: 15 * 60 * 1000 });

const parseGenreFilter = value =>
    String(value || '')
        .split(',')
        .map(g => g.trim().toLowerCase())
        .filter(Boolean);

/** Rating of an album (0-10): the user's own, else the critics'. Plex often only has the first. */
const albumRating = album => Number(album.userRating ?? album.rating) || 0;

class PlexSource {
    constructor(
        serverConfig,
        getPlexClient,
        processPlexItem,
        getPlexLibraries,
        shuffleArray,
        rtMinScore,
        isDebug
    ) {
        this.server = serverConfig;
        this.getPlexClient = getPlexClient;
        this.processPlexItem = processPlexItem;
        this.getPlexLibraries = getPlexLibraries;
        this.shuffleArray = shuffleArray;
        this.rtMinScore = rtMinScore;
        this.isDebug = isDebug;
        // Lazy initialization: plex client will be awaited on first use
        this.plexPromise = null;
        this.plex = null;
        // Request deduplicator for this instance
        this.deduplicator = deduplicator;
        // Failures that fetchMedia survived; lets the caller tell "failed" from "empty"
        /** @type {Array<{type: string, message: string}>} */
        this.fetchErrors = [];

        // Performance metrics
        this.metrics = {
            requestCount: 0,
            itemsProcessed: 0,
            itemsFiltered: 0,
            averageProcessingTime: 0,
            lastRequestTime: null,
            errorCount: 0,
            deduplicationRate: 0,
        };
    }

    /**
     * Get performance metrics
     * @returns {object} Current performance metrics
     */
    getMetrics() {
        const filterEfficiency =
            this.metrics.itemsProcessed > 0
                ? this.metrics.itemsFiltered / this.metrics.itemsProcessed
                : 0;

        // Get deduplication stats
        const dedupStats = this.deduplicator.getStats();

        return {
            totalItems: this.cachedMedia ? this.cachedMedia.length : 0,
            lastFetch: this.lastFetch,
            cacheDuration: 3600000, // Default cache duration
            ...this.metrics,
            filterEfficiency,
            deduplication: {
                totalRequests: dedupStats.totalRequests,
                deduplicated: dedupStats.deduplicated,
                rate: dedupStats.deduplicationRate,
                inFlight: dedupStats.inFlight,
            },
        };
    }

    /**
     * Ensures the Plex client is initialized (lazy loading)
     * @returns {Promise<void>}
     * @private
     */
    async ensurePlexClient() {
        if (!this.plex) {
            if (!this.plexPromise) {
                this.plexPromise = executeWithRetry(() => this.getPlexClient(this.server), {
                    source: 'plex',
                    operation: 'ensurePlexClient',
                    params: { serverName: this.server.name },
                });
            }
            this.plex = await this.plexPromise;
        }
    }

    // Get all unique content ratings from the media collection
    getAvailableRatings() {
        if (!this.cachedMedia) {
            return [];
        }

        const ratings = new Set();
        this.cachedMedia.forEach(item => {
            if (item.contentRating && item.contentRating.trim()) {
                ratings.add(item.contentRating.trim());
            }
        });

        return Array.from(ratings).sort();
    }

    /**
     * Reset performance metrics
     */
    resetMetrics() {
        this.metrics = {
            requestCount: 0,
            itemsProcessed: 0,
            itemsFiltered: 0,
            averageProcessingTime: 0,
            lastRequestTime: null,
            errorCount: 0,
            deduplicationRate: 0,
        };
    }

    /**
     * All items of the libraries that pass the filters of this server, as Plex returns them.
     * @param {string[]} libraryNames
     * @param {string} type - 'movie' or 'show'
     * @returns {Promise<object[]>}
     */
    async fetchFilteredItems(libraryNames, type) {
        await this.ensurePlexClient();
        const allLibraries = await executeWithRetry(() => this.getPlexLibraries(this.server), {
            source: 'plex',
            operation: 'getPlexLibraries',
            params: { serverName: this.server.name },
        });
        let allItems = [];

        // Parallelize library queries for better performance
        const libraryPromises = libraryNames.map(async name => {
            const library = allLibraries.get(name);
            if (!library) {
                logger.warn(`[PlexSource:${this.server.name}] Library "${name}" not found.`);
                return [];
            }

            try {
                // Wrap library query with deduplication and retry logic
                const fetchLibrary = () =>
                    executeWithRetry(
                        () =>
                            // No paging parameters: the filters below need the whole library
                            this.plex.query(`/library/sections/${library.key}/all`),
                        {
                            source: 'plex',
                            operation: 'fetchLibrary',
                            params: { libraryName: name, libraryKey: library.key },
                        }
                    );
                const dedupKey = this.deduplicator.generateKey(
                    'library',
                    library.key,
                    this.server.name
                );
                const content = await this.deduplicator.deduplicate(dedupKey, fetchLibrary);

                if (content?.MediaContainer?.Metadata) {
                    const wanted = parseGenreFilter(this.server.genreFilter);
                    const items = wanted.length
                        ? await completeGenres(
                              this.plex,
                              library.key,
                              content.MediaContainer.Metadata,
                              title => wanted.some(g => title.toLowerCase().includes(g))
                          )
                        : content.MediaContainer.Metadata;
                    // Add library info to each item
                    const itemsWithLibrary = items.map(item => ({
                        ...item,
                        librarySectionTitle: name,
                        librarySectionID: library.key,
                    }));
                    if (this.isDebug) {
                        logger.debug(
                            `[PlexSource:${this.server.name}] Library "${name}" provided ${content.MediaContainer.Metadata.length} items`
                        );
                    }
                    return itemsWithLibrary;
                }
                return [];
            } catch (libraryError) {
                logger.error(
                    `[PlexSource:${this.server.name}] Failed to fetch from library "${name}":`,
                    {
                        error: libraryError.message,
                        type,
                        libraryKey: library.key,
                    }
                );
                this.fetchErrors.push({ type, message: `${name}: ${libraryError.message}` });
                // Return empty array to continue with other libraries
                return [];
            }
        });

        // Wait for all library queries to complete
        const libraryResults = await Promise.all(libraryPromises);
        allItems = libraryResults.flat();

        if (this.isDebug) {
            logger.debug(
                `[PlexSource:${this.server.name}] Found ${allItems.length} total items in specified libraries.`
            );
            if (allItems.length === 0) {
                logger.debug(
                    `[PlexSource:${this.server.name}] No items returned. Check that library names exist and contain media. Names: ${libraryNames.join(', ')}`
                );
            }
        }

        // Apply content filtering
        const filteredItems = this.applyContentFiltering(allItems);
        this.metrics.itemsProcessed += allItems.length;
        this.metrics.itemsFiltered += Math.max(0, allItems.length - filteredItems.length);
        if (this.isDebug) {
            logger.debug(
                `[PlexSource:${this.server.name}] After filtering: ${filteredItems.length} items remaining.`
            );
            if (filteredItems.length === 0) {
                logger.debug(
                    `[PlexSource:${this.server.name}] All items filtered out. Check ratingFilter (${JSON.stringify(
                        this.server.ratingFilter || 'none'
                    )}), qualityFilter (${JSON.stringify(
                        this.server.qualityFilter || 'none'
                    )}), yearFilter (${JSON.stringify(this.server.yearFilter || 'none')}).`
                );
            }
        }

        return filteredItems;
    }

    /**
     * Fetches a specified number of items from a list of libraries.
     * @param {string[]} libraryNames - The names of the libraries to fetch from.
     * @param {string} type - The type of media ('movie' or 'show').
     * @param {number} count - The number of items to fetch.
     * @returns {Promise<object[]>} A promise that resolves to an array of processed media items.
     */
    async fetchMedia(libraryNames, type, count) {
        this.fetchErrors = this.fetchErrors.filter(e => e.type !== type);
        if (!libraryNames || libraryNames.length === 0 || count === 0) {
            return [];
        }

        // Ensure Plex client is initialized (lazy loading)
        await this.ensurePlexClient();

        const reqStart = Date.now();
        this.metrics.requestCount++;

        if (this.isDebug) {
            logger.info(`Fetching media from Plex`, {
                server: this.server.name,
                type,
                count,
                libraries: libraryNames,
            });
        }

        try {
            const filteredItems = await this.fetchFilteredItems(libraryNames, type);
            const shuffledItems = this.shuffleArray(filteredItems);
            const selectedItems = count > 0 ? shuffledItems.slice(0, count) : shuffledItems;

            // Enrich items with extras data before processing
            const enrichedItems = await Promise.all(
                selectedItems.map(async item => {
                    try {
                        // Fetch full metadata including extras
                        const ratingKey = item.ratingKey || item.key;
                        if (!ratingKey) {
                            if (this.isDebug) {
                                logger.warn(
                                    `[PlexSource:${this.server.name}] Item ${item.title} has no ratingKey or key`
                                );
                            }
                            return item;
                        }

                        const fullMetadata = await executeWithRetry(
                            () => this.plex.query(`/library/metadata/${ratingKey}`),
                            {
                                source: 'plex',
                                operation: 'fetchMetadata',
                                params: { ratingKey, title: item.title },
                            }
                        );
                        if (fullMetadata?.MediaContainer?.Metadata?.[0]) {
                            const metadata = fullMetadata.MediaContainer.Metadata[0];
                            if (this.isDebug) {
                                logger.debug(
                                    `[PlexSource:${this.server.name}] Fetched extras for ${item.title}: ${metadata.Extras?.Metadata?.length || 0} extras`
                                );
                            }
                            // Merge extras and images into the item
                            return {
                                ...item,
                                Extras: metadata.Extras,
                                Related: metadata.Related,
                                Image: metadata.Image || item.Image,
                            };
                        }
                        return item;
                    } catch (e) {
                        if (this.isDebug) {
                            logger.debug(
                                `[PlexSource:${this.server.name}] Could not fetch extras for ${item.title}: ${e.message}`
                            );
                        }
                        return item;
                    }
                })
            );

            const processedItems = await Promise.all(
                enrichedItems.map(async item => {
                    try {
                        return await this.processPlexItem(item, this.server, this.plex);
                    } catch (e) {
                        this.metrics.errorCount++;
                        if (this.isDebug) {
                            logger.warn(
                                `[PlexSource:${this.server.name}] Failed to process item ${item.key || item.ratingKey || item.title || 'unknown'}: ${e.message}`
                            );
                        }
                        return null;
                    }
                })
            );

            const finalItems = processedItems.filter(item => {
                if (!item) return false;
                if (this.rtMinScore > 0 && item.rottenTomatoes) {
                    return item.rottenTomatoes.originalScore * 10 >= this.rtMinScore;
                }
                return true;
            });

            // Mark successful fetch time
            this.lastFetch = Date.now();
            this.cachedMedia = finalItems;

            // Update average processing time (EMA to smooth)
            const duration = Date.now() - reqStart;
            const prev = this.metrics.averageProcessingTime || 0;
            this.metrics.averageProcessingTime =
                prev === 0 ? duration : Math.round(prev * 0.8 + duration * 0.2);
            this.metrics.lastRequestTime = duration;

            if (this.isDebug) {
                // Consolidated Plex Debug summary to reduce log noise
                const rtItemsCount = finalItems.filter(item => item.rottenTomatoesData).length;
                const avgScore =
                    rtItemsCount > 0
                        ? Math.round(
                              finalItems
                                  .filter(item => item.rottenTomatoesData)
                                  .reduce((sum, item) => sum + item.rottenTomatoesData.score, 0) /
                                  rtItemsCount
                          )
                        : 0;

                logger.info(
                    `[Plex Debug] Fetch completed: ${finalItems.length} items processed, ${rtItemsCount} with RT data (avg: ${avgScore}%), took ${duration}ms`
                );
            }
            return finalItems;
        } catch (error) {
            this.metrics.errorCount++;
            // Log with enhanced context
            logSourceError(logger, {
                source: `plex:${this.server.name}`,
                operation: 'fetchMedia',
                error,
                metadata: {
                    ...metadataExtractors.fetchMedia({ libraryNames, type, count }),
                    serverUrl: this.server.url,
                    includeRatings: this.server.includeRatings,
                },
            });
            // Preserve console.error for backward compatibility with existing tests/spies
            // server.js wraps console.error to forward to logger as well
            console.error(
                `[PlexSource:${this.server.name}] Error fetching media: ${error.message}`
            );
            this.fetchErrors.push({ type, message: error.message });
            return [];
        }
    }

    /**
     * Fetches every album of a music library, page by page.
     * @param {string} libraryName - Library title, for logging.
     * @param {string|number} libraryKey - Library section key.
     * @returns {Promise<object[]>} Raw Plex albums.
     * @private
     */
    async fetchAllAlbums(libraryName, libraryKey) {
        const pageSize = 1000;
        const albums = [];

        for (;;) {
            const start = albums.length;
            const paging = start > 0 ? `X-Plex-Container-Start=${start}&` : '';
            const content = await executeWithRetry(
                () =>
                    this.plex.query(
                        `/library/sections/${libraryKey}/albums?${paging}X-Plex-Container-Size=${pageSize}`
                    ),
                {
                    source: 'plex',
                    operation: 'fetchAlbums',
                    params: { libraryName, libraryKey, start },
                }
            );

            const page = content?.MediaContainer?.Metadata || [];
            for (const album of page) albums.push(album);

            const total = Number(content?.MediaContainer?.totalSize);
            if (page.length === 0 || page.length < pageSize || albums.length >= total) {
                return albums;
            }
        }
    }

    /**
     * Fetches music albums from specified Plex music libraries.
     * @param {string[]} libraryNames - The names of the music libraries to fetch from.
     * @param {number} count - The number of albums to fetch.
     * @param {object} filters - Optional settings (genres, artists, minRating, sortMode, sortWeights).
     * @returns {Promise<object[]>} A promise that resolves to an array of processed album items.
     */
    async fetchMusic(libraryNames, count, filters = {}) {
        if (count === 0) return [];

        // Ensure Plex client is initialized
        await this.ensurePlexClient();

        const reqStart = Date.now();
        this.metrics.requestCount++;

        if (this.isDebug) {
            logger.info(`Fetching music from Plex`, {
                server: this.server.name,
                count,
                libraries: libraryNames,
                filters,
            });
        }

        try {
            const allLibraries = await executeWithRetry(() => this.getPlexLibraries(this.server), {
                source: 'plex',
                operation: 'getPlexLibraries',
                params: { serverName: this.server.name },
            });

            const requestedLibraryNames = Array.isArray(libraryNames)
                ? libraryNames
                      .map(String)
                      .map(s => s.trim())
                      .filter(Boolean)
                : [];

            // UX rule: if no libraries are explicitly selected, use ALL Plex music libraries.
            // Plex reports music sections with type === 'artist'.
            const effectiveLibraryNames =
                requestedLibraryNames.length > 0
                    ? requestedLibraryNames
                    : Array.from(allLibraries.entries())
                          .filter(([, lib]) => lib && lib.type === 'artist')
                          .map(([title]) => title);

            if (effectiveLibraryNames.length === 0) {
                return [];
            }
            let allAlbums = [];

            for (const name of effectiveLibraryNames) {
                const library = allLibraries.get(name);
                if (!library) {
                    logger.warn(
                        `[PlexSource:${this.server.name}] Music library "${name}" not found.`
                    );
                    continue;
                }

                try {
                    // Fetch all albums from the music library using the /albums endpoint
                    let albums = await this.fetchAllAlbums(name, library.key);
                    const wanted = (filters.genres || []).map(g => g.toLowerCase());
                    if (wanted.length) {
                        albums = await completeGenres(
                            this.plex,
                            library.key,
                            albums,
                            title => wanted.includes(title.toLowerCase()),
                            ALBUM
                        );
                    }

                    if (albums.length > 0) {
                        // Debug: log first album to see structure
                        if (this.isDebug) {
                            logger.debug(
                                '[PlexSource] Sample album data:',
                                JSON.stringify(albums[0], null, 2)
                            );
                        }

                        const itemsWithLibrary = albums.map(item => ({
                            ...item,
                            librarySectionTitle: name,
                            librarySectionID: library.key,
                        }));
                        allAlbums = allAlbums.concat(itemsWithLibrary);

                        if (this.isDebug) {
                            logger.debug(
                                `[PlexSource:${this.server.name}] Music library "${name}" provided ${albums.length} albums`
                            );
                        }
                    }
                } catch (libraryError) {
                    logger.error(
                        `[PlexSource:${this.server.name}] Failed to fetch from music library "${name}":`,
                        {
                            error: libraryError.message,
                            libraryKey: library.key,
                        }
                    );
                    // Continue with other libraries
                }
            }

            if (this.isDebug) {
                logger.debug(
                    `[PlexSource:${this.server.name}] Found ${allAlbums.length} total albums in specified libraries.`
                );
            }

            // Apply music-specific filtering
            const filteredAlbums = this.applyMusicFiltering(allAlbums, filters);
            this.metrics.itemsProcessed += allAlbums.length;
            this.metrics.itemsFiltered += Math.max(0, allAlbums.length - filteredAlbums.length);

            if (this.isDebug) {
                logger.debug(
                    `[PlexSource:${this.server.name}] After filtering: ${filteredAlbums.length} albums remaining.`
                );
            }

            const selectedAlbums = this.selectAlbums(filteredAlbums, filters, count);

            // Process albums into unified format
            const processedAlbums = await Promise.all(
                selectedAlbums.map(async album => {
                    try {
                        return await this.processMusicAlbum(album, this.server);
                    } catch (e) {
                        this.metrics.errorCount++;
                        if (this.isDebug) {
                            logger.warn(
                                `[PlexSource:${this.server.name}] Failed to process album ${album.title || 'unknown'}: ${e.message}`
                            );
                        }
                        return null;
                    }
                })
            );

            const finalAlbums = processedAlbums.filter(item => item !== null);

            // Update metrics
            const duration = Date.now() - reqStart;
            const prev = this.metrics.averageProcessingTime || 0;
            this.metrics.averageProcessingTime =
                prev === 0 ? duration : Math.round(prev * 0.8 + duration * 0.2);
            this.metrics.lastRequestTime = duration;

            if (this.isDebug) {
                logger.info(
                    `[Plex Music Debug] Fetch completed: ${finalAlbums.length} albums processed, took ${duration}ms`
                );
            }

            return finalAlbums;
        } catch (error) {
            this.metrics.errorCount++;
            // Log with enhanced context
            logSourceError(logger, {
                source: `plex:${this.server.name}`,
                operation: 'fetchMusic',
                error,
                metadata: {
                    ...metadataExtractors.fetchMedia({ libraryNames, count, filters }),
                    musicMode: true,
                    serverUrl: this.server.url,
                },
            });
            // Preserve console.error for backward compatibility
            console.error(
                `[PlexSource:${this.server.name}] Error fetching music: ${error.message}`
            );
            return [];
        }
    }

    /**
     * Applies music-specific filtering (genres, artists, minRating).
     * @param {object[]} albums - Array of Plex album items to filter.
     * @param {object} filters - Filter options (genres, artists, minRating).
     * @returns {object[]} Filtered array of album items.
     * @private
     */
    applyMusicFiltering(albums, filters) {
        let filtered = [...albums];

        // Genre filter
        if (filters.genres && filters.genres.length > 0) {
            const allowedGenres = new Set(filters.genres.map(g => g.toLowerCase()));
            filtered = filtered.filter(album => {
                if (!album.Genre || !Array.isArray(album.Genre)) return false;
                return album.Genre.some(g => allowedGenres.has(g.tag.toLowerCase()));
            });
        }

        // Artist filter
        if (filters.artists && filters.artists.length > 0) {
            const allowedArtists = new Set(filters.artists.map(a => a.toLowerCase()));
            filtered = filtered.filter(album => {
                const artist = album.parentTitle || album.originalTitle;
                return artist && allowedArtists.has(artist.toLowerCase());
            });
        }

        // Minimum rating filter
        if (filters.minRating && filters.minRating > 0) {
            filtered = filtered.filter(album => albumRating(album) >= filters.minRating);
        }

        return filtered;
    }

    /**
     * Selects albums according to the configured sort mode.
     * @param {object[]} albums - Filtered Plex albums.
     * @param {object} filters - Music settings (sortMode, sortWeights).
     * @param {number} count - Number of albums to return; 0 or less returns all of them.
     * @returns {object[]} Selected albums, in display order.
     * @private
     */
    selectAlbums(albums, filters, count) {
        const limit = count > 0 ? Math.min(count, albums.length) : albums.length;
        const compare = {
            recent: (a, b) => (b.addedAt || 0) - (a.addedAt || 0),
            popular: (a, b) =>
                (b.viewCount || 0) - (a.viewCount || 0) || albumRating(b) - albumRating(a),
            alphabetical: (a, b) =>
                String(a.parentTitle || '').localeCompare(String(b.parentTitle || '')) ||
                String(a.title || '').localeCompare(String(b.title || '')),
        }[filters.sortMode];
        if (compare) return [...albums].sort(compare).slice(0, limit);
        if (filters.sortMode === 'random') return this.shuffleArray([...albums]).slice(0, limit);
        return this.applySortWeights(albums, filters.sortWeights, limit);
    }

    /**
     * Selects a random mix of recently added, popular and other albums.
     * @param {object[]} albums - Array of album items.
     * @param {object} [weights] - Share of each group (recent, popular, random).
     * @param {number} [count] - Number of albums to select.
     * @returns {object[]} Selected albums, shuffled.
     * @private
     */
    applySortWeights(albums, weights = {}, count = albums.length) {
        const { recent = 20, popular = 30, random = 50 } = weights || {};
        const total = recent + popular + random || 1;
        const monthAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;

        const pool = this.shuffleArray([...albums]);
        const selected = new Set();
        const take = (matches, amount) => {
            for (const album of pool) {
                if (amount <= 0) return;
                if (selected.has(album) || !matches(album)) continue;
                selected.add(album);
                amount--;
            }
        };
        take(a => (a.addedAt || 0) * 1000 > monthAgo, Math.round((count * recent) / total));
        take(a => a.viewCount > 0 || albumRating(a) >= 7, Math.round((count * popular) / total));
        // Everything else at random, which also fills up groups that were too small
        take(() => true, count - selected.size);

        return this.shuffleArray([...selected]).slice(0, count);
    }

    /**
     * Processes a Plex music album into unified format.
     * @param {object} album - Raw Plex album object.
     * @param {object} serverConfig - Server configuration.
     * @returns {Promise<object>} Processed album object.
     * @private
     */
    async processMusicAlbum(album, serverConfig) {
        // For albums (type 9): parentTitle = artist name, title = album title
        // Based on Plex API: albums use different structure than tracks
        const artist = album.parentTitle || album.originalTitle || 'Unknown Artist';
        const albumTitle = album.title || 'Unknown Album';
        const year = album.year || album.parentYear || null;
        const rating = albumRating(album) || null;

        // Extract genres, styles, moods
        const genres = album.Genre ? album.Genre.map(g => g.tag) : [];
        const styles = album.Style ? album.Style.map(s => s.tag) : [];
        const moods = album.Mood ? album.Mood.map(m => m.tag) : [];

        // Build album cover URL using proxy route to avoid SSL certificate issues
        const posterUrl = album.thumb
            ? `/image?server=${encodeURIComponent(serverConfig.name)}&path=${encodeURIComponent(album.thumb)}`
            : null;

        // Build artist photo URL (from parent artist) using proxy route
        const backgroundUrl = album.parentThumb
            ? `/image?server=${encodeURIComponent(serverConfig.name)}&path=${encodeURIComponent(album.parentThumb)}`
            : null;

        return {
            id: album.ratingKey, // Unique ID for this album
            key: album.key || album.ratingKey,
            title: albumTitle,
            type: 'music',
            posterUrl,
            backdropUrl: backgroundUrl,
            year,
            rating,
            source: serverConfig.name,
            rottenTomatoesScore: null, // Not applicable for music
            artist,
            artistId: album.parentRatingKey,
            album: albumTitle,
            albumId: album.ratingKey,
            genres,
            styles,
            moods,
            // Additional metadata
            studio: album.studio,
            addedAt: album.addedAt,
            viewCount: album.viewCount || 0,
            librarySectionTitle: album.librarySectionTitle,
            librarySectionID: album.librarySectionID,
        };
    }

    /**
     * Applies content filtering based on server configuration.
     * @param {object[]} items - Array of Plex media items to filter.
     * @returns {object[]} Filtered array of media items.
     */
    applyContentFiltering(items) {
        let filteredItems = [...items];

        // Release Years filter (apply early for performance)
        if (this.server.yearFilter) {
            const expr = this.server.yearFilter;
            let allow;
            if (typeof expr === 'number') {
                const minY = expr;
                allow = y => y >= minY;
            } else if (typeof expr === 'string') {
                const parts = expr
                    .split(',')
                    .map(s => s.trim())
                    .filter(Boolean);
                const ranges = [];
                for (const p of parts) {
                    const m1 = p.match(/^\d{4}$/);
                    const m2 = p.match(/^(\d{4})\s*-\s*(\d{4})$/);
                    if (m1) {
                        const y = Number(m1[0]);
                        if (y >= 1900) ranges.push([y, y]);
                    } else if (m2) {
                        const a = Number(m2[1]);
                        const b = Number(m2[2]);
                        if (a >= 1900 && b >= a) ranges.push([a, b]);
                    }
                }
                if (ranges.length) {
                    allow = y => ranges.some(([a, b]) => y >= a && y <= b);
                }
            }
            if (allow) {
                filteredItems = filteredItems.filter(item => {
                    // Plex provides year as item.year (number) or originallyAvailableAt (date string)
                    let year = undefined;
                    if (item.year != null) {
                        const y = Number(item.year);
                        year = Number.isFinite(y) ? y : undefined;
                    }
                    if (year == null && item.originallyAvailableAt) {
                        const d = new Date(item.originallyAvailableAt);
                        if (!Number.isNaN(d.getTime())) year = d.getFullYear();
                    }
                    if (year == null && item.firstAired) {
                        const d = new Date(item.firstAired);
                        if (!Number.isNaN(d.getTime())) year = d.getFullYear();
                    }
                    if (year == null) return false;
                    return allow(year);
                });
                if (this.isDebug)
                    logger.debug(
                        `[PlexSource:${this.server.name}] Year filter (${this.server.yearFilter}): ${filteredItems.length} items.`
                    );
            }
        }

        // Rating filter (support both string and array formats, with comma-delimited values)
        if (this.server.ratingFilter) {
            let hasValidRatingFilter = false;

            if (Array.isArray(this.server.ratingFilter)) {
                hasValidRatingFilter = this.server.ratingFilter.length > 0;
            } else if (typeof this.server.ratingFilter === 'string') {
                hasValidRatingFilter = this.server.ratingFilter.trim() !== '';
            }

            if (hasValidRatingFilter) {
                // Normalize to individual tokens (split by commas), trim and upper-case
                const toTokens = v =>
                    String(v)
                        .split(',')
                        .map(s => s.trim())
                        .filter(Boolean);
                const allowedRatings = (
                    Array.isArray(this.server.ratingFilter)
                        ? this.server.ratingFilter.flatMap(toTokens)
                        : toTokens(this.server.ratingFilter)
                ).map(r => String(r).toUpperCase());
                const allowedSet = new Set(allowedRatings);

                filteredItems = filteredItems.filter(item => {
                    const itemRating = item.contentRating
                        ? String(item.contentRating).trim().toUpperCase()
                        : null;

                    // If item has a rating and it's not in the list, exclude; if unrated, allow
                    if (itemRating && !allowedSet.has(itemRating)) {
                        if (this.isDebug) {
                            logger.debug(
                                `[PlexSource:${this.server.name}] Filtered out "${item.title}" - contentRating "${item.contentRating}" not in allowed list: ${allowedRatings.join(', ')}`
                            );
                        }
                        return false;
                    }
                    return true;
                });
                if (this.isDebug)
                    logger.debug(
                        `[PlexSource:${this.server.name}] Rating filter (${allowedRatings.join(', ')}): ${filteredItems.length} items.`
                    );
            }
        }

        // Genre filter (comma-separated allowed values)
        if (this.server.genreFilter && this.server.genreFilter.trim() !== '') {
            const genreList = parseGenreFilter(this.server.genreFilter);
            filteredItems = filteredItems.filter(item => {
                if (!item.Genre || !Array.isArray(item.Genre)) return false;
                return item.Genre.some(genre =>
                    genreList.some(filterGenre => genre.tag.toLowerCase().includes(filterGenre))
                );
            });
            if (this.isDebug)
                logger.debug(
                    `[PlexSource:${this.server.name}] Genre filter (${this.server.genreFilter}): ${filteredItems.length} items.`
                );
        }

        // Recently added filter
        if (this.server.recentlyAddedOnly && this.server.recentlyAddedDays) {
            const daysAgo = Date.now() - this.server.recentlyAddedDays * 24 * 60 * 60 * 1000;
            filteredItems = filteredItems.filter(item => {
                if (!item.addedAt) return false;
                const addedDate = new Date(parseInt(item.addedAt, 10) * 1000);
                return addedDate.getTime() >= daysAgo;
            });
            if (this.isDebug)
                logger.debug(
                    `[PlexSource:${this.server.name}] Recently added filter (${this.server.recentlyAddedDays} days): ${filteredItems.length} items.`
                );
        }

        // Quality filter (supports comma-separated list: e.g., "1080p,4K")
        if (this.server.qualityFilter && this.server.qualityFilter.trim() !== '') {
            const rawList = this.server.qualityFilter
                .split(',')
                .map(s => s.trim())
                .filter(Boolean);
            // Normalize allowed values to canonical labels to match mapping logic
            const normalizeAllowed = v => {
                const r = String(v || '').toLowerCase();
                if (!r || r === 'sd') return 'SD';
                if (r === '720' || r === 'hd' || r === '720p') return '720p';
                if (r === '1080' || r === '1080p' || r === 'fullhd') return '1080p';
                if (r === '4k' || r === '2160' || r === '2160p' || r === 'uhd') return '4K';
                return v;
            };
            const allowed = new Set(rawList.map(normalizeAllowed));
            const known = new Set(['SD', '720p', '1080p', '4K']);
            const hasUnknown = rawList.some(v => !known.has(v));

            const mapResolutionToLabel = res => {
                const r = (res || '').toString().toLowerCase();
                // Treat unknown/empty as SD (legacy behavior expected by tests/UI)
                if (!r || r === 'sd') return 'SD';
                if (r === '720' || r === 'hd' || r === '720p') return '720p';
                if (r === '1080' || r === '1080p' || r === 'fullhd') return '1080p';
                if (r === '4k' || r === '2160' || r === '2160p' || r === 'uhd') return '4K';
                return r;
            };

            filteredItems = filteredItems.filter(item => {
                // Plex has no media info at series level; let shows through, like Jellyfin does
                if (item.type === 'show') return true;
                if (!item.Media || !Array.isArray(item.Media)) return false;
                return item.Media.some(media => {
                    if (hasUnknown) return true; // If unknown quality specified, act as pass-through
                    const label = mapResolutionToLabel(media.videoResolution);
                    // Unknown or empty resolutions are considered SD for filtering purposes
                    return allowed.has(label);
                });
            });
            if (this.isDebug)
                logger.debug(
                    `[PlexSource:${this.server.name}] Quality filter (${this.server.qualityFilter}): ${filteredItems.length} items.`
                );
        }

        return filteredItems;
    }
}

module.exports = PlexSource;
