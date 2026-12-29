/**
 * Plex HTTP client utility for rating operations
 * Provides methods to fetch ratings and counts from Plex servers
 */
const logger = require('./logger');
const { listLibrary } = require('./plex-listing');
const { libraryInUse } = require('../lib/source-utils');

class PlexHttpClient {
    constructor(plexClient, serverConfig, isDebug = false) {
        this.plex = plexClient;
        this.serverConfig = serverConfig;
        this.isDebug = isDebug;
    }

    /**
     * Get all unique content ratings of the libraries in use
     * @returns {Promise<string[]>} Array of unique content ratings
     */
    async getRatings() {
        return (await this.getRatingsWithCounts()).map(({ rating }) => rating).sort();
    }

    /**
     * Get all unique content ratings with the number of films and series that have them, in the
     * libraries that are chosen for this server (all when none are chosen).
     * @param {() => void} [onPartial] - Called when only a part of the libraries could be read
     * @returns {Promise<Array<{rating: string, count: number}>>} Array of ratings with counts.
     *   Rejects when nothing could be read: that is not the same as no ratings
     */
    async getRatingsWithCounts(onPartial = () => {}) {
        try {
            const ratingCounts = new Map();
            let failure = null;
            const isInUse = libraryInUse(this.serverConfig);
            const response = await this.plex.query('/library/sections');
            const libraries = (response?.MediaContainer?.Directory || []).filter(
                library => ['movie', 'show'].includes(library.type) && isInUse(library.title)
            );

            for (const library of libraries) {
                try {
                    const items = await listLibrary(this.plex, library.key);
                    for (const item of items) {
                        const rating = item.contentRating?.trim();
                        if (rating) ratingCounts.set(rating, (ratingCounts.get(rating) || 0) + 1);
                    }
                    if (this.isDebug) {
                        logger.debug(
                            `[PlexHttpClient:${this.serverConfig.name}] Processed ${items.length} items from library "${library.title}"`
                        );
                    }
                } catch (libraryError) {
                    failure = libraryError;
                    logger.warn(
                        `[PlexHttpClient:${this.serverConfig.name}] Failed to fetch library ${library.title}: ${libraryError.message}`
                    );
                }
            }

            if (failure && !ratingCounts.size) throw failure;
            if (failure) onPartial();
            return Array.from(ratingCounts.entries())
                .map(([rating, count]) => ({ rating, count }))
                .sort((a, b) => a.rating.localeCompare(b.rating));
        } catch (error) {
            logger.error(
                `[PlexHttpClient:${this.serverConfig.name}] Error fetching ratings with counts: ${error.message}`
            );
            throw error;
        }
    }
}

module.exports = PlexHttpClient;
