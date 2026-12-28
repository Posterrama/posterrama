/**
 * Tells all displays when the next title comes, so that they change at the same moment
 */

const logger = require('../utils/logger');
const wsHub = require('../utils/wsHub');

/**
 * @param {Object} deps - Dependencies
 * @param {Object} deps.config - Config instance
 */
function startSyncTicker({ config }) {
    try {
        if (!global.__posterramaSyncTicker) {
            const minMs = 2000;
            global.__posterramaSyncTicker = setInterval(() => {
                try {
                    const periodMs = Math.max(
                        minMs,
                        // @ts-ignore - Config.transitionIntervalSeconds exists at runtime
                        Number(config.transitionIntervalSeconds || 15) * 1000
                    );
                    const now = Date.now();
                    const nextAt = Math.ceil(now / periodMs) * periodMs;
                    const msToNext = nextAt - now;
                    // @ts-ignore - Config.syncEnabled exists at runtime
                    if (config.syncEnabled !== false && msToNext <= 800) {
                        wsHub.broadcast({
                            kind: 'sync-tick',
                            payload: { serverTime: now, periodMs, nextAt },
                        });
                    }
                } catch (_) {
                    /* no-op: broadcasting sync tick is best-effort */
                }
            }, 500);
        }
    } catch (e) {
        logger.warn('[SyncTick] scheduler init failed', e);
    }
}

module.exports = { startSyncTicker };
