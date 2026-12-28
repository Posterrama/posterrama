// @ts-nocheck - TODO: Fix remaining LRUCache type issues (Week 1)
const crypto = require('crypto');
const path = require('path');
const { DATA_DIR } = require('../config/paths');
const fs = require('fs').promises;
const { LRUCache } = require('lru-cache');
const ErrorLogger = require('./errorLogger');

/**
 * @typedef {Object} CacheEntry
 * @property {any} value - The cached value
 * @property {number} timestamp - Creation timestamp
 * @property {number} ttl - Time to live in milliseconds
 * @property {number} [sizeBytes] - Size in bytes
 * @property {number} [accessCount] - Number of times accessed
 * @property {number} [lastAccessed] - Last access timestamp
 */

// Logger will be passed in during initialization to avoid circular dependencies
let logger = {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
};

// Metrics will be injected during initialization to avoid circular dependencies
let metrics = null;

/**
 * In-memory cache with TTL and storage capabilities
 * Phase 4: LRU-based caching with smart eviction (Q2 2026 optimization)
 */
class CacheManager {
    constructor(options = {}) {
        // L1: Hot tier - LRU cache with automatic eviction
        this.l1Cache = new LRUCache({
            max: options.l1MaxSize || 100,
            maxSize: options.maxTotalMemoryBytes || 100 * 1024 * 1024,
            /**
             * @param {CacheEntry | any} entry
             * @returns {number}
             */
            sizeCalculation: entry => {
                const cacheEntry = /** @type {CacheEntry} */ (entry);
                return cacheEntry?.sizeBytes || this.calculateEntrySize(cacheEntry?.value || entry);
            },
            ttl: options.defaultTTL || 300000, // 5 minutes
            updateAgeOnGet: true, // LRU behavior
            updateAgeOnHas: false,
            allowStale: false,
            // Called for every entry that leaves L1, also when the LRU evicts or expires it
            dispose: (entry, key, reason) => {
                if (this._movingTier) return;
                this.releaseMemory(entry);
                if (reason === 'evict' || reason === 'expire') this.clearTimer(key);
            },
        });
        this._movingTier = false;

        // L2: Warm tier - moderately accessed, in-memory
        /** @type {Map<string, CacheEntry>} */
        this.l2Cache = new Map();
        // L3: Cold tier - rarely accessed, disk-backed
        /** @type {Map<string, CacheEntry>} */
        this.l3Cache = new Map();

        // Legacy cache reference (points to L1 for backward compatibility)
        this.cache = this.l1Cache;

        this.timers = new Map();
        this.stats = {
            hits: 0,
            misses: 0,
            sets: 0,
            deletes: 0,
            errors: 0,
            lastReset: Date.now(),
            // Tiered cache stats
            l1Hits: 0,
            l2Hits: 0,
            l3Hits: 0,
            promotions: 0,
            demotions: 0,
        };
        this.config = {
            defaultTTL: options.defaultTTL || 300000, // 5 minutes default
            maxSize: options.maxSize || 500, // Max cache entries (increased from 100)
            persistPath: options.persistPath || path.join(DATA_DIR, 'cache'),
            enablePersistence: options.enablePersistence || false,
            enableCompression: options.enableCompression || false,
            // Tiered cache configuration
            enableTiering: options.enableTiering || false,
            l1MaxSize: options.l1MaxSize || 100, // Hot tier: 100 entries
            l2MaxSize: options.l2MaxSize || 300, // Warm tier: 300 entries
            l3MaxSize: options.l3MaxSize || 500, // Cold tier: 500 entries
            promotionThreshold: options.promotionThreshold || 3, // Promote after N accesses
            demotionAge: options.demotionAge || 10 * 60 * 1000, // Demote after 10 minutes
            // Memory limits (Issue #4 fix)
            maxEntrySizeBytes: options.maxEntrySizeBytes || 10 * 1024 * 1024, // 10MB per entry
            maxTotalMemoryBytes: options.maxTotalMemoryBytes || 100 * 1024 * 1024, // 100MB total
            enableMemoryMonitoring: options.enableMemoryMonitoring !== false,
        };

        // Memory tracking (Issue #4 fix)
        this.memoryUsage = {
            totalBytes: 0,
            largestEntry: 0,
            entriesRejected: 0,
        };

        // Start periodic cleanup
        this.startPeriodicCleanup();

        // Start periodic tier management (if tiering enabled)
        if (this.config.enableTiering) {
            this.startTierManagement();
        }

        // Start memory monitoring (Issue #4 fix)
        if (this.config.enableMemoryMonitoring) {
            this.startMemoryMonitoring();
        }

        logger.debug('Cache manager initialized', {
            defaultTTL: this.config.defaultTTL,
            maxSize: this.config.maxSize,
            persistPath: this.config.persistPath,
            enablePersistence: this.config.enablePersistence,
            enableCompression: this.config.enableCompression,
            enableTiering: this.config.enableTiering,
            maxEntrySizeMB: Math.round(this.config.maxEntrySizeBytes / 1024 / 1024),
            maxTotalMemoryMB: Math.round(this.config.maxTotalMemoryBytes / 1024 / 1024),
        });
    }

    /**
     * Start periodic cleanup of expired entries
     */
    startPeriodicCleanup() {
        // Run cleanup every 5 minutes
        this.cleanupInterval = setInterval(
            () => {
                this.cleanupExpired();
            },
            5 * 60 * 1000
        );

        // Initial cleanup after 30 seconds
        setTimeout(() => {
            this.cleanupExpired();
        }, 30000);
    }

    /**
     * Stop periodic cleanup
     */
    stopPeriodicCleanup() {
        if (this.cleanupInterval) {
            clearInterval(this.cleanupInterval);
            this.cleanupInterval = null;
        }
    }

