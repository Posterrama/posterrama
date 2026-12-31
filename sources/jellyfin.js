/**
 * Jellyfin media source for posterrama.app
 * Handles fetching and processing media from a Jellyfin server.
 */
const logger = require('../utils/logger');
const { qualityFromSize } = require('../utils/video-quality');
const { RequestDeduplicator } = require('../utils/request-deduplicator');
const { logSourceError, metadataExtractors } = require('../utils/source-error-context');
const { executeWithRetry } = require('../utils/source-error-handler');
const { genreMatcher, ratingMatcher } = require('../utils/content-filters');
const { rememberTitles } = require('../lib/coming-soon');
const { jellyfinGroups } = require('../utils/jellyfin-groups');
const { chosenGroups, titlesInChosen, within } = require('../utils/title-groups');

// Initialize deduplicator for Jellyfin requests. The HTTP client enforces the timeout of each
// attempt; this one spans all retries together, so it only guards against a request that hangs.
const deduplicator = new RequestDeduplicator({ keyPrefix: 'jellyfin', timeout: 15 * 60 * 1000 });

/** An answer that is no list (a proxy page, a cut-off answer) must not pass for an empty library */
const checkedPage = page => {
    if (!Array.isArray(page?.Items)) throw new Error('Unreadable answer from Jellyfin');
    return page;
};

// How long the titles wait for the names of their collections, once they are there themselves
const COLLECTIONS_WAIT_MS = 10000;

// The fields that choosing titles needs. A library can have tens of thousands of titles, and one with
// everything (every soundtrack, the whole cast) easily takes 20 kB.
// Emby also wants the plain ones named.
const LIST_FIELDS = [
    'Genres',
    'ProviderIds',
    'DateCreated',
    'OriginalTitle',
    'ProductionYear',
    'PremiereDate',
    'CommunityRating',
    'CriticRating',
    'OfficialRating',
    'ImageTags',
    'BackdropImageTags',
];
const LIST_KEEPS = [
    'Id',
    'Name',
    'OriginalTitle',
    'Type',
    'ProductionYear',
    'PremiereDate',
    'DateCreated',
    'Genres',
    'CommunityRating',
    'CriticRating',
    'OfficialRating',
    'ProviderIds',
    'ImageTags',
    'BackdropImageTags',
];
const pick = (from, keys) =>
    Object.fromEntries(keys.filter(key => key in from).map(key => [key, from[key]]));

/** What stays of a title in the list: servers send more than was asked for */
const forList = item => ({
    ...pick(item, LIST_KEEPS),
    ...(item.UserData && { UserData: { Rating: item.UserData.Rating } }),
    ...(Array.isArray(item.MediaSources) && {
        MediaSources: item.MediaSources.map(source => ({
            MediaStreams: (source?.MediaStreams || [])
                .filter(stream => stream.Type === 'Video')
                .map(stream => pick(stream, ['Type', 'Width', 'Height'])),
        })),
    }),
});

// The chosen titles are asked for once more with everything, so many at a time
const DETAILS_AT_ONCE = 100;
const DETAILS_PARALLEL = 3;

// All fields that a poster can show
const ITEM_FIELDS = [
    'Genres',
    'Overview',
    'CommunityRating',
    'OfficialRating',
    'UserData',
    'ProductionYear',
    'RunTimeTicks',
    'Taglines',
    'OriginalTitle',
    'ImageTags',
    'BackdropImageTags',
    'MediaStreams',
    'MediaSources',
    'People',
    'Studios',
    'ProviderIds',
    'RemoteTrailers',
    'Path',
    'DateCreated',
    'CriticRating',
    'ParentId',
    'SeriesId',
    'SeasonId',
    'IndexNumber',
    'ParentIndexNumber',
    'ChildCount',
    'RecursiveItemCount',
    'LockedFields',
    'Status',
    'AirTime',
    'AirDays',
    'EndDate',
];

