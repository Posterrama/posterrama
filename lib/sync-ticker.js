/**
 * Tells all displays when the next title comes, so that they change at the same moment
 */

const logger = require('../utils/logger');
const wsHub = require('../utils/wsHub');

/**
 * @param {Object} deps - Dependencies
 * @param {Object} deps.config - Config instance
 * @param {{getAll: () => Promise<any[]>}} [deps.profilesStore] - Screens of a profile can change
 *   together when the others do not
 */
function startSyncTicker({ config, profilesStore }) {
    const isTogether = async () =>
        ![false, 'different'].includes(config.syncEnabled) ||
        ((await profilesStore?.getAll()) || []).some(one => one.settings?.syncEnabled === true);

    try {
        if (!global.__posterramaSyncTicker) {
            const minMs = 2000;
            global.__posterramaSyncTicker = setInterval(async () => {
                try {
                    const periodMs = Math.max(
                        minMs,
                        // @ts-ignore - Config.transitionIntervalSeconds exists at runtime
                        Number(config.transitionIntervalSeconds || 15) * 1000
                    );
                    const now = Date.now();
                    const nextAt = Math.ceil(now / periodMs) * periodMs;
                    const msToNext = nextAt - now;
                    if (msToNext <= 800 && (await isTogether())) {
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