    /**
     * Cleanup all resources
     */
    cleanup() {
        this.stopPeriodicCleanup();

        // Stop memory monitoring (Issue #4 fix)
        if (this.memoryMonitorInterval) {
            this.stopMemoryMonitoring();
        }

        // Clear all timers
        for (const [, timer] of this.timers) {
            clearTimeout(timer);
        }
        this.timers.clear();

        // Clear cache and reset memory tracking (Issue #4 fix)
        this.cache.clear();
        this.memoryUsage.totalBytes = 0;

        // Clear tiered caches
        if (this.config.enableTiering) {
            this.l2Cache.clear();
            this.l3Cache.clear();
            this.stopTierManagement();
        }

        logger.debug('Cache manager cleaned up');
    }

    /**
     * Cleanup expired entries manually
     */
    cleanupExpired() {
        let expired = 0;
        const now = Date.now();

        // Cleanup all tiers
        const tiers = this.config.enableTiering
            ? [this.l1Cache, this.l2Cache, this.l3Cache]
            : [this.cache];

        for (const tier of tiers) {
            for (const [key, entry] of tier.entries()) {
                if (now >= entry.expiresAt) {
                    this.delete(key);
                    expired++;
                }
            }
        }

        if (expired > 0) {
            logger.info(`Cache cleanup: removed ${expired} expired entries`);
        }

        return expired;
    }

    /**
     * Start periodic tier management (promotion/demotion)
     */
    startTierManagement() {
        // Run tier management every 2 minutes
        this.tierInterval = setInterval(
            () => {
                this.manageTiers();
            },
            2 * 60 * 1000
        );

        logger.debug('Tier management started');
    }

    /**
     * Stop periodic tier management
     */
    stopTierManagement() {
        if (this.tierInterval) {
            clearInterval(this.tierInterval);
            this.tierInterval = null;
        }
    }

    /**
     * Manage cache tiers: promote hot entries, demote cold entries
     */
    manageTiers() {
        if (!this.config.enableTiering) return;

        const now = Date.now();
        let promoted = 0;
        let demoted = 0;

        // Promote L2 → L1 (frequently accessed entries)
        for (const [key, entry] of this.l2Cache.entries()) {
            if ((entry.accessCount || 0) >= this.config.promotionThreshold) {
                if (this.l1Cache.size < this.config.l1MaxSize) {
                    // @ts-ignore - LRUCache accepts CacheEntry values
                    this.l1Cache.set(key, entry);
                    this.l2Cache.delete(key);
                    this.stats.promotions++;
                    promoted++;
                    logger.debug('Promoted L2 → L1', { key, accessCount: entry.accessCount });
                }
            }
        }

        // Promote L3 → L2 (warming up)
        for (const [key, entry] of this.l3Cache.entries()) {
            if ((entry.accessCount || 0) >= this.config.promotionThreshold) {
                if (this.l2Cache.size < this.config.l2MaxSize) {
                    this.l2Cache.set(key, entry);
                    this.l3Cache.delete(key);
                    this.stats.promotions++;
                    promoted++;
                    logger.debug('Promoted L3 → L2', { key, accessCount: entry.accessCount });
                }
            }
        }

        // Demote L1 → L2 (cooling down)
        // @ts-ignore - LRUCache.entries() returns CacheEntry values
        for (const [key, entry] of this.l1Cache.entries()) {
            const age = now - (entry.lastAccessed || 0);
            if (
                age > this.config.demotionAge &&
                (entry.accessCount || 0) < this.config.promotionThreshold
            ) {
                if (this.l2Cache.size < this.config.l2MaxSize) {
                    entry.accessCount = 0; // Reset access count on demotion
                    this.l2Cache.set(key, entry);
                    this._movingTier = true;
                    this.l1Cache.delete(key);
                    this._movingTier = false;
                    this.stats.demotions++;
                    demoted++;
                    logger.debug('Demoted L1 → L2', { key, age });
                }
            }
        }

        // Demote L2 → L3 (going cold)
        for (const [key, entry] of this.l2Cache.entries()) {
            const age = now - (entry.lastAccessed || 0);
            if (
                age > this.config.demotionAge &&
                (entry.accessCount || 0) < this.config.promotionThreshold
            ) {
                if (this.l3Cache.size < this.config.l3MaxSize) {
                    entry.accessCount = 0; // Reset access count on demotion
                    this.l3Cache.set(key, entry);
                    this.l2Cache.delete(key);
                    this.stats.demotions++;
                    demoted++;
                    logger.debug('Demoted L2 → L3', { key, age });
                }
            }
        }

        if (promoted > 0 || demoted > 0) {
            logger.info('Tier management complete', {
                promoted,
                demoted,
                l1Size: this.l1Cache.size,
                l2Size: this.l2Cache.size,
                l3Size: this.l3Cache.size,
            });
        }
    }

    /**
     * Subtract an entry that left the cache from the memory total
     */
    releaseMemory(entry) {
        const size = entry?.sizeBytes || 0;
        this.memoryUsage.totalBytes = Math.max(0, this.memoryUsage.totalBytes - size);
    }

    /**
     * Cancel the expiry timer of a key
     */
    clearTimer(key) {
        clearTimeout(this.timers.get(key));
        this.timers.delete(key);
    }

    /**
     * Remove a key from the L2 and L3 tiers
     */
    deleteFromLowerTiers(key) {
        let deleted = false;
        for (const tier of [this.l2Cache, this.l3Cache]) {
            if (!tier.has(key)) continue;
            this.releaseMemory(tier.get(key));
            tier.delete(key);
            deleted = true;
        }
        return deleted;
    }

    /**
     * Generate ETag for cache validation
     */
    generateETag(data) {
        const hash = crypto.createHash('md5');
        hash.update(typeof data === 'string' ? data : JSON.stringify(data));
        return `"${hash.digest('hex')}"`;
    }

    /**
     * Calculate entry size in bytes (Issue #4 fix)
     */
    calculateEntrySize(value) {
        try {
            const serialized = JSON.stringify(value);
            return Buffer.byteLength(serialized, 'utf8');
        } catch (e) {
            // Estimation fallback for circular references
            return 1024; // 1KB default estimate
        }
    }

