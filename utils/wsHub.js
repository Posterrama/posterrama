/**
 * WebSocket Hub
 *
 * Central hub for WebSocket device communication. Manages persistent connections
 * to display devices, handles command/response flow, and provides admin broadcast.
 *
 * Features:
 * - Single active connection per device (auto-replacement)
 * - Command acknowledgement with timeout
 * - Rate limiting and message validation
 * - Admin SSE integration for real-time UI updates
 *
 * @module utils/wsHub
 */

const WebSocket = require('ws');
const logger = require('./logger');
const ErrorLogger = require('./errorLogger');
const { validateMessage, MessageRateLimiter, MAX_MESSAGE_SIZE } = require('./wsMessageValidator');
const metrics = require('./metrics');

// In-memory maps
const deviceToSocket = new Map(); // deviceId -> ws
const socketToDevice = new WeakMap(); // ws -> deviceId

let wss = null;

// Half-open detection: ping every interval, terminate sockets that did not answer the previous ping
const PING_INTERVAL_MS = 30000;
const awaitingPong = new WeakSet();
let pingTimer = null;

// Pending command acknowledgements: id -> { resolve, reject, timer, deviceId, ws }
const pendingAcks = new Map();

// Close code for a socket whose device connected again, in another tab for example
const REPLACED = 4001;

// Rate limiter for WebSocket messages (Issue #5 fix)
const rateLimiter = new MessageRateLimiter();

/**
 * Generate unique message/command ID
 * @private
 * @returns {string} Unique identifier (timestamp + random)
 */
function genId() {
    // Simple unique id: timestamp + random
    return Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e9).toString(36);
}

/**
 * Send JSON message over WebSocket
 * @private
 * @param {WebSocket} ws - WebSocket connection
 * @param {Object} obj - Object to send as JSON
 */
function sendJson(ws, obj) {
    try {
        ws.send(JSON.stringify(obj));
    } catch (e) {
        logger.debug('WebSocket send failed', {
            error: e.message,
            messageType: obj.kind || obj.type,
            readyState: ws.readyState,
        });
    }
}

/**
 * Close WebSocket connection with optional code and reason
 * @private
 * @param {WebSocket} ws - WebSocket connection to close
 * @param {number} [code=1008] - WebSocket close code
 * @param {string} [reason='Policy violation'] - Close reason
 */
function closeSocket(ws, code = 1008, reason = 'Policy violation') {
    try {
        ws.close(code, reason);
    } catch (e) {
        logger.debug('WebSocket close failed', {
            error: e.message,
            code,
            reason,
            readyState: ws.readyState,
        });
    }
}

/**
 * Ping all device sockets and terminate the ones that never answered the previous ping
 * (power loss, unplugged network). Terminating triggers 'close', which unregisters the device.
 * @private
 */
function pingDevices() {
    for (const [deviceId, ws] of deviceToSocket) {
        if (ws.readyState !== WebSocket.OPEN) continue;
        try {
            if (awaitingPong.has(ws)) {
                logger.debug('[WS] No pong received, terminating half-open connection', {
                    deviceId,
                });
                ws.terminate();
            } else {
                awaitingPong.add(ws);
                ws.ping();
            }
        } catch (e) {
            logger.debug('[WS] Ping failed', { error: e.message, deviceId });
        }
    }
}

/**
 * Client address for logging. Matches Express `trust proxy: 1`: only the entry added by the nearest
 * proxy (the last one) counts, because clients can put anything in front of it.
 * @private
 */
function getClientIp(req) {
    const forwarded = req.headers['x-forwarded-for'];
    const list = (Array.isArray(forwarded) ? forwarded.join(',') : forwarded || '').split(',');
    return list[list.length - 1].trim() || req.socket.remoteAddress;
}

/**
 * Register WebSocket connection for a device
 * Enforces single active connection policy per device.
 * @private
 * @param {WebSocket} ws - WebSocket connection
 * @param {string} deviceId - Device identifier
 */
