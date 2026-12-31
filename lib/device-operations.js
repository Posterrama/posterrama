/**
 * Device Operations Library
 *
 * Business logic for device management operations.
 * Extracted from routes/devices.js to improve maintainability and testability.
 */

const logger = require('../utils/logger');
const crypto = require('crypto');
const { createOtherScreens } = require('./other-screens');
const { readReport } = require('./screen-report');

const otherScreens = createOtherScreens();

/**
 * Parse cookies from cookie header string
 * @param {string} cookieHeader - Raw cookie header value
 * @returns {Object} Parsed cookies as key-value pairs
 */
function parseCookies(cookieHeader) {
    if (!cookieHeader) return {};
    return Object.fromEntries(
        cookieHeader
            .split(';')
            .map(c => c.trim().split('='))
            .filter(pair => pair.length === 2)
    );
}

/**
 * Ids of the browser a request comes from. The cookie comes first: all tabs share it. The other one
 * is kept by the page itself, and is there when cookies are blocked.
 * @param {Object} headers - Request headers
 * @returns {string[]}
 */
function getBrowserIds(headers) {
    return [parseCookies(headers?.cookie)['pr_iid'], headers?.['x-install-id']]
        .filter(id => typeof id === 'string' && id)
        .map(id => id.slice(0, 256));
}

// Long enough for any name; the admin itself takes 60 characters
const NAME_MAX = 100;

/** What somebody sends that cannot be stored; the route answers with it */
class DeviceInputError extends Error {}

/**
 * Process device registration request
 * @param {Object} params - Registration parameters
 * @param {Object} params.body - Request body
 * @param {Object} params.headers - Request headers
 * @param {string} params.ip - Client IP address
 * @param {boolean} params.deviceBypass - Whether device bypass is active
 * @returns {Promise<Object>} Registration result with device and secret
 */
async function processDeviceRegistration(deviceStore, { body, headers, ip, deviceBypass }) {
    // Open to everyone on the network, so anything may arrive here
    const text = value => (typeof value === 'string' ? value : '');
    const name = text(body?.name).trim().slice(0, NAME_MAX);
    const location = text(body?.location).slice(0, NAME_MAX);
    const installId = text(body?.installId).slice(0, 256) || null;
    const bodyHw = text(body?.hardwareId) || null;

    // Log registration attempt unless from whitelisted admin IP
    if (!deviceBypass) {
        const userAgent = headers['user-agent'] || 'Unknown';
        const deviceName = name?.substring(0, 30) || 'unnamed';
        const deviceLocation = location?.substring(0, 30) || '';

        logger.info(
            `[Device] Registration: ${ip} (${userAgent.substring(0, 40)}) - "${deviceName}"${deviceLocation ? ' in ' + deviceLocation : ''}`,
            {
                name: name?.substring(0, 50) || 'unnamed',
                location: location?.substring(0, 50) || '',
                installId: installId?.substring(0, 20) || 'none',
                hardwareId:
                    (bodyHw || headers['x-hardware-id'] || '')?.toString().substring(0, 20) ||
                    'none',
                ip,
                userAgent: userAgent.substring(0, 100),
                timestamp: new Date().toISOString(),
            }
        );
    }

    // Extract identifiers from multiple sources (cookie, header, body)
    const hdrHw = headers['x-hardware-id'] || null;

    // Prefer cookie over header/body to keep identity stable across concurrent tabs
    const stableInstallId = getBrowserIds(headers)[0] || installId || crypto.randomUUID();
    const hardwareId = (hdrHw || bodyHw || '').toString().slice(0, 256) || null;

    // Register device (handles re-registration automatically)
    const { device, secret } = await deviceStore.registerDevice({
        name,
        location: location || '',
        installId: stableInstallId,
        hardwareId: hardwareId || null,
        address: ip,
    });

    logger.debug(`[Device] New device registered: ${device.id} (installId: ${stableInstallId})`);

    return { device, secret, stableInstallId };
}

/** What a screen sends to see whether this is really its server */
const isQuestion = text => typeof text === 'string' && /^[0-9a-f]{64}$/.test(text);

/**
 * Check device authentication and registration status
 * @param {Object} deviceStore - Device store instance
 * @param {Object} params - Check parameters
 * @param {string} params.deviceId - Device ID
 * @param {string} params.secret - Device secret
 * @param {string} params.hardwareId - Hardware ID from headers
 * @param {string} params.installId - Install ID from headers
 * @param {string} params.address - Network address of the request
 * @param {string} [params.question] - 64 hexadecimal characters, to be answered with a proof
 * @returns {Promise<Object>} Check result with validity and registration status
 */
async function checkDeviceStatus(
    deviceStore,
    { deviceId, secret, hardwareId, installId, address, question }
) {
    // Require at least one identifier
    if (!deviceId && !hardwareId && !installId) {
        throw new Error('missing_device_identifier');
    }

    // Try to find device by multiple identifiers
    let device = null;

    if (deviceId) {
        device = await deviceStore.getById(deviceId);
    }

    if (!device && (hardwareId || installId)) {
        const allDevices = await deviceStore.getAll();

        if (installId) {
            device = allDevices.find(d => d.installId === installId);
        }

        // Only a device that registration would give back to this display: not one that another
        // browser is using
        if (hardwareId && !device) {
            device = allDevices.find(
                d =>
                    d.hardwareId === hardwareId &&
                    deviceStore.seenAt(d, address) &&
                    !(d.installId && deviceStore.isInUse(d))
            );
        }
    }

    // Device not found - not an error, just means device needs to register
    if (!device) {
        return {
            valid: false,
            isRegistered: false,
            reason: 'device_not_found',
        };
    }

    // Device exists but no secret provided - return registered status only
    if (!secret) {
        return {
            valid: false,
            isRegistered: true,
            deviceId: device.id,
            reason: 'secret_required',
            // For a TV that lost its server: only the right one can say this
            ...(isQuestion(question) && { proof: deviceStore.proofFor(device, question) }),
        };
    }

    // Verify secret
    const isValid = await deviceStore.verifyDevice(device.id, secret);
    if (!isValid) {
        return {
            valid: false,
            isRegistered: true,
            deviceId: device.id,
            error: 'invalid_secret',
        };
    }

    // Update last seen timestamp
    await deviceStore.patchDevice(device.id, {
        lastSeenAt: new Date().toISOString(),
        ...(address && { lastAddress: deviceStore.plainAddress(address) }),
    });

    return {
        valid: true,
        isRegistered: true,
        deviceId: device.id,
        // For the menu of the app for TVs, which says which screen it is
        name: device.name,
    };
}