    /**
     * Check if entry can be stored without exceeding limits (Issue #4 fix)
     */
    canStoreEntry(key, value) {
        const entrySize = this.calculateEntrySize(value);

        // Check individual entry size
        if (entrySize > this.config.maxEntrySizeBytes) {
            logger.warn('Cache entry too large', {
                key,
                size: entrySize,
                maxSize: this.config.maxEntrySizeBytes,
                sizeMB: Math.round((entrySize / 1024 / 1024) * 100) / 100,
            });
            this.memoryUsage.entriesRejected++;
            return false;
        }

        // Check total memory limit
        const existingEntry = this.cache.get(key);
        const existingSize = existingEntry?.sizeBytes || 0;
        const netIncrease = entrySize - existingSize;

        if (this.memoryUsage.totalBytes + netIncrease > this.config.maxTotalMemoryBytes) {
            logger.debug('Cache memory limit reached, attempting eviction', {
                current: this.memoryUsage.totalBytes,
                needed: netIncrease,
                limit: this.config.maxTotalMemoryBytes,
            });

            // Try to free memory with aggressive eviction
            const targetFree = netIncrease * 1.2; // Free 20% more than needed
            let freedBytes = 0;

            while (
                this.cache.size > 0 &&
                freedBytes < targetFree &&
                this.memoryUsage.totalBytes + netIncrease > this.config.maxTotalMemoryBytes
            ) {
                const beforeSize = this.memoryUsage.totalBytes;
                this.evictLRU();
                freedBytes += beforeSize - this.memoryUsage.totalBytes;
            }

            // Check again after eviction
            if (this.memoryUsage.totalBytes + netIncrease > this.config.maxTotalMemoryBytes) {
                logger.warn('Cannot store entry even after eviction', {
                    key,
                    size: entrySize,
                    available: this.config.maxTotalMemoryBytes - this.memoryUsage.totalBytes,
                });
                this.memoryUsage.entriesRejected++;
                return false;
            }
        }

        return true;
    }

    /**
     * Start memory monitoring (Issue #4 fix)
     */
    startMemoryMonitoring() {
        // Run monitoring every minute
        this.memoryMonitorInterval = setInterval(() => {
            const memoryPercent =
                (this.memoryUsage.totalBytes / this.config.maxTotalMemoryBytes) * 100;

            if (memoryPercent > 90) {
                logger.warn('Cache memory usage critical', {
                    usage: `${Math.round(memoryPercent)}%`,
                    totalBytes: this.memoryUsage.totalBytes,
                    totalMB: Math.round((this.memoryUsage.totalBytes / 1024 / 1024) * 100) / 100,
                    maxBytes: this.config.maxTotalMemoryBytes,
                    maxMB: Math.round((this.config.maxTotalMemoryBytes / 1024 / 1024) * 100) / 100,
                    entries: this.cache.size,
                });

                // Aggressive cleanup
                this.cleanupExpired();

                // Force eviction if still critical
                if (this.memoryUsage.totalBytes / this.config.maxTotalMemoryBytes > 0.9) {
                    const toEvict = Math.ceil(this.cache.size * 0.2); // Evict 20%
                    logger.info('Force evicting entries due to memory pressure', { toEvict });
                    for (let i = 0; i < toEvict && this.cache.size > 0; i++) {
                        this.evictLRU();
                    }
                }
            }
        }, 60000); // Check every minute

        logger.debug('Memory monitoring started');
    }

    /**
     * Stop memory monitoring (Issue #4 fix)
     */
    stopMemoryMonitoring() {
        if (this.memoryMonitorInterval) {
            clearInterval(this.memoryMonitorInterval);
            this.memoryMonitorInterval = null;
        }
    }

    /**
     * Evict least recently used entry
     * Uses sort-based LRU for O(n log n) eviction
     */
    evictLRU() {
        if (this.cache.size === 0) return;

        // Find least recently used entry
        let lruKey = null;
        let oldestAccess = Infinity;

        for (const [key, entry] of this.cache.entries()) {
            if (entry.lastAccessed < oldestAccess) {
                oldestAccess = entry.lastAccessed;
                lruKey = key;
            }
        }

        if (lruKey) {
            this.delete(lruKey);
            logger.debug('LRU eviction: removed least recently used entry', {
                key: lruKey,
                lastAccessed: new Date(oldestAccess).toISOString(),
                cacheSize: this.cache.size,
            });
        }
    }

    /**
     * Set cache entry with optional TTL
     * Uses LRU-cache for L1 tier with automatic eviction
     */
    set(key, value, ttl) {
        try {
            // Check memory limits before storing (Issue #4 fix)
            if (!this.canStoreEntry(key, value)) {
                this.stats.errors++;
                return null;
            }

            this.stats.sets++;

            const entrySize = this.calculateEntrySize(value);

            // An older copy in L1 is released by the LRU cache itself
            this.deleteFromLowerTiers(key);

            const ttlMs = typeof ttl === 'number' ? ttl : this.config.defaultTTL;
            const expiresAt = Date.now() + ttlMs;
            const etag = this.generateETag(value);
            const now = Date.now();

            const entry = {
                value,
                etag,
                createdAt: now,
                expiresAt,
                accessCount: 0,
                lastAccessed: now, // Will be updated on first get()
                sizeBytes: entrySize, // Track size (Issue #4 fix)
            };

            // LRU cache handles eviction automatically when maxSize is reached
            this.cache.set(key, entry, { ttl: ttlMs > 0 ? ttlMs : undefined });
            if (this.cache.peek(key) === entry) this.memoryUsage.totalBytes += entrySize;
            this.memoryUsage.largestEntry = Math.max(this.memoryUsage.largestEntry, entrySize);

            // Manual timer for backward compatibility (LRU has built-in TTL)
            if (ttlMs > 0 && this.timers) {
                // Clear existing timer if updating
                this.clearTimer(key);
                const timer = setTimeout(() => {
                    this.delete(key);
                    logger.debug('Cache entry expired', { key });
                }, ttlMs);
                this.timers.set(key, timer);
            } else if (ttlMs <= 0) {
                // Immediate expiration
                this.delete(key);
                return null;
            }

            logger.debug('Cache entry set', {
                key,
                ttl: ttl || this.config.defaultTTL,
                etag,
                cacheSize: this.cache.size,
                size: `${Math.round(entrySize / 1024)}KB`,
                totalMemory: `${Math.round((this.memoryUsage.totalBytes / 1024 / 1024) * 100) / 100}MB`,
            });

            // Persist if enabled
            if (this.config.enablePersistence) {
                this.persistEntry(key, entry).catch(err =>
                    logger.warn('Failed to persist cache entry', { key, error: err.message })
                );
            }

            return entry;
        } catch (error) {
            this.stats.errors++;
            // Use standardized error logging (Issue #6 fix)
            ErrorLogger.logCacheError(error, 'set', { key });
            return null;
        }
    }

