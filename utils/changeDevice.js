const { createMutex } = require('./asyncMutex');

const changes = createMutex();

/**
 * Change what is stored for a device, starting from what is stored at that moment. One change at a
 * time: a scene in Home Assistant sends many settings at once, and they would undo each other.
 * @param {any} deviceStore
 * @param {string} deviceId
 * @param {(device: any) => object} change
 * @returns {Promise<boolean>} false when the device is gone
 */
const changeDevice = (deviceStore, deviceId, change) =>
    changes.run(async () => {
        const device = await deviceStore.getById(deviceId);
        if (device) await deviceStore.patchDevice(deviceId, change(device));
        return !!device;
    });

module.exports = { changeDevice };