function registerConnection(ws, deviceId) {
    // Drop existing connection for this device (single active connection policy)
    const existing = deviceToSocket.get(deviceId);
    if (existing && existing !== ws) {
        try {
            logger.debug('🔄 WebSocket: Replacing existing connection', {
                deviceId,
                reason: 'single_connection_policy',
            });
            // The page that had it can tell this from a server that went away
            existing.close(REPLACED, 'Replaced');
            // A half-open connection never answers that
            setTimeout(() => existing.terminate(), 2000).unref();
        } catch (e) {
            logger.debug('WebSocket terminate failed during replacement', {
                error: e.message,
                deviceId,
            });
        }
    }

    deviceToSocket.set(deviceId, ws);
    socketToDevice.set(ws, deviceId);

    // Record WebSocket connection metrics (Q2 2026 optimization)
    if (metrics && metrics.recordWsConnectionChange) {
        metrics.recordWsConnectionChange(1);
    }

    logger.debug('🟢 WebSocket: Device connected', {
        deviceId,
        totalConnections: deviceToSocket.size,
        timestamp: new Date().toISOString(),
    });

    // Notify admin dashboards via SSE for instant UI updates
    try {
        if (typeof global.__adminSSEBroadcast === 'function') {
            global.__adminSSEBroadcast('device-ws', {
                id: deviceId,
                wsConnected: true,
                timestamp: Date.now(),
            });
        }
        if (process.env.DEBUG_DEVICE_SSE === 'true') {
            logger.debug('[SSE] device-ws connect', { deviceId });
        }
    } catch (e) {
        logger.debug('SSE broadcast failed on device connect', {
            error: e.message,
            deviceId,
        });
    }
}

/**
 * Unregister WebSocket connection and clean up resources
 * Cancels pending command acknowledgements for this device.
 * @private
 * @param {WebSocket} ws - WebSocket connection to unregister
 */
function unregister(ws) {
    const deviceId = socketToDevice.get(ws);
    if (deviceId) {
        // A replaced socket closes after its successor registered; that must not disconnect the device
        const isCurrent = deviceToSocket.get(deviceId) === ws;
        if (isCurrent) deviceToSocket.delete(deviceId);
        socketToDevice.delete(ws);

        // Record WebSocket disconnection metrics (Q2 2026 optimization)
        if (metrics && metrics.recordWsConnectionChange) {
            metrics.recordWsConnectionChange(-1);
        }

        // Clean up any pending acks for this connection (fail them fast)
        let cleanedUpAcks = 0;
        for (const [id, p] of pendingAcks) {
            if (p.ws === ws) {
                try {
                    clearTimeout(p.timer);
                } catch (e) {
                    logger.debug('clearTimeout failed in unregister', {
                        error: e.message,
                        ackId: id,
                        deviceId,
                    });
                }
                pendingAcks.delete(id);
                try {
                    p.reject(new Error('socket_closed'));
                } catch (e) {
                    logger.debug('Promise reject failed in unregister', {
                        error: e.message,
                        ackId: id,
                        deviceId,
                    });
                }
                cleanedUpAcks++;
            }
        }

        if (!isCurrent) {
            logger.debug('WebSocket: Replaced connection closed', { deviceId, cleanedUpAcks });
            return;
        }

        // Cleanup rate limiter tracking (Issue #5 fix)
        rateLimiter.cleanup(deviceId);

        logger.debug('🔴 WebSocket: Device disconnected', {
            deviceId,
            cleanedUpAcks,
            totalConnections: deviceToSocket.size,
            timestamp: new Date().toISOString(),
        });

        // Notify admin dashboards via SSE for instant UI updates
        try {
            if (typeof global.__adminSSEBroadcast === 'function') {
                global.__adminSSEBroadcast('device-ws', {
                    id: deviceId,
                    wsConnected: false,
                    timestamp: Date.now(),
                });
            }
            if (process.env.DEBUG_DEVICE_SSE === 'true') {
                logger.debug('[SSE] device-ws disconnect', { deviceId });
            }
        } catch (e) {
            logger.debug('SSE broadcast failed on device disconnect', {
                error: e.message,
                deviceId,
            });
        }
    }
}

/**
 * Check if device has active WebSocket connection
 * @param {string} deviceId - Device identifier
 * @returns {boolean} True if device is connected
 */
function isConnected(deviceId) {
    const ws = deviceToSocket.get(deviceId);
    return ws && ws.readyState === WebSocket.OPEN;
}

/**
 * Close the connection of a device that was removed. Its display then finds out at once.
 * @param {string} deviceId - Device identifier
 */
function disconnectDevice(deviceId) {
    const ws = deviceToSocket.get(deviceId);
    if (ws) closeSocket(ws, 1008, 'Device removed');
}

/**
 * Send message to specific device
 * @param {string} deviceId - Target device identifier
 * @param {Object} message - Message object to send
 * @returns {boolean} True if message was sent successfully
 */