    /**
     * Get cache entry
     */
    get(key) {
        try {
            let entry = null;
            let tier = null;

            // Search through tiers if tiering is enabled
            if (this.config.enableTiering) {
                if (this.l1Cache.has(key)) {
                    entry = this.l1Cache.get(key);
                    tier = 'L1';
                    this.stats.l1Hits++;
                    if (metrics) metrics.recordPrometheusCacheHit('L1');
                } else if (this.l2Cache.has(key)) {
                    entry = this.l2Cache.get(key);
                    tier = 'L2';
                    this.stats.l2Hits++;
                    if (metrics) metrics.recordPrometheusCacheHit('L2');
                } else if (this.l3Cache.has(key)) {
                    entry = this.l3Cache.get(key);
                    tier = 'L3';
                    this.stats.l3Hits++;
                    if (metrics) metrics.recordPrometheusCacheHit('L3');
                }
            } else {
                entry = this.cache.get(key);
                if (entry && metrics) metrics.recordPrometheusCacheHit('L1');
            }

            if (!entry) {
                this.stats.misses++;
                if (metrics) metrics.recordPrometheusCacheMiss();
                logger.debug('Cache miss', { key });
                return null;
            }

            // Check if expired
            if (Date.now() >= entry.expiresAt) {
                this.delete(key);
                this.stats.misses++;
                if (metrics) metrics.recordPrometheusCacheMiss();
                logger.debug('Cache entry expired on access', { key });
                return null;
            }

            // Update access statistics
            entry.accessCount++;
            entry.lastAccessed = Date.now();
            this.stats.hits++;

            logger.debug('Cache hit', {
                key,
                tier,
                accessCount: entry.accessCount,
                age: Date.now() - entry.createdAt,
            });

            return entry;
        } catch (error) {
            this.stats.errors++;
            // Use standardized error logging (Issue #6 fix)
            ErrorLogger.logCacheError(error, 'get', { key });
            return null;
        }
    }

    /**
     * Check if entry exists and is valid
     */
    has(key) {
        if (this.config.enableTiering) {
            // Check all tiers
            const entry = this.l1Cache.get(key) || this.l2Cache.get(key) || this.l3Cache.get(key);
            if (!entry) return false;
            return Date.now() < entry.expiresAt;
        }

        const entry = this.cache.get(key);
        if (!entry) return false;
        return Date.now() < entry.expiresAt;
    }

    /**
     * Delete cache entry
     */
    delete(key) {
        try {
            this.clearTimer(key);

            const deletedLower = this.deleteFromLowerTiers(key);
            const deleted = this.cache.delete(key) || deletedLower;

            if (deleted) {
                this.stats.deletes++;
                logger.debug('Cache entry deleted', { key });
            }

            return deleted;
        } catch (error) {
            this.stats.errors++;
            logger.error('Failed to delete cache entry', { key, error: error.message });
            return false;
        }
    }

    /**
     * Clear all cache entries or specific type
     */
    clear(type = null) {
        try {
            let cleared = 0;

            if (type) {
                // Clear specific type (keys that start with type:)
                const keys = [this.cache, this.l2Cache, this.l3Cache].flatMap(tier => [
                    ...tier.keys(),
                ]);
                for (const key of keys) {
                    if (key.startsWith(`${type}:`)) {
                        this.delete(key);
                        cleared++;
                    }
                }
                logger.info('Cache cleared for type', { type, cleared });
            } else {
                // Clear all timers
                for (const timer of this.timers.values()) {
                    clearTimeout(timer);
                }

                cleared = this.cache.size + this.l2Cache.size + this.l3Cache.size;
                this.cache.clear();
                this.l2Cache.clear();
                this.l3Cache.clear();
                this.timers.clear();
                this.memoryUsage.totalBytes = 0; // Reset memory tracking (Issue #4 fix)
                logger.info('Cache cleared completely', { cleared });
            }

            return cleared;
        } catch (error) {
            logger.error('Failed to clear cache', { type, error: error.message });
            return 0;
        }
    }