class JellyfinSource {
    constructor(
        serverConfig,
        getJellyfinClient,
        processJellyfinItem,
        getJellyfinLibraries,
        shuffleArray,
        rtMinScore,
        isDebug
    ) {
        this.server = serverConfig;
        this.getJellyfinClient = getJellyfinClient;
        this.processJellyfinItem = processJellyfinItem;
        this.getJellyfinLibraries = getJellyfinLibraries;
        this.shuffleArray = shuffleArray;
        this.rtMinScore = rtMinScore;
        this.isDebug = isDebug;
        // Request deduplicator for this instance
        this.deduplicator = deduplicator;
        // Cached media items
        /** @type {Array|null} */
        this.cachedMedia = null;
        // Failures that fetchMedia survived; lets the caller tell "failed" from "empty"
        /** @type {Array<{type: string, message: string, minor?: boolean}>} */
        this.fetchErrors = [];
        // Chosen libraries, collections and playlists that the server does not have (any more)
        /** @type {Array<{type: string, name: string, kind?: string}>} */
        this.missingLibraries = [];
        // Collections and playlists: asked once for films and series together
        /** @type {ReturnType<typeof jellyfinGroups>|null} */
        this.groups = null;
        /** @type {ReturnType<typeof titlesInChosen>|null} */
        this.chosen = null;
        // Set by who shows the titles: whether to tell in which collections each one is
        this.wantsCollections = false;
        /** @type {ReturnType<ReturnType<typeof jellyfinGroups>['byTitle']>|null} */
        this.collections = null;
        // Libraries that answered without a single title; the caller knows if they had any before
        /** @type {Array<{type: string, name: string, scanning: boolean}>} */
        this.emptyLibraries = [];
        // Titles that pass the filters, per type: more than a refresh returns
        /** @type {Record<string, number>} */
        this.available = {};
        // Set by who wants to know what is in the chosen libraries, also what the filters leave out
        /** @type {Set<string>|null} */
        this.listed = null;

        // Debug: log rating filters configuration
        if (this.isDebug) {
            logger.info(
                `[JellyfinSource:${this.server.name}] Initialized with rating configuration:`,
                {
                    ratingFilter: this.server.ratingFilter || 'none',
                    legacyRatingFilters: this.server.ratingFilters || 'none',
                    rtMinScore: this.rtMinScore,
                }
            );
        }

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
            cacheDuration: 3600000, // Default cache duration in milliseconds (1 hour)
            requestCount: this.metrics.requestCount,
            itemsProcessed: this.metrics.itemsProcessed,
            itemsFiltered: this.metrics.itemsFiltered,
            averageProcessingTime: this.metrics.averageProcessingTime,
            lastRequestTime: this.metrics.lastRequestTime,
            errorCount: this.metrics.errorCount,
            filterEfficiency,
            deduplication: {
                totalRequests: dedupStats.totalRequests,
                deduplicated: dedupStats.deduplicated,
                rate: dedupStats.deduplicationRate,
                inFlight: dedupStats.inFlight,
            },
        };
    }

    // Get all unique ratings from the media collection
    getAvailableRatings() {
        if (!this.cachedMedia) {
            return [];
        }

        const ratings = new Set();
        this.cachedMedia.forEach(item => {
            if (item.rating && item.rating.trim()) {
                ratings.add(item.rating.trim());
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
     * Fetches a specified number of items from a list of libraries.
     * @param {string[]} libraryNames - The names of the libraries to fetch from.
     * @param {string} type - The type of media ('movie' or 'show').
     * @param {number} count - The number of items to fetch.
     * @returns {Promise<object[]>} A promise that resolves to an array of processed media items.
     */
    async fetchMedia(libraryNames, type, count) {
        for (const list of ['fetchErrors', 'missingLibraries', 'emptyLibraries']) {
            this[list] = this[list].filter(entry => entry.type !== type);
        }
        this.available[type] = 0;
        if (!libraryNames || libraryNames.length === 0 || count === 0) {
            return [];
        }

        if (this.isDebug) {
            logger.info(`Fetching media from Jellyfin`, {
                server: this.server.name,
                type,
                libraryNames,
                count,
            });
        }

        const startTime = process.hrtime();
        this.metrics.requestCount++;
        this.metrics.lastRequestTime = new Date();

        try {
            const client = await executeWithRetry(() => this.getJellyfinClient(this.server), {
                source: 'jellyfin',
                operation: 'getJellyfinClient',
                params: { serverName: this.server.name },
            });
            const allLibraries = await executeWithRetry(
                () => this.getJellyfinLibraries(this.server),
                {
                    source: 'jellyfin',
                    operation: 'getJellyfinLibraries',
                    params: { serverName: this.server.name },
                }
            );

            if (allLibraries.size === 0) throw new Error('The server lists no libraries');

            // Fetch ALL items for selected libraries (paginated), then filter across the full set
            let allItems = [];

            const groups = (this.groups ||= jellyfinGroups(client));
            this.chosen ||= titlesInChosen(chosenGroups(this.server), groups.list);
            if (this.wantsCollections) this.collections ||= groups.byTitle();

            const libraryOf = new Map();

            const listFields = [
                ...LIST_FIELDS,
                ...(this.server.ratingFilters?.minUserRating ? ['UserData'] : []),
                ...(type === 'movie' && this.server.qualityFilter?.trim()
                    ? ['MediaSources', 'MediaStreams']
                    : []),
            ];

            // Parallelize library fetching for better performance
            const libraryPromises = libraryNames.map(async name => {
                const library = allLibraries.get(name);
                if (!library) {
                    logger.warn(
                        `[JellyfinSource:${this.server.name}] Library "${name}" not found.`
                    );
                    this.missingLibraries.push({ type, name });
                    return [];
                }

                try {
                    const pageSize = 1000;
                    const libraryItems = [];

                    // Fetch first page to get total count
                    const firstPage = await executeWithRetry(
                        async () =>
                            checkedPage(
                                await client.getItems({
                                    parentId: library.id,
                                    includeItemTypes: type === 'movie' ? ['Movie'] : ['Series'],
                                    recursive: true,
                                    fields: listFields,
                                    sortBy: [],
                                    limit: pageSize,
                                    startIndex: 0,
                                })
                            ),
                        {
                            source: 'jellyfin',
                            operation: 'getItems',
                            params: { libraryName: name, libraryId: library.id, type },
                        }
                    );

                    libraryItems.push(...firstPage.Items.map(forList));
                    const totalItems = firstPage.TotalRecordCount || 0;
                    if (libraryItems.length === 0) {
                        this.emptyLibraries.push({ type, name, scanning: library.scanning });
                    }

                    // If there are more pages, fetch them in parallel batches
                    if (totalItems > pageSize) {
                        const remainingPages = Math.ceil((totalItems - pageSize) / pageSize);
                        const maxParallel = 5; // Limit concurrent requests per library

                        for (let batch = 0; batch < remainingPages; batch += maxParallel) {
                            const batchPromises = [];
                            for (let i = 0; i < maxParallel && batch + i < remainingPages; i++) {
                                const startIndex = (batch + i + 1) * pageSize;
                                // Wrap pagination request with deduplication and retry
                                const fetchPage = () =>
                                    executeWithRetry(
                                        async () =>
                                            checkedPage(
                                                await client.getItems({
                                                    parentId: library.id,
                                                    includeItemTypes:
                                                        type === 'movie' ? ['Movie'] : ['Series'],
                                                    recursive: true,
                                                    fields: listFields,
                                                    sortBy: [],
                                                    limit: pageSize,
                                                    startIndex,
                                                })
                                            ),
                                        {
                                            source: 'jellyfin',
                                            operation: 'getItems',
                                            params: {
                                                libraryName: name,
                                                libraryId: library.id,
                                                startIndex,
                                            },
                                        }
                                    );
                                const dedupKey = this.deduplicator.generateKey(
                                    'page',
                                    type,
                                    library.id,
                                    startIndex,
                                    this.server.name
                                );
                                batchPromises.push(
                                    this.deduplicator.deduplicate(dedupKey, fetchPage)
                                );
                            }

                            // Keep the pages that did arrive when one of them fails
                            const batchResults = await Promise.allSettled(batchPromises);
                            /** @type {any} */
                            let pageError = null;
                            batchResults.forEach(result => {
                                if (result.status === 'rejected') {
                                    pageError = result.reason;
                                } else if (result.value?.Items) {
                                    libraryItems.push(...result.value.Items.map(forList));
                                }
                            });
                            if (pageError) {
                                const message = pageError?.message || String(pageError);
                                logger.error(
                                    `[JellyfinSource:${this.server.name}] Library "${name}" is incomplete (${libraryItems.length}/${totalItems} items):`,
                                    { error: message, type }
                                );
                                this.fetchErrors.push({ type, message: `${name}: ${message}` });
                                break;
                            }

                            if (this.isDebug) {
                                logger.debug(
                                    `[JellyfinSource:${this.server.name}] Library "${name}" fetched batch ${batch / maxParallel + 1}, total: ${libraryItems.length}/${totalItems}`
                                );
                            }
                        }
                    }

                    if (this.isDebug) {
                        logger.debug(
                            `[JellyfinSource:${this.server.name}] Library "${name}" completed: ${libraryItems.length} items`
                        );
                    }

                    libraryItems.forEach(item => libraryOf.set(item.Id, name));
                    return libraryItems;
                } catch (libraryError) {
                    logger.error(
                        `[JellyfinSource:${this.server.name}] Failed to fetch from library "${name}":`,
                        {
                            error: libraryError.message,
                            type,
                        }
                    );
                    this.fetchErrors.push({ type, message: `${name}: ${libraryError.message}` });
                    return [];
                }
            });

            // Wait for all libraries to complete
            const libraryResults = await Promise.all(libraryPromises);
            allItems = libraryResults.flat();
            rememberTitles(this.listed, allItems, type);

            const chosen = await this.chosen;
            if (chosen) {
                allItems = allItems.filter(item => chosen.ids.has(String(item.Id)));
                for (const { kind, name } of chosen.missing) {
                    logger.warn(
                        `[JellyfinSource:${this.server.name}] Chosen ${kind} "${name}" not found.`
                    );
                    this.missingLibraries.push({ type, name, kind });
                }
                for (const error of chosen.errors) {
                    this.fetchErrors.push({ type, message: error.message });
                }
            }

            if (this.isDebug) {
                logger.debug(
                    `[JellyfinSource:${this.server.name}] Found ${allItems.length} total items in specified libraries.`
                );
                if (allItems.length === 0) {
                    logger.debug(
                        `[JellyfinSource:${this.server.name}] No items returned. Check that library names exist and contain ${
                            type === 'movie' ? 'Movie' : 'Series'
                        } items. Names: ${libraryNames.join(', ')}`
                    );
                } else if (allItems.length > 0) {
                    // Log sample item to debug genre/metadata issues
                    const sample = allItems[0];
                    logger.debug(`[JellyfinSource:${this.server.name}] Sample item metadata:`, {
                        name: sample.Name,
                        hasGenres: !!sample.Genres,
                        genresArray: Array.isArray(sample.Genres),
                        genresCount: sample.Genres?.length || 0,
                        genres: sample.Genres || 'NO GENRES FIELD',
                        year: sample.ProductionYear || sample.PremiereDate || 'no year',
                        rating: sample.OfficialRating || 'no rating',
                        availableFields: Object.keys(sample).slice(0, 20),
                    });
                    // If genreFilter is set but no genres, log warning
                    if (
                        this.server.genreFilter &&
                        this.server.genreFilter.trim() !== '' &&
                        (!sample.Genres ||
                            !Array.isArray(sample.Genres) ||
                            sample.Genres.length === 0)
                    ) {
                        logger.warn(
                            `[JellyfinSource:${this.server.name}] ⚠️  GENRE FILTER MISMATCH: genreFilter is set to "${this.server.genreFilter}" but sample item has no genres. This will filter out ALL items!`
                        );
                        logger.warn(
                            `[JellyfinSource:${this.server.name}] 💡 Solution: Either remove genreFilter from config, or ensure Jellyfin items have genre metadata.`
                        );
                    }
                }
            }

            const isWantedGenre = genreMatcher(this.server.genreFilter);
            const isAllowedRating = ratingMatcher(
                this.server.ratingFilter,
                this.server.includeUnrated
            );

            // First stage: Year and Genre filters (apply early for performance)
            let filteredItems = allItems.filter(item => {
                // Release Years filter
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
                        let year = undefined;
                        if (item.ProductionYear != null) {
                            const y = Number(item.ProductionYear);
                            year = Number.isFinite(y) ? y : undefined;
                        }
                        if (year == null && item.PremiereDate) {
                            const d = new Date(item.PremiereDate);
                            if (!Number.isNaN(d.getTime())) year = d.getFullYear();
                        }
                        if (year == null && item.DateCreated) {
                            const d = new Date(item.DateCreated);
                            if (!Number.isNaN(d.getTime())) year = d.getFullYear();
                        }
                        if (year == null || !allow(year)) return false;
                    }
                }

                // Genre filter if configured
                if (isWantedGenre) {
                    if (!item.Genres || !Array.isArray(item.Genres) || item.Genres.length === 0) {
                        if (this.isDebug) {
                            logger.debug(
                                `[JellyfinSource:${this.server.name}] Filtered out "${item.Name}" - No genres available when genre filter "${this.server.genreFilter}" is set`
                            );
                        }
                        return false;
                    }

                    if (!item.Genres.some(isWantedGenre)) {
                        if (this.isDebug) {
                            logger.debug(
                                `[JellyfinSource:${this.server.name}] Filtered out "${item.Name}" - Genres [${item.Genres.join(', ')}] don't match filter "${this.server.genreFilter}"`
                            );
                        }
                        return false;
                    }
                }

                return true;
            });

            // Next stage: rating/quality/RT filters
            filteredItems = filteredItems.filter(item => {
                // Rotten Tomatoes minimum score (a percentage). Jellyfin keeps that score in
                // CriticRating; CommunityRating (0-10) stands in for it when there is none.
                if (this.rtMinScore > 0) {
                    const score = item.CriticRating || (item.CommunityRating || 0) * 10;
                    if (score && score < this.rtMinScore) {
                        if (this.isDebug) {
                            logger.debug(
                                `[JellyfinSource:${this.server.name}] Filtered out "${item.Name}" - score ${score} below threshold ${this.rtMinScore}`
                            );
                        }
                        return false;
                    }
                }

                // genre already applied above

                // Apply quality filter if configured
                if (this.server.qualityFilter && this.server.qualityFilter.trim() !== '') {
                    // Jellyfin Series items rarely contain stream info; skip quality filter for shows
                    if (type === 'show') {
                        return true;
                    }
                    const qualityList = this.server.qualityFilter.split(',').map(q => q.trim());

                    // Get quality information from media sources
                    let itemQuality = null;
                    if (item.MediaSources && Array.isArray(item.MediaSources)) {
                        for (const source of item.MediaSources) {
                            if (source.MediaStreams && Array.isArray(source.MediaStreams)) {
                                const videoStream = source.MediaStreams.find(
                                    stream => stream.Type === 'Video'
                                );
                                if (videoStream && videoStream.Height) {
                                    itemQuality = qualityFromSize(
                                        videoStream.Width,
                                        videoStream.Height
                                    );
                                    break; // Use first video stream found
                                }
                            }
                        }
                    }

                    if (!itemQuality || !qualityList.includes(itemQuality)) {
                        if (this.isDebug) {
                            logger.debug(
                                `[JellyfinSource:${this.server.name}] Filtered out "${item.Name}" - Quality "${itemQuality || 'unknown'}" not in filter list: ${qualityList.join(', ')}`
                            );
                        }
                        return false;
                    }
                }

                // Apply server-specific rating filters if configured
                // Support both new simple ratingFilter (string) and legacy ratingFilters (object)
                const legacyFilters = this.server.ratingFilters;

                if (isAllowedRating && !isAllowedRating(item.OfficialRating)) {
                    if (this.isDebug) {
                        logger.debug(
                            `[JellyfinSource:${this.server.name}] Filtered out "${item.Name}" - OfficialRating "${item.OfficialRating || 'none'}" not in allowed list: ${this.server.ratingFilter}`
                        );
                    }
                    return false;
                }

                // Handle legacy rating filters object (backward compatibility)
                if (legacyFilters) {
                    const filters = legacyFilters;

                    if (this.isDebug) {
                        logger.debug(
                            `[JellyfinSource:${this.server.name}] Applying legacy rating filters for "${item.Name}": ${JSON.stringify(filters)}`
                        );
                    }

                    // Community rating filter (0-10 scale)
                    if (filters.minCommunityRating && item.CommunityRating) {
                        if (item.CommunityRating < filters.minCommunityRating) {
                            if (this.isDebug) {
                                logger.debug(
                                    `[JellyfinSource:${this.server.name}] Filtered out "${item.Name}" - CommunityRating ${item.CommunityRating} below ${filters.minCommunityRating}`
                                );
                            }
                            return false;
                        }
                    }

                    // Official rating filter (MPAA ratings)
                    if (filters.allowedOfficialRatings?.length) {
                        const passes = item.OfficialRating
                            ? filters.allowedOfficialRatings.includes(item.OfficialRating)
                            : this.server.includeUnrated !== false;
                        if (!passes) {
                            if (this.isDebug) {
                                logger.debug(
                                    `[JellyfinSource:${this.server.name}] Filtered out "${item.Name}" - OfficialRating "${item.OfficialRating}" not in allowed list: ${filters.allowedOfficialRatings.join(', ')}`
                                );
                            }
                            return false;
                        }
                    }

                    // User rating filter (personal rating)
                    if (filters.minUserRating && item.UserData?.Rating) {
                        if (item.UserData.Rating < filters.minUserRating) {
                            if (this.isDebug) {
                                logger.debug(
                                    `[JellyfinSource:${this.server.name}] Filtered out "${item.Name}" - UserRating ${item.UserData.Rating} below ${filters.minUserRating}`
                                );
                            }
                            return false;
                        }
                    }
                } else if (this.isDebug) {
                    logger.debug(
                        `[JellyfinSource:${this.server.name}] No rating filters configured for server`
                    );
                }

                return true;
            });

            // Log genre filter results if applied
            if (this.server.genreFilter && this.server.genreFilter.trim() !== '') {
                if (this.isDebug) {
                    logger.debug(
                        `[JellyfinSource:${this.server.name}] Genre filter (${this.server.genreFilter}): ${filteredItems.length} items.`
                    );
                }
            }

            // Log quality filter results if applied
            if (this.server.qualityFilter && this.server.qualityFilter.trim() !== '') {
                if (this.isDebug) {
                    logger.debug(
                        `[JellyfinSource:${this.server.name}] Quality filter (${this.server.qualityFilter}): ${filteredItems.length} items.`
                    );
                }
            }

            // Recently added filter
            if (this.server.recentlyAddedOnly && this.server.recentlyAddedDays) {
                const daysAgo = Date.now() - this.server.recentlyAddedDays * 24 * 60 * 60 * 1000;
                filteredItems = filteredItems.filter(item => {
                    if (!item.DateCreated) return false;
                    const addedDate = new Date(item.DateCreated);
                    return addedDate.getTime() >= daysAgo;
                });
                if (this.isDebug) {
                    logger.debug(
                        `[JellyfinSource:${this.server.name}] Recently added filter (${this.server.recentlyAddedDays} days): ${filteredItems.length} items.`
                    );
                }
            }

            // Year filter already applied above

            if (this.isDebug) {
                logger.debug(
                    `[JellyfinSource:${this.server.name}] After filtering: ${filteredItems.length} items remaining.`
                );
            }

            // If we ended up with zero after filters, emit a helpful debug line
            if (filteredItems.length === 0 && allItems.length > 0) {
                logger.warn(
                    `[JellyfinSource:${this.server.name}] ⚠️  ALL ${allItems.length} ITEMS FILTERED OUT! No media will be shown.`
                );
                logger.warn(`[JellyfinSource:${this.server.name}] Active filters:`);
                if (this.server.genreFilter) {
                    logger.warn(`  - genreFilter: "${this.server.genreFilter}"`);
                }
                if (this.server.yearFilter) {
                    logger.warn(`  - yearFilter: "${this.server.yearFilter}"`);
                }
                if (this.server.qualityFilter) {
                    logger.warn(`  - qualityFilter: "${this.server.qualityFilter}"`);
                }
                if (this.server.ratingFilter?.length) {
                    logger.warn(`  - ratingFilter: ${JSON.stringify(this.server.ratingFilter)}`);
                }
                if (this.server.ratingFilters) {
                    logger.warn(`  - ratingFilters: ${JSON.stringify(this.server.ratingFilters)}`);
                }
                if (this.rtMinScore > 0) {
                    logger.warn(`  - rtMinScore: ${this.rtMinScore}`);
                }
                if (this.server.recentlyAddedOnly) {
                    logger.warn(`  - recentlyAddedOnly: ${this.server.recentlyAddedDays} days`);
                }
                logger.warn(
                    `[JellyfinSource:${this.server.name}] 💡 Solution: Remove or adjust filters in config.json for this server.`
                );
            }

            // Without a poster there is nothing to show, as with Plex. ImageTags names the
            // pictures of a title.
            filteredItems = filteredItems.filter(item => !item.ImageTags || item.ImageTags.Primary);

            this.available[type] = filteredItems.length;

            // Shuffle and limit to requested count (apply cap AFTER filtering)
            const selectedItems = this.shuffleArray([...filteredItems]).slice(0, count);

            // Process items
            const processedItems = await this.withDetails(
                client,
                type,
                selectedItems,
                async item => {
                    const processed = await this.processJellyfinItem(item, this.server, client);
                    if (processed) processed.library = libraryOf.get(item.Id) || null;
                    return processed;
                }
            );

            if (this.collections && selectedItems.length > 0) {
                await within(this.collections.done, COLLECTIONS_WAIT_MS);
                processedItems.forEach((processed, i) => {
                    const own = this.collections?.names.get(String(selectedItems[i].Id));
                    if (processed && own) processed.collections = own;
                });
            }

            // Filter out null results
            const validItems = processedItems.filter(item => item !== null);
            const lost = processedItems.length - validItems.length;
            if (lost > 0) {
                this.fetchErrors.push({
                    type,
                    message: `${lost} of the titles were unreadable`,
                    minor: lost * 10 <= processedItems.length,
                });
            }

            // Update metrics
            const [seconds, nanoseconds] = process.hrtime(startTime);
            const processingTime = seconds * 1000 + nanoseconds / 1000000; // Convert to milliseconds
            this.metrics.averageProcessingTime =
                (this.metrics.averageProcessingTime + processingTime) / 2;
            this.metrics.itemsProcessed += allItems.length;
            this.metrics.itemsFiltered += validItems.length;

            // Mark successful fetch time for admin UI
            this.lastFetch = Date.now();

            if (this.isDebug) {
                logger.info(`[JellyfinSource:${this.server.name}] Processing completed`, {
                    requestTime: `${processingTime.toFixed(2)}ms`,
                    itemsFound: allItems.length,
                    itemsProcessed: validItems.length,
                    metrics: this.getMetrics(),
                });
            }

            return validItems;
        } catch (error) {
            this.metrics.errorCount++;
            logSourceError(logger, {
                source: `jellyfin:${this.server.name}`,
                operation: 'fetchMedia',
                error,
                metadata: {
                    ...metadataExtractors.fetchMedia({ libraryNames, type, count }),
                    serverUrl: this.server.url,
                    userId: this.server.userId ? '***' : undefined,
                },
            });
            throw error;
        }
    }

    /**
     * Asks everything about these titles, and does something with each. Only a few hundred are in
     * memory at a time. A title whose details do not come goes on with what the list told.
     * @param {any} client
     * @param {string} type
     * @param {any[]} items - As forList made them
     * @param {(item: any) => Promise<any>} use
     * @returns {Promise<any[]>} What `use` made of each, in the same order
     */
    async withDetails(client, type, items, use) {
        const results = new Array(items.length);
        let next = 0;
        let missed = 0;
        let problem = '';
        const work = async () => {
            while (next < items.length) {
                const start = next;
                next += DETAILS_AT_ONCE;
                const some = items.slice(start, start + DETAILS_AT_ONCE);
                let known = new Map();
                try {
                    const page = await executeWithRetry(
                        async () =>
                            checkedPage(
                                await client.getItems({
                                    ids: some.map(item => item.Id),
                                    recursive: true,
                                    fields: ITEM_FIELDS,
                                    limit: some.length,
                                })
                            ),
                        {
                            source: 'jellyfin',
                            operation: 'getItems',
                            params: { type, details: true },
                        }
                    );
                    known = new Map(page.Items.map(item => [item.Id, item]));
                } catch (error) {
                    problem = error.message;
                }
                await Promise.all(
                    some.map(async (item, i) => {
                        if (!known.has(item.Id)) missed++;
                        results[start + i] = await use(known.get(item.Id) || item);
                    })
                );
            }
        };
        await Promise.all(Array.from({ length: DETAILS_PARALLEL }, work));
        if (missed) {
            const message = `${missed} titles without details${problem && `: ${problem}`}`;
            logger.warn(`[JellyfinSource:${this.server.name}] ${message}`);
            this.fetchErrors.push({ type, message, minor: missed * 10 <= items.length });
        }
        return results;
    }

    /**
     * Get server information for diagnostics
     * @returns {Promise<object>} Server information
     */
    async getServerInfo() {
        try {
            const client = await executeWithRetry(() => this.getJellyfinClient(this.server), {
                source: 'jellyfin',
                operation: 'getJellyfinClient',
                params: { serverName: this.server.name },
            });
            const info = await client.testConnection();

            return {
                name: this.server.name,
                type: 'jellyfin',
                version: info.version || 'Unknown',
                serverName: info.serverName || 'Unknown',
                id: info.id || 'Unknown',
                metrics: this.getMetrics(),
            };
        } catch (error) {
            logSourceError(logger, {
                source: `jellyfin:${this.server.name}`,
                operation: 'getServerInfo',
                error,
                metadata: metadataExtractors.connection(this.server),
            });
            throw error;
        }
    }
}

module.exports = JellyfinSource;
module.exports.ITEM_FIELDS = ITEM_FIELDS;