function sendToDevice(deviceId, message) {
    const ws = deviceToSocket.get(deviceId);
    if (!ws || ws.readyState !== WebSocket.OPEN) {
        logger.warn('📡 [sendToDevice] FAILED: device not connected', {
            deviceId,
            messageType: message.type || message.kind,
            reason: !ws ? 'no_socket' : 'socket_not_open',
            connectedDevices: Array.from(deviceToSocket.keys()),
        });
        return false;
    }

    sendJson(ws, message);
    // These come with every poster, and with everybody who walks past
    if (['other-screens', 'front-row'].includes(message.kind)) return true;
    logger.info('📡 [sendToDevice] SUCCESS: message sent', {
        deviceId,
        messageType: message.type || message.kind,
        messageKind: message.kind,
        hasPayload: !!message.payload,
        payloadKeys: message.payload ? Object.keys(message.payload) : [],
    });
    return true;
}

/**
 * Send command to device (fire-and-forget)
 * @param {string} deviceId - Target device identifier
 * @param {Object} command - Command object
 * @param {string} command.type - Command type
 * @param {*} command.payload - Command payload
 * @returns {boolean} True if command was sent
 */
function sendCommand(deviceId, { type, payload }) {
    return sendToDevice(deviceId, { kind: 'command', type, payload });
}

/**
 * Send command to device and wait for acknowledgement
 * @param {string} deviceId - Target device identifier
 * @param {Object} command - Command object
 * @param {string} command.type - Command type
 * @param {*} command.payload - Command payload
 * @param {number} [command.timeoutMs=5000] - Acknowledgement timeout in ms
 * @returns {Promise<Object>} Resolves with acknowledgement payload
 * @throws {Error} If device not connected or acknowledgement times out
 */
function sendCommandAwait(deviceId, { type, payload, timeoutMs }) {
    const timeoutConfig = require('../config/');
    const defaultTimeout = timeoutConfig.getTimeout('wsCommandAck');
    const minTimeout = timeoutConfig.getTimeout('wsCommandAckMin');
    const effectiveTimeout = timeoutMs ? Math.max(minTimeout, timeoutMs | 0) : defaultTimeout;

    const ws = deviceToSocket.get(deviceId);
    if (!ws || ws.readyState !== WebSocket.OPEN) {
        return Promise.reject(new Error('not_connected'));
    }
    const id = genId();
    const msg = { kind: 'command', id, type, payload: payload || {} };
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            pendingAcks.delete(id);
            reject(new Error('ack_timeout'));
        }, effectiveTimeout);
        pendingAcks.set(id, { resolve, reject, timer, deviceId, ws });
        try {
            sendJson(ws, msg);
        } catch (e) {
            clearTimeout(timer);
            pendingAcks.delete(id);
            reject(e);
        }
    });
}

/**
 * Send settings update command to device
 * @param {string} deviceId - Target device identifier
 * @param {Object} settingsOverride - Settings to apply
 * @returns {boolean} True if command was sent
 */
function sendApplySettings(deviceId, settingsOverride) {
    // Send as kind: 'apply-settings' directly (not wrapped in command)
    // This matches what device-mgmt.js expects
    return sendToDevice(deviceId, {
        kind: 'apply-settings',
        payload: settingsOverride || {},
    });
}

/**
 * Broadcast message to all connected devices
 * @param {Object} message - Message object to broadcast
 * @returns {number} Number of devices that received the message
 */
function broadcast(message) {
    let count = 0;
    for (const [, ws] of deviceToSocket) {
        if (ws && ws.readyState === WebSocket.OPEN) {
            sendJson(ws, message);
            count++;
        }
    }
    return count;
}

/**
 * Initialize WebSocket server
 * @param {import('http').Server} httpServer - HTTP server instance
 * @param {Object} options - Configuration options
 * @param {string} [options.path='/ws/devices'] - WebSocket endpoint path
 * @param {Function} [options.verifyDevice] - Device verification callback
 * @returns {WebSocket.Server} WebSocket server instance
 */