    /**
     * Get cache statistics
     */
    getStats() {
        const entries = Array.from(this.cache.values());
        const now = Date.now();
        const totalRequests = this.stats.hits + this.stats.misses;

        const stats = {
            // Basic stats
            size: this.cache.size,
            maxSize: this.config.maxSize,
            hitRate: totalRequests > 0 ? this.stats.hits / totalRequests : 0,

            // Request stats
            totalRequests,
            hits: this.stats.hits,
            misses: this.stats.misses,
            sets: this.stats.sets,
            deletes: this.stats.deletes,

            // Entry details
            entries: entries.map(entry => ({
                age: Math.round((now - entry.createdAt) / 1000), // seconds
                ttl: Math.max(0, Math.round((entry.expiresAt - now) / 1000)), // seconds
                accessCount: entry.accessCount,
                lastAccessed: Math.round((now - entry.lastAccessed) / 1000), // seconds ago
            })),

            // Performance metrics
            totalAccess: entries.reduce((sum, entry) => sum + entry.accessCount, 0),
            averageAccessCount:
                entries.length > 0
                    ? Math.round(
                          (entries.reduce((sum, entry) => sum + entry.accessCount, 0) /
                              entries.length) *
                              100
                      ) / 100
                    : 0,

            // Memory usage (Issue #4 fix - accurate tracking)
            memoryUsage: {
                totalBytes: this.memoryUsage.totalBytes,
                totalMB: Math.round((this.memoryUsage.totalBytes / 1024 / 1024) * 100) / 100,
                maxBytes: this.config.maxTotalMemoryBytes,
                maxMB: Math.round((this.config.maxTotalMemoryBytes / 1024 / 1024) * 100) / 100,
                percentUsed:
                    Math.round(
                        (this.memoryUsage.totalBytes / this.config.maxTotalMemoryBytes) * 10000
                    ) / 100,
                largestEntryBytes: this.memoryUsage.largestEntry,
                largestEntryKB: Math.round(this.memoryUsage.largestEntry / 1024),
                entriesRejected: this.memoryUsage.entriesRejected,
                averageEntryBytes:
                    this.cache.size > 0
                        ? Math.round(this.memoryUsage.totalBytes / this.cache.size)
                        : 0,
                averageEntryKB:
                    this.cache.size > 0
                        ? Math.round((this.memoryUsage.totalBytes / this.cache.size / 1024) * 100) /
                          100
                        : 0,
            },

            // Cleanup stats
            lastCleanup: this.stats.lastCleanup,
            cleanupCount: this.stats.cleanups,
        };

        // Add tier-specific stats if tiering is enabled
        if (this.config.enableTiering) {
            stats.tiering = {
                l1Hits: this.stats.l1Hits,
                l2Hits: this.stats.l2Hits,
                l3Hits: this.stats.l3Hits,
                promotions: this.stats.promotions,
                demotions: this.stats.demotions,
                l1Size: this.l1Cache.size,
                l2Size: this.l2Cache.size,
                l3Size: this.l3Cache.size,
                l1MaxSize: this.config.l1MaxSize,
                l2MaxSize: this.config.l2MaxSize,
                l3MaxSize: this.config.l3MaxSize,
            };
        }

        return stats;
    }

    /**
     * Get cache hit ratio as percentage
     * @returns {number} Hit ratio (0-100)
     */
    getHitRatio() {
        const total = this.stats.hits + this.stats.misses;
        return total > 0 ? (this.stats.hits / total) * 100 : 0;
    }

    /**
     * Get detailed cache statistics with performance insights
     * @returns {Object} Detailed stats including hit ratio, efficiency, and recommendations
     */
    getDetailedStats() {
        const baseStats = this.getStats();
        const hitRatio = this.getHitRatio();
        const uptime = Date.now() - this.stats.lastReset;
        const uptimeSeconds = uptime / 1000;

        return {
            ...baseStats,
            // Performance metrics
            hitRatio: {
                percentage: Math.round(hitRatio * 100) / 100,
                formatted: `${Math.round(hitRatio * 100) / 100}%`,
                rating:
                    hitRatio >= 80
                        ? 'excellent'
                        : hitRatio >= 60
                          ? 'good'
                          : hitRatio >= 40
                            ? 'fair'
                            : 'poor',
            },
            efficiency: {
                hitsPerSecond: Math.round((this.stats.hits / uptimeSeconds) * 100) / 100,
                missesPerSecond: Math.round((this.stats.misses / uptimeSeconds) * 100) / 100,
                setsPerSecond: Math.round((this.stats.sets / uptimeSeconds) * 100) / 100,
                requestsPerSecond:
                    Math.round(((this.stats.hits + this.stats.misses) / uptimeSeconds) * 100) / 100,
            },
            uptime: {
                milliseconds: uptime,
                seconds: Math.round(uptimeSeconds),
                formatted: this.formatUptime(uptime),
            },
            recommendations: this.getCacheRecommendations(),
        };
    }

    /**
     * Get cache optimization recommendations based on current metrics
     * @returns {Array<Object>} Array of recommendation objects
     */
    getCacheRecommendations() {
        const recommendations = [];
        const hitRatio = this.getHitRatio();
        const memPercent = (this.memoryUsage.totalBytes / this.config.maxTotalMemoryBytes) * 100;

        // Hit ratio recommendations
        if (hitRatio < 40) {
            recommendations.push({
                severity: 'high',
                category: 'performance',
                message: 'Low cache hit ratio (< 40%)',
                suggestion: 'Consider increasing TTL or reviewing cache key strategy',
                metric: `${Math.round(hitRatio)}%`,
            });
        } else if (hitRatio < 60) {
            recommendations.push({
                severity: 'medium',
                category: 'performance',
                message: 'Moderate cache hit ratio (< 60%)',
                suggestion: 'Cache is working but could be optimized',
                metric: `${Math.round(hitRatio)}%`,
            });
        }

        // Memory usage recommendations
        if (memPercent > 90) {
            recommendations.push({
                severity: 'high',
                category: 'memory',
                message: 'Cache memory usage critical (> 90%)',
                suggestion: 'Increase maxTotalMemoryBytes or reduce entry sizes',
                metric: `${Math.round(memPercent)}%`,
            });
        } else if (memPercent > 75) {
            recommendations.push({
                severity: 'medium',
                category: 'memory',
                message: 'Cache memory usage high (> 75%)',
                suggestion: 'Monitor memory usage and consider increasing limits',
                metric: `${Math.round(memPercent)}%`,
            });
        }

        // Size recommendations
        if (this.cache.size > this.config.maxSize * 0.9) {
            recommendations.push({
                severity: 'medium',
                category: 'capacity',
                message: 'Cache near capacity (> 90%)',
                suggestion: 'Consider increasing maxSize to prevent evictions',
                metric: `${this.cache.size}/${this.config.maxSize}`,
            });
        }

        // Rejected entries warning
        if (this.memoryUsage.entriesRejected > 0) {
            recommendations.push({
                severity: 'high',
                category: 'memory',
                message: `${this.memoryUsage.entriesRejected} entries rejected due to size limits`,
                suggestion: 'Increase maxEntrySizeBytes or reduce data sizes',
                metric: `${this.memoryUsage.entriesRejected} rejected`,
            });
        }

        // Excellent performance
        if (hitRatio >= 80 && memPercent < 75 && recommendations.length === 0) {
            recommendations.push({
                severity: 'info',
                category: 'performance',
                message: 'Cache performing optimally',
                suggestion: 'Current configuration is working well',
                metric: `${Math.round(hitRatio)}% hit ratio`,
            });
        }

        return recommendations;
    }

