/**
 * MQTT bridge manager (supports reconnect without full process restart)
 */

const config = require('../config/');
const deviceStore = require('../utils/deviceStore');
const logger = require('../utils/logger');

let __mqttBridgeTeardownListeners = null;
let __mqttBridgeRestartQueue = Promise.resolve();

function __attachMqttBridgeDeviceListeners(mqttBridge) {
    if (!deviceStore?.deviceEvents?.on || !deviceStore?.deviceEvents?.off) {
        return () => {};
    }

    const safe = fn => async payload => {
        try {
            await fn(payload);
        } catch (error) {
            logger.error('Error handling device event in MQTT:', error);
        }
    };

    const onUpdated = safe(device => mqttBridge.onDeviceUpdate(device));
    const onRegistered = safe(device => mqttBridge.onDeviceUpdate(device));
    const onPatched = safe(device => mqttBridge.onDeviceUpdate(device));
    const onDeleted = safe(device => mqttBridge.onDeviceDelete(device));

    deviceStore.deviceEvents.on('device:updated', onUpdated);
    deviceStore.deviceEvents.on('device:registered', onRegistered);
    deviceStore.deviceEvents.on('device:patched', onPatched);
    deviceStore.deviceEvents.on('device:deleted', onDeleted);

    return () => {
        try {
            deviceStore.deviceEvents.off('device:updated', onUpdated);
            deviceStore.deviceEvents.off('device:registered', onRegistered);
            deviceStore.deviceEvents.off('device:patched', onPatched);
            deviceStore.deviceEvents.off('device:deleted', onDeleted);
        } catch (_) {
            /* noop */
        }
    };
}

async function __stopMqttBridge(reason = 'stop') {
    const existing = global.__posterramaMqttBridge;
    if (!existing) return;

    logger.info('🔌 Stopping MQTT bridge...', { reason });

    try {
        __mqttBridgeTeardownListeners?.();
    } catch (_) {
        /* noop */
    }
    __mqttBridgeTeardownListeners = null;

    try {
        if (typeof existing.shutdown === 'function') {
            // Turned off in the admin: Home Assistant would keep the entities forever
            await existing.shutdown({ withdraw: config?.mqtt?.discovery?.enabled === false });
        }
    } catch (e) {
        logger.warn('Failed to shutdown MQTT bridge cleanly', { error: e?.message || String(e) });
    }

    global.__posterramaMqttBridge = null;
}

async function __startMqttBridge(reason = 'start') {
    // Config is a Config class instance; mqtt is derived from config.json
    const mqttCfg = config?.mqtt;
    if (!mqttCfg || !mqttCfg.enabled) {
        return;
    }

    logger.info('🔌 Initializing MQTT bridge...', { reason });

    const MqttBridge = require('../utils/mqttBridge');
    const mqttBridge = new MqttBridge(mqttCfg);
    await mqttBridge.init();

    global.__posterramaMqttBridge = mqttBridge;
    __mqttBridgeTeardownListeners = __attachMqttBridgeDeviceListeners(mqttBridge);

    logger.info('✅ MQTT bridge initialized successfully', { reason });
}

function restartMqttBridge(reason = 'restart') {
    __mqttBridgeRestartQueue = __mqttBridgeRestartQueue
        .then(async () => {
            await __stopMqttBridge(reason);
            try {
                await __startMqttBridge(reason);
            } catch (e) {
                logger.error('❌ Failed to initialize MQTT bridge:', e);
                // Don't crash the server if MQTT fails
            }
        })
        .catch(() => {
            /* swallow to keep queue alive */
        });

    return __mqttBridgeRestartQueue;
}

module.exports = { restartMqttBridge, stopMqttBridge: __stopMqttBridge };