function init(httpServer, { path = '/ws/devices', verifyDevice = () => false } = {}) {
    if (wss) return wss;
    wss = new WebSocket.Server({ server: httpServer, path });
    logger.info(`[WS] Device WebSocket listening on ${path}`);

    pingTimer = setInterval(pingDevices, PING_INTERVAL_MS);
    if (typeof pingTimer.unref === 'function') pingTimer.unref();
    wss.on('close', () => clearInterval(pingTimer));

    wss.on('connection', (ws, req) => {
        const ip = getClientIp(req);
        logger.debug('[WS] connection from', ip);

        // State machine: pending -> authenticating -> authenticated -> failed
        let authState = 'pending';
        let deviceId = null;
        let messageQueue = [];
        let isProcessingAuth = false;
        let authTimeout = null;

        // Set authentication timeout (10 seconds)
        authTimeout = setTimeout(() => {
            if (authState !== 'authenticated') {
                logger.warn('[WS] Authentication timeout', {
                    ip,
                    authState,
                    queuedMessages: messageQueue.length,
                });
                authState = 'failed';
                messageQueue = [];
                closeSocket(ws, 1008, 'Authentication timeout');
            }
        }, 10000);

        /**
         * Process authenticated messages
         */
        function processAuthenticatedMessage(msg) {
            // Ack from device for a previously sent command
            if (msg && msg.kind === 'ack' && msg.id) {
                const p = pendingAcks.get(msg.id);
                if (p && p.deviceId === deviceId) {
                    pendingAcks.delete(msg.id);
                    try {
                        clearTimeout(p.timer);
                    } catch (e) {
                        logger.debug('clearTimeout failed on ack receive', {
                            error: e.message,
                            ackId: msg.id,
                            deviceId,
                        });
                    }
                    try {
                        p.resolve({
                            status: msg.status || 'ok',
                            info: msg.info || null,
                        });
                    } catch (e) {
                        logger.debug('Promise resolve handler threw error', {
                            error: e.message,
                            ackId: msg.id,
                            deviceId,
                            status: msg.status,
                        });
                    }
                }
                return;
            }

            // Handle ping/pong for connection health
            if (msg && msg.kind === 'ping') {
                sendJson(ws, { kind: 'pong', t: Date.now() });
                return;
            }

            // Device -> server: client log batches (forward to admin SSE)
            if (msg && msg.kind === 'client-log') {
                try {
                    // Who it is follows from the login, not from what the message says
                    const did = deviceId;
                    const entries = Array.isArray(msg.entries) ? msg.entries : [];
                    // Forward as SSE events; admin can filter by deviceId.
                    for (const e of entries) {
                        try {
                            broadcastAdmin({
                                kind: 'device-log',
                                payload: {
                                    deviceId: did,
                                    t: e?.t || Date.now(),
                                    level: e?.level || 'log',
                                    message: e?.message || '',
                                    data: e?.data,
                                },
                            });
                        } catch (_) {
                            // Ignore per-entry broadcast failure
                        }
                    }
                } catch (e) {
                    logger.debug('[WS] Failed to broadcast client-log', {
                        error: e.message,
                        deviceId,
                    });
                }
                return;
            }

            // Future: handle other client->server messages (e.g., state reports)
        }

        ws.on('pong', () => awaitingPong.delete(ws));

        ws.on('message', async data => {
            awaitingPong.delete(ws);
            try {
                // Check message size (Issue #5 fix)
                const buffer = /** @type {Buffer} */ (data);
                if (buffer.length > MAX_MESSAGE_SIZE) {
                    logger.warn('[WS] Message too large', {
                        size: buffer.length,
                        maxSize: MAX_MESSAGE_SIZE,
                        ip,
                        deviceId,
                    });
                    return closeSocket(ws, 1009, 'Message too large');
                }

                // Parse JSON with error handling
                let msg;
                try {
                    msg = JSON.parse(buffer.toString());
                } catch (parseError) {
                    logger.warn('[WS] Invalid JSON', {
                        error: parseError.message,
                        ip,
                        deviceId,
                        dataLength: buffer.length,
                    });
                    return closeSocket(ws, 1007, 'Invalid JSON');
                }

                // Validate message structure (Issue #5 fix)
                const validation = validateMessage(msg);
                if (!validation.valid) {
                    logger.warn('[WS] Invalid message', {
                        error: validation.error,
                        kind: msg?.kind,
                        ip,
                        deviceId,
                    });

                    // Send error back to client for debugging
                    sendJson(ws, {
                        kind: 'error',
                        message: 'Invalid message format',
                        details: validation.error,
                    });

                    // Close for repeated invalid messages during auth
                    if (authState !== 'authenticated') {
                        return closeSocket(ws, 1008, 'Invalid message format');
                    }

                    return;
                }

                msg = validation.value; // Use validated/sanitized message

                // Rate limiting for authenticated devices (Issue #5 fix)
                if (authState === 'authenticated' && deviceId) {
                    if (!rateLimiter.checkRateLimit(deviceId)) {
                        logger.warn('[WS] Rate limit exceeded', {
                            deviceId,
                            ip,
                            stats: rateLimiter.getStats(deviceId),
                        });
                        return closeSocket(ws, 1008, 'Rate limit exceeded');
                    }
                }

                // Immediate rejection if auth failed
                if (authState === 'failed') {
                    return closeSocket(ws, 1008, 'Authentication failed');
                }

                // Queue messages during authentication
                if (authState === 'pending' || authState === 'authenticating') {
                    if (msg && msg.kind === 'hello') {
                        // Prevent duplicate auth attempts
                        if (isProcessingAuth) {
                            logger.warn('[WS] Duplicate auth attempt', { ip });
                            return closeSocket(ws, 1008, 'Duplicate auth attempt');
                        }

                        isProcessingAuth = true;
                        authState = 'authenticating';

                        const { deviceId: id, secret } = msg;
                        if (!id || !secret) {
                            authState = 'failed';
                            return closeSocket(ws, 1008, 'Missing credentials');
                        }

                        try {
                            const ok = await verifyDevice(id, secret);

                            if (!ok) {
                                authState = 'failed';
                                return closeSocket(ws, 1008, 'Unauthorized');
                            }

                            // Authentication successful
                            authState = 'authenticated';
                            deviceId = id;
                            clearTimeout(authTimeout);
                            authTimeout = null;

                            registerConnection(ws, id);

                            // Log successful WebSocket device connection
                            const userAgent = req.headers['user-agent'] || 'Unknown';
                            logger.debug(
                                `[WS] Device authenticated: ${ip} (${userAgent.substring(0, 40)}) - ${id.substring(0, 8)}...`,
                                {
                                    deviceId: id,
                                    ip,
                                    userAgent: userAgent.substring(0, 100),
                                    timestamp: new Date().toISOString(),
                                    queuedMessages: messageQueue.length,
                                }
                            );

                            sendJson(ws, { kind: 'hello-ack', serverTime: Date.now() });

                            // Process queued messages
                            while (messageQueue.length > 0 && authState === 'authenticated') {
                                const queuedMsg = messageQueue.shift();
                                try {
                                    processAuthenticatedMessage(queuedMsg);
                                } catch (e) {
                                    logger.debug('[WS] Error processing queued message', {
                                        error: e.message,
                                        deviceId,
                                        messageKind: queuedMsg?.kind,
                                    });
                                }
                            }
                        } catch (e) {
                            authState = 'failed';
                            // Use standardized error logging (Issue #6 fix)
                            ErrorLogger.logWebSocketError(e, deviceId || 'unknown', {
                                ip,
                                action: 'authentication',
                            });
                            return closeSocket(ws, 1011, 'Auth error');
                        } finally {
                            isProcessingAuth = false;
                        }
                    } else {
                        // Queue non-hello messages (limit queue size to prevent memory exhaustion)
                        if (messageQueue.length < 10) {
                            messageQueue.push(msg);
                            logger.debug('[WS] Message queued during auth', {
                                ip,
                                messageKind: msg?.kind,
                                queueSize: messageQueue.length,
                            });
                        } else {
                            logger.warn('[WS] Message queue overflow', {
                                ip,
                                queueSize: messageQueue.length,
                            });
                            authState = 'failed';
                            return closeSocket(ws, 1008, 'Message queue overflow');
                        }
                    }
                    return;
                }

                // Only authenticated messages reach here
                if (authState === 'authenticated') {
                    processAuthenticatedMessage(msg);
                }
            } catch (e) {
                // Use standardized error logging (Issue #6 fix)
                ErrorLogger.logWebSocketError(e, deviceId || 'unknown', {
                    ip,
                    authState,
                    action: 'message_handling',
                });
                if (authState !== 'authenticated') {
                    return closeSocket(ws, 1011, 'Message processing error');
                }
            }
        });

        ws.on('close', () => {
            if (authTimeout) {
                clearTimeout(authTimeout);
                authTimeout = null;
            }
            messageQueue = [];
            unregister(ws);
        });

        ws.on('error', () => {
            if (authTimeout) {
                clearTimeout(authTimeout);
                authTimeout = null;
            }
            messageQueue = [];
            unregister(ws);
        });
    });

    return wss;
}

/**
 * Broadcast message to admin clients via SSE
 * @param {object} message - Message with kind and payload
 */
function broadcastAdmin(message) {
    if (typeof global.__adminSSEBroadcast === 'function') {
        global.__adminSSEBroadcast(message.kind, message.payload || {});
        return true;
    }
    return false;
}

/**
 * Get list of connected device IDs
 * @returns {string[]} Array of connected device IDs
 */
function getConnectedDevices() {
    return Array.from(deviceToSocket.keys());
}

/**
 * Get count of active WebSocket connections
 * @returns {number} Number of active connections
 */
function getConnectionCount() {
    return deviceToSocket.size;
}

module.exports = {
    init,
    isConnected,
    disconnectDevice,
    sendToDevice,
    sendCommand,
    sendCommandAwait,
    sendApplySettings,
    broadcast,
    broadcastAdmin,
    getConnectedDevices,
    getConnectionCount,
};