    /**
     * Format uptime duration into human-readable string
     * @param {number} milliseconds - Uptime in milliseconds
     * @returns {string} Formatted uptime
     */
    formatUptime(milliseconds) {
        const seconds = Math.floor(milliseconds / 1000);
        const minutes = Math.floor(seconds / 60);
        const hours = Math.floor(minutes / 60);
        const days = Math.floor(hours / 24);

        if (days > 0) {
            return `${days}d ${hours % 24}h ${minutes % 60}m`;
        } else if (hours > 0) {
            return `${hours}h ${minutes % 60}m ${seconds % 60}s`;
        } else if (minutes > 0) {
            return `${minutes}m ${seconds % 60}s`;
        } else {
            return `${seconds}s`;
        }
    }

    /**
     * Reset cache statistics
     */
    resetStats() {
        this.stats = {
            hits: 0,
            misses: 0,
            sets: 0,
            deletes: 0,
            errors: 0,
            cleanups: 0,
            lastCleanup: null,
            lastReset: Date.now(),
            // Tiered cache stats
            l1Hits: 0,
            l2Hits: 0,
            l3Hits: 0,
            promotions: 0,
            demotions: 0,
        };

        // Reset access counts for all entries
        for (const entry of this.cache.values()) {
            entry.accessCount = 0;
        }

        logger.info('Cache statistics reset');
    }

    /**
     * Persist cache entry to disk
     */
    async persistEntry(key, entry) {
        if (!this.config.enablePersistence) return;

        try {
            await fs.mkdir(this.config.persistPath, { recursive: true });
            const filename = crypto.createHash('md5').update(key).digest('hex') + '.json';
            const filepath = path.join(this.config.persistPath, filename);

            await fs.writeFile(
                filepath,
                JSON.stringify(
                    {
                        key,
                        ...entry,
                    },
                    null,
                    2
                )
            );
        } catch (error) {
            logger.warn('Failed to persist cache entry', { key, error: error.message });
        }
    }

    /**
     * Load persisted cache entries
     */
    async loadPersistedEntries() {
        if (!this.config.enablePersistence) return;

        try {
            const files = await fs.readdir(this.config.persistPath);
            let loaded = 0;

            for (const file of files) {
                if (!file.endsWith('.json')) continue;

                try {
                    const filepath = path.join(this.config.persistPath, file);
                    const content = await fs.readFile(filepath, 'utf8');
                    const data = JSON.parse(content);

                    // Check if still valid
                    if (Date.now() <= data.expiresAt) {
                        this.cache.set(data.key, {
                            value: data.value,
                            etag: data.etag,
                            createdAt: data.createdAt,
                            expiresAt: data.expiresAt,
                            accessCount: data.accessCount || 0,
                            lastAccessed: data.lastAccessed || data.createdAt,
                        });
                        loaded++;
                    } else {
                        // Remove expired persisted entry
                        await fs.unlink(filepath);
                    }
                } catch (err) {
                    logger.warn('Failed to load persisted cache entry', {
                        file,
                        error: err.message,
                    });
                }
            }

            logger.info('Loaded persisted cache entries', { loaded });
        } catch (error) {
            logger.warn('Failed to load persisted cache entries', { error: error.message });
        }
    }
}

// Create singleton instance
const cacheManager = new CacheManager({
    defaultTTL: 300000, // 5 minutes
    maxSize: 500, // Increased from 100 for better caching
    enablePersistence: false, // Disable for now to avoid complexity
});

/**
 * Initialize cache system with logger
 */
function initializeCache(loggerInstance, metricsInstance = null) {
    logger = loggerInstance;
    metrics = metricsInstance;
    return cacheManager;
}

/**
 * Express middleware for caching responses
 */
function cacheMiddleware(options = {}) {
    const {
        ttl = 300000, // 5 minutes default
        keyGenerator = req => `${req.method}:${req.originalUrl}`,
        varyHeaders = ['Accept-Encoding', 'User-Agent'],
        cacheControl = 'public, max-age=300',
        skipIf = () => false,
    } = options;

    return (req, res, next) => {
        // Skip caching for certain conditions
        if (
            req.method !== 'GET' ||
            req.headers['cache-control'] === 'no-cache' ||
            req.query.nocache === '1' ||
            skipIf(req, res)
        ) {
            return next();
        }

        const cacheKey = keyGenerator(req);
        const cached = cacheManager.get(cacheKey);

        // Handle conditional requests
        const clientETag = req.headers['if-none-match'];
        if (cached && clientETag === cached.etag) {
            res.status(304).end();
            return;
        }

        if (cached) {
            // Serve from cache
            const headers = {
                'Cache-Control': cacheControl,
                ETag: cached.etag,
                'X-Cache': 'HIT',
                Vary: varyHeaders.join(', '),
            };

            // Restore Content-Encoding header if it was cached
            if (cached.contentEncoding) {
                headers['Content-Encoding'] = cached.contentEncoding;
            }
            // Restore Content-Type: res.json() ends in res.send() with a string, so JSON is
            // cached as text and would otherwise be served as text/html
            if (cached.contentType) {
                headers['Content-Type'] = cached.contentType;
            }

            res.set(headers);

            // Set content type based on cached response
            if (cached.value && typeof cached.value === 'object') {
                res.json(cached.value);
            } else {
                res.send(cached.value);
            }
            return;
        }

        // Intercept response to cache it
        const originalSend = res.send;
        const originalJson = res.json;
        let sentAsJson = false;

        res.send = function (data) {
            // Express' res.json() ends in res.send() with the serialized body; the object itself
            // is cached already, so that a hit is sent as JSON again
            if (res.statusCode === 200 && !sentAsJson) {
                // Store the Content-Encoding header if present (for compressed responses)
                const contentEncoding = res.getHeader('Content-Encoding');
                const entry = cacheManager.set(cacheKey, data, ttl);
                if (entry && contentEncoding) {
                    entry.contentEncoding = contentEncoding;
                }
                if (entry) {
                    entry.contentType = res.getHeader('Content-Type');
                    res.set({
                        'Cache-Control': cacheControl,
                        ETag: entry.etag,
                        'X-Cache': 'MISS',
                        Vary: varyHeaders.join(', '),
                    });
                }
            }
            return originalSend.call(this, data);
        };

        res.json = function (data) {
            sentAsJson = true;
            if (res.statusCode === 200) {
                // Store the Content-Encoding header if present (for compressed responses)
                const contentEncoding = res.getHeader('Content-Encoding');
                const entry = cacheManager.set(cacheKey, data, ttl);
                if (entry && contentEncoding) {
                    entry.contentEncoding = contentEncoding;
                }
                if (entry) {
                    res.set({
                        'Cache-Control': cacheControl,
                        ETag: entry.etag,
                        'X-Cache': 'MISS',
                        Vary: varyHeaders.join(', '),
                    });
                }
            }
            return originalJson.call(this, data);
        };

        next();
    };
}