/**
 * Process device heartbeat
 * @param {Object} deviceStore - Device store instance
 * @param {Object} params - Heartbeat parameters
 * @param {string} [address] - Network address of the request
 * @param {Object} [headers] - Request headers
 * @returns {Promise<Object>} Heartbeat result with reload flag and queued commands
 */
async function processDeviceHeartbeat(deviceStore, params, address, headers) {
    const { deviceId, secret } = params;

    // Validate credentials
    if (!deviceId || !secret) {
        throw new Error('missing_credentials');
    }

    const device = await deviceStore.getById(deviceId);
    if (!device) {
        throw new Error('device_not_found');
    }

    const isValid = await deviceStore.verifyDevice(deviceId, secret);
    if (!isValid) {
        throw new Error('invalid_secret');
    }

    // Check reload flag
    const shouldReload = device.reload === true;

    // Retrieve and clear any queued commands
    const queuedCommands = deviceStore.popCommands(deviceId);

    const { status, clientInfo, hardwareId } = readReport(params);

    // Update heartbeat with client info and current state
    await deviceStore.updateHeartbeat(deviceId, {
        clientInfo,
        currentState: status,
        hardwareId,
        browserIds: getBrowserIds(headers),
        address,
    });

    // Clear reload flag if needed
    if (shouldReload) {
        await deviceStore.patchDevice(device.id, { reload: false });
    }

    // What the other screens show, for a screen that keeps away from that
    const others = await otherScreens.report(deviceStore, deviceId, status);

    return {
        ok: true,
        reload: shouldReload,
        queuedCommands: queuedCommands || [],
        ...(others && { otherScreens: others }),
    };
}

/**
 * Process device patch/update
 * @param {Object} deviceStore - Device store instance
 * @param {string} deviceId - Device ID to update
 * @param {Object} updates - Update payload
 * @returns {Promise<Object>} Updated device
 */
async function processDeviceUpdate(deviceStore, deviceId, updates) {
    const device = await deviceStore.getById(deviceId);

    if (!device) {
        throw new Error('device_not_found');
    }

    // Groups were removed; reject legacy payloads explicitly to avoid silently persisting stale fields.
    if (updates && Object.prototype.hasOwnProperty.call(updates, 'groups')) {
        throw new Error('groups_not_supported');
    }

    // What is stored already may stay, also when an earlier version accepted something longer
    for (const field of ['name', 'location']) {
        const value = updates?.[field];
        if (value === undefined || value === null || value === device[field]) continue;
        if (typeof value !== 'string') throw new DeviceInputError(`${field} must be text`);
        if (value.length > NAME_MAX)
            throw new DeviceInputError(`${field} can have at most ${NAME_MAX} characters`);
    }

    const patchData = {};

    // Handle allowed update fields
    const allowedFields = ['name', 'location', 'settingsOverride', 'plexUsername', 'profileId'];

    for (const field of allowedFields) {
        if (updates[field] !== undefined) {
            patchData[field] = updates[field];
        }
    }

    // Update device in store
    await deviceStore.patchDevice(deviceId, patchData);

    // Get updated device
    const updatedDevice = await deviceStore.getById(deviceId);

    logger.debug(`[Device PATCH] Device ${deviceId} updated:`, patchData);

    return updatedDevice;
}

const NEXT_MODE = { screensaver: 'wallart', wallart: 'cinema', cinema: 'screensaver' };

/**
 * What to send to a device for a command. "mode.cycle" becomes the next mode, which is stored as well:
 * a display goes back to the mode in its settings.
 * @param {Object} deviceStore - Device store instance
 * @param {any} device
 * @param {{type: string, payload?: any}} command
 * @returns {Promise<{type: string, payload: any}>}
 */
async function commandFor(deviceStore, device, command) {
    if (command.type !== 'mode.cycle') return { payload: undefined, ...command };
    const now = device.settingsOverride || {};
    // Its own mode first: a display that is still changing reports the one before it
    const mode =
        NEXT_MODE[now.mode || device.currentState?.mode || device.clientInfo?.mode] || 'wallart';
    await deviceStore.patchDevice(device.id, {
        settingsOverride: {
            ...now,
            mode,
            cinemaMode: mode === 'cinema',
            wallartMode: { ...now.wallartMode, enabled: mode === 'wallart' },
        },
    });
    return { type: 'mode.navigate', payload: { mode } };
}

module.exports = {
    NAME_MAX,
    DeviceInputError,
    parseCookies,
    getBrowserIds,
    processDeviceRegistration,
    checkDeviceStatus,
    processDeviceHeartbeat,
    processDeviceUpdate,
    commandFor,
};
