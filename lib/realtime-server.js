/**
 * Real-time communication server setup
 * Handles WebSocket and Server-Sent Events (SSE) initialization
 * Extracted from server.js (Issue #83)
 */

const { isOfEarlierPassword } = require('../middleware/password-session');

/**
 * Initialize WebSocket hub for device communication
 * @param {Object} options - Initialization options
 * @param {Object} options.httpServer - HTTP server instance
 * @param {Object} options.wsHub - WebSocket hub instance
 * @param {Object} options.deviceStore - Device store instance
 * @param {Object} options.logger - Logger instance
 */
function initializeWebSocketServer({ httpServer, wsHub, deviceStore, logger }) {
    try {
        wsHub.init(httpServer, {
            path: '/ws/devices',
            verifyDevice: deviceStore.verifyDevice,
        });
        logger.info('WebSocket server initialized on /ws/devices');
    } catch (error) {
        logger.warn('[WS] WebSocket initialization failed:', error.message);
    }
}

/**
 * Lets other parts send an event to every open admin page. The pages connect to
 * /api/admin/events, in routes/admin-observable.js.
 */
function initializeSSEServer() {
    global.__adminSSEBroadcast = function (eventName, data) {
        let payload;
        try {
            payload =
                `event: ${String(eventName || 'message')}\n` +
                `data: ${JSON.stringify(data || {})}\n\n`;
        } catch (_) {
            return false;
        }
        for (const res of global.adminSseClients || []) {
            // routes/admin-observable.js ends it
            if (isOfEarlierPassword(res.req?.session?.user)) continue;
            try {
                res.write(payload);
            } catch (_) {
                // That page is gone
            }
        }
        return true;
    };
}

module.exports = {
    initializeWebSocketServer,
    initializeSSEServer,
};