// A cleanup goes on until this part of the maximum size is left
const CLEANUP_TARGET = 0.95;

/**
 * Cache disk management utilities
 */
class CacheDiskManager {
    constructor(imageCacheDir, config = {}) {
        this.imageCacheDir = imageCacheDir;
        this.maxSizeBytes = (config.maxSizeGB || 2) * 1024 * 1024 * 1024; // Convert GB to bytes
        this.minFreeDiskSpaceBytes = (config.minFreeDiskSpaceMB || 500) * 1024 * 1024; // Convert MB to bytes
        this.autoCleanup = config.autoCleanup !== false;

        // Cache free-space lookups to avoid repeated filesystem syscalls in hot paths.
        const rawTtl = Number.parseInt(String(process.env.CACHE_DISK_FREE_TTL_MS || ''), 10);
        this._freeDiskSpaceCacheTtlMs = Number.isFinite(rawTtl) ? Math.max(0, rawTtl) : 2000;
        this._freeDiskSpaceCache = {
            valueBytes: null,
            atMs: 0,
            inFlight: null,
        };

        // Size of the directory: measured by a cleanup, and from then on kept up to date by
        // noteWritten. null = not measured yet.
        this._knownSizeBytes = null;
        this._writtenBytes = 0;
        this._cleanupInFlight = null;
    }

    /**
     * Count a file that was added, so that not every new file needs a scan of the directory.
     * @param {number} bytes
     */
    noteWritten(bytes) {
        this._writtenBytes += bytes;
        if (this._knownSizeBytes !== null) this._knownSizeBytes += bytes;
    }

    /**
     * Clean up when the files that were added make it necessary. Looks at the known size and only
     * scans the directory when that is over the limit, or not measured yet.
     */
    async cleanupIfNeeded() {
        if (this._knownSizeBytes !== null && this._knownSizeBytes <= this.maxSizeBytes) {
            const free = await this.getFreeDiskSpace();
            if (free === null || free >= this.minFreeDiskSpaceBytes) {
                return {
                    cleaned: false,
                    reason: 'No cleanup needed',
                    deletedFiles: 0,
                    freedSpaceBytes: 0,
                };
            }
        }
        return this.cleanupCache();
    }

    /**
     * Get disk usage for image cache directory
     */
    async getDiskUsage() {
        try {
            const fs = require('fs').promises;
            const path = require('path');

            let totalSize = 0;
            let fileCount = 0;

            const files = await fs.readdir(this.imageCacheDir, { withFileTypes: true });

            for (const file of files) {
                if (file.isFile()) {
                    const filePath = path.join(this.imageCacheDir, file.name);
                    // A picture that is being stored has another name a moment later
                    const stats = await fs.stat(filePath).catch(error => {
                        if (error.code === 'ENOENT') return null;
                        throw error;
                    });
                    if (!stats) continue;
                    totalSize += stats.size;
                    fileCount++;
                }
            }

            return {
                totalSizeBytes: totalSize,
                totalSizeMB: Math.round((totalSize / (1024 * 1024)) * 100) / 100,
                totalSizeGB: Math.round((totalSize / (1024 * 1024 * 1024)) * 100) / 100,
                fileCount,
                maxSizeBytes: this.maxSizeBytes,
                maxSizeGB: this.maxSizeBytes / (1024 * 1024 * 1024),
                usagePercentage: Math.round((totalSize / this.maxSizeBytes) * 100),
            };
        } catch (error) {
            logger.error('Failed to get cache disk usage', { error: error.message });
            return {
                totalSizeBytes: 0,
                totalSizeMB: 0,
                totalSizeGB: 0,
                fileCount: 0,
                maxSizeBytes: this.maxSizeBytes,
                maxSizeGB: this.maxSizeBytes / (1024 * 1024 * 1024),
                usagePercentage: 0,
            };
        }
    }

    /**
     * Get available disk space
     * @returns {Promise<number|null>} Free bytes, or null when it cannot be determined
     */
    async getFreeDiskSpace() {
        const now = Date.now();
        const cached = this._freeDiskSpaceCache;

        if (
            typeof cached.valueBytes === 'number' &&
            now - cached.atMs < this._freeDiskSpaceCacheTtlMs
        ) {
            return cached.valueBytes;
        }

        if (cached.inFlight) {
            return cached.inFlight;
        }

        cached.inFlight = (async () => {
            try {
                const fsMod = require('fs');
                const stat = await fsMod.promises.statfs(this.imageCacheDir);
                const bavail = Number(stat?.bavail) || 0;
                const bsize = Number(stat?.bsize) || 0;
                const freeBytes = Math.max(0, bavail * bsize);

                cached.valueBytes = freeBytes;
                cached.atMs = Date.now();
                return freeBytes;
            } catch (error) {
                logger.warn('Failed to get free disk space', { error: error?.message || error });
                // Unknown is not the same as full: 0 would make the cleanup delete every image
                cached.valueBytes = null;
                return null;
            } finally {
                cached.inFlight = null;
            }
        })();

        return cached.inFlight;
    }

    /**
     * Clean up old cache files to stay within limits. Callers during a cleanup share it.
     */
    cleanupCache() {
        this._cleanupInFlight ??= this._cleanup().finally(() => {
            this._cleanupInFlight = null;
        });
        return this._cleanupInFlight;
    }

    async _cleanup() {
        try {
            const fs = require('fs').promises;
            const path = require('path');

            // One look at every file, for the size and for the order to delete in
            const writtenBefore = this._writtenBytes;
            const files = await fs.readdir(this.imageCacheDir, { withFileTypes: true });
            const fileStats = [];
            let totalSizeBytes = 0;
            for (const file of files) {
                if (!file.isFile()) continue;
                const filePath = path.join(this.imageCacheDir, file.name);
                // A picture that is being stored has another name a moment later
                const stats = await fs.stat(filePath).catch(error => {
                    if (error.code === 'ENOENT') return null;
                    throw error;
                });
                if (!stats) continue;
                totalSizeBytes += stats.size;
                fileStats.push({
                    name: file.name,
                    path: filePath,
                    size: stats.size,
                    atime: stats.atimeMs,
                });
            }
            // Files stored during the scan can be missing from it. Counting them twice only makes
            // the next cleanup come a little earlier.
            const setKnownSize = size => {
                this._knownSizeBytes = size + this._writtenBytes - writtenBefore;
            };
            setKnownSize(totalSizeBytes);
            const freeDiskSpace = await this.getFreeDiskSpace();

            // Check if cleanup is needed
            const diskAlmostFull = freed =>
                freeDiskSpace !== null && freeDiskSpace + freed < this.minFreeDiskSpaceBytes;
            const needsCleanup = totalSizeBytes > this.maxSizeBytes || diskAlmostFull(0);

            if (!needsCleanup) {
                return {
                    cleaned: false,
                    reason: 'No cleanup needed',
                    deletedFiles: 0,
                    freedSpaceBytes: 0,
                };
            }

            // Sort by oldest access time first
            fileStats.sort((a, b) => a.atime - b.atime);

            let deletedFiles = 0;
            let freedSpaceBytes = 0;
            let currentSize = totalSizeBytes;
            // Make some room, or every next picture would need a cleanup of its own
            const targetSize = this.maxSizeBytes * CLEANUP_TARGET;

            // Delete files until we're within limits
            for (const file of fileStats) {
                const shouldDelete = currentSize > targetSize || diskAlmostFull(freedSpaceBytes);

                if (!shouldDelete) break;

                try {
                    await fs.unlink(file.path);
                    deletedFiles++;
                    freedSpaceBytes += file.size;
                    currentSize -= file.size;

                    logger.debug('Deleted cache file', {
                        file: file.name,
                        size: file.size,
                        freedTotal: freedSpaceBytes,
                    });
                } catch (deleteError) {
                    logger.warn('Failed to delete cache file', {
                        file: file.name,
                        error: deleteError.message,
                    });
                }
            }

            setKnownSize(currentSize);
            // The free space that was measured before is out of date
            this._freeDiskSpaceCache.atMs = 0;

            logger.info('Cache cleanup completed', {
                deletedFiles,
                freedSpaceMB: Math.round((freedSpaceBytes / (1024 * 1024)) * 100) / 100,
                newSizeGB: Math.round((currentSize / (1024 * 1024 * 1024)) * 100) / 100,
            });

            return {
                cleaned: true,
                deletedFiles,
                freedSpaceBytes,
                freedSpaceMB: Math.round((freedSpaceBytes / (1024 * 1024)) * 100) / 100,
                newSizeBytes: currentSize,
                newSizeGB: Math.round((currentSize / (1024 * 1024 * 1024)) * 100) / 100,
            };
        } catch (error) {
            logger.error('Failed to cleanup cache', { error: error.message });
            return { cleaned: false, error: error.message, deletedFiles: 0, freedSpaceBytes: 0 };
        }
    }

    /**
     * Update cache configuration
     */
    updateConfig(config) {
        // Preserve existing values if new config doesn't specify them
        const newMaxSizeGB =
            config.maxSizeGB !== undefined
                ? config.maxSizeGB
                : this.maxSizeBytes / (1024 * 1024 * 1024);
        const newMinFreeMB =
            config.minFreeDiskSpaceMB !== undefined
                ? config.minFreeDiskSpaceMB
                : this.minFreeDiskSpaceBytes / (1024 * 1024);

        // Check if values actually changed to avoid noisy logging
        const oldMaxSizeGB = this.maxSizeBytes / (1024 * 1024 * 1024);
        const oldMinFreeMB = this.minFreeDiskSpaceBytes / (1024 * 1024);
        const hasChanged =
            Math.abs(oldMaxSizeGB - newMaxSizeGB) > 0.01 ||
            Math.abs(oldMinFreeMB - newMinFreeMB) > 0.01 ||
            this.autoCleanup !== (config.autoCleanup !== false);

        this.maxSizeBytes = newMaxSizeGB * 1024 * 1024 * 1024;
        this.minFreeDiskSpaceBytes = newMinFreeMB * 1024 * 1024;
        this.autoCleanup = config.autoCleanup !== false;

        // Only log at INFO level if values actually changed meaningfully
        if (hasChanged) {
            logger.info('Cache configuration updated', {
                maxSizeGB: newMaxSizeGB,
                minFreeDiskSpaceMB: newMinFreeMB,
                autoCleanup: this.autoCleanup,
            });
        } else {
            logger.debug('Cache configuration unchanged', {
                maxSizeGB: newMaxSizeGB,
                minFreeDiskSpaceMB: newMinFreeMB,
                autoCleanup: this.autoCleanup,
            });
        }
    }

    /**
     * Cleanup all resources
     */
    cleanup() {
        // No timers to cleanup for disk manager currently
        logger.debug('Cache disk manager cleaned up');
    }
}

module.exports = {
    CacheManager,
    cacheManager,
    cacheMiddleware,
    initializeCache,
    CacheDiskManager,
};
