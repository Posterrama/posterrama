/**
 * MQTT in the admin: the state of the connection, trying a broker and a dashboard for Home Assistant
 */

const { connectionProblem } = require('../lib/connection-problem');
const express = require('express');
const logger = require('../utils/logger');

/**
 * @param {Object} deps - Dependencies
 * @param {Object} deps.config - Config instance
 * @param {import('express').RequestHandler} deps.isAuthenticated - Admin login check
 * @param {Function} deps.asyncHandler - Async error wrapper
 * @param {boolean} deps.isDebug - Debug mode
 * @param {Object} deps.deviceStore - Device storage
 * @returns {express.Router} Router
 */
module.exports = function createAdminMqttRouter({
    config,
    isAuthenticated,
    asyncHandler,
    isDebug,
    deviceStore,
}) {
    const router = express.Router();

    /**
     * @swagger
     * /api/admin/mqtt/generate-dashboard:
     *   post:
     *     summary: Generate Home Assistant dashboard YAML
     *     description: Generates a Lovelace dashboard configuration for selected devices
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               deviceIds:
     *                 type: array
     *                 items:
     *                   type: string
     *                 description: Array of device IDs to include
     *               includeSystemOverview:
     *                 type: boolean
     *                 default: true
     *               includeQuickActions:
     *                 type: boolean
     *                 default: true
     *               includeMobileView:
     *                 type: boolean
     *                 default: false
     *     responses:
     *       200:
     *         description: Dashboard YAML generated successfully
     */
    router.post(
        '/api/admin/mqtt/generate-dashboard',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            const { deviceIds = [], ...options } = req.body;

            logger.info('[Admin] Generating HA dashboard', {
                deviceCount: deviceIds.length,
                options,
            });

            // Get selected devices
            const allDevices = await deviceStore.getAll();
            const selectedDevices = allDevices.filter(d => deviceIds.includes(d.id));

            const generator = require('../utils/haDashboardGenerator');
            const yaml = generator.generateDashboard(selectedDevices, options);
            const info = generator.getPreviewInfo(selectedDevices);

            res.json({
                success: true,
                yaml,
                info,
                deviceCount: selectedDevices.length,
            });
        })
    );

    /**
     * @swagger
     * /api/admin/mqtt/republish:
     *   post:
     *     summary: Republish MQTT discovery for all devices
     *     description: Forces republishing of Home Assistant MQTT discovery for all registered devices
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: MQTT discovery republished successfully
     *       503:
     *         description: MQTT bridge not available
     */
    router.post(
        '/api/admin/mqtt/republish',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            if (isDebug) logger.debug('[Admin API] Received request to republish MQTT discovery.');

            const mqttBridge = global.__posterramaMqttBridge;
            if (!mqttBridge) {
                return res.status(503).json({
                    success: false,
                    message: 'MQTT bridge is not enabled or not connected',
                });
            }

            const devices = await deviceStore.getAll();
            logger.info('[Admin] Republishing MQTT discovery for all devices', {
                deviceCount: devices.length,
            });

            let successCount = 0;
            let failCount = 0;

            for (const device of devices) {
                try {
                    // Unpublish all capabilities first to clean up old entities
                    await mqttBridge.unpublishAllCapabilities(device);

                    // Republish discovery with current mode's available capabilities
                    await mqttBridge.republishDiscovery(device);

                    // Clear state cache to force republish
                    mqttBridge.deviceStates?.delete(device.id);

                    // Publish current state immediately
                    await mqttBridge.publishDeviceState(device);
                    await mqttBridge.publishCameraState(device);
                    successCount++;
                } catch (err) {
                    logger.warn('[Admin] Failed to republish MQTT discovery for device', {
                        deviceId: device.id,
                        deviceName: device.name,
                        error: err.message,
                    });
                    failCount++;
                }
            }

            const message = `MQTT discovery republished: ${successCount} succeeded, ${failCount} failed`;
            logger.info('[Admin] ' + message);

            res.json({
                success: true,
                message,
                successCount,
                failCount,
                totalDevices: devices.length,
            });
        })
    );

    /**
     * @swagger
     * /api/admin/mqtt/test-connection:
     *   post:
     *     summary: Test connection to an MQTT broker
     *     description: Attempts a short-lived connection to the broker using the provided settings (does not persist settings and does not require restart).
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               broker:
     *                 type: object
     *                 properties:
     *                   host:
     *                     type: string
     *                   port:
     *                     type: integer
     *                   username:
     *                     type: string
     *                   password:
     *                     type: string
     *     responses:
     *       200:
     *         description: Connection successful
     *       400:
     *         description: Invalid input
     *       502:
     *         description: Broker unreachable / connection failed
     */
    router.post(
        '/api/admin/mqtt/test-connection',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        express.json(),
        asyncHandler(async (req, res) => {
            const broker = (req.body && req.body.broker) || {};
            const hostInput = String(broker.host || '').trim();
            const portInput = Number(broker.port || 1883);
            const username =
                broker.username != null && String(broker.username).trim()
                    ? String(broker.username).trim()
                    : null;
            // The admin page does not know a stored password and leaves it out. Only use it for the
            // stored broker, so it is never sent anywhere else.
            const saved = config.mqtt?.broker;
            const isSavedBroker =
                saved?.host === hostInput &&
                Number(saved.port || 1883) === portInput &&
                (saved.username || null) === username;
            const password =
                String(broker.password || (isSavedBroker && saved.password) || '') || null;
            let passwordEnvVar = null;

            if (!hostInput) {
                return res.status(400).json({
                    success: false,
                    message: 'Missing broker host',
                });
            }

            if (!Number.isFinite(portInput) || portInput < 1 || portInput > 65535) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid broker port',
                });
            }

            // Normalize host input: allow host, host:port, mqtt://host[:port], mqtts://host[:port]
            let scheme = null;
            let host = hostInput;
            let port = portInput;
            try {
                if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(hostInput)) {
                    const u = new URL(hostInput);
                    scheme = (u.protocol || '').replace(':', '').toLowerCase() || null;
                    host = u.hostname || hostInput;
                    port = u.port ? Number(u.port) : portInput;
                } else if (hostInput.includes(':')) {
                    // Parses host:port (also tolerates host with accidental extra spaces)
                    const u = new URL(`mqtt://${hostInput}`);
                    host = u.hostname || hostInput;
                    port = u.port ? Number(u.port) : portInput;
                }
            } catch (_) {
                // If parsing fails, fall back to raw host + provided port
                host = hostInput;
                port = portInput;
            }

            if (!Number.isFinite(port) || port < 1 || port > 65535) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid broker port',
                });
            }

            // If no password was provided, allow using an env var (common setups store secrets in .env)
            // Only the configured one, and only for the configured broker: a name in the request
            // could send any secret of this server to any address.
            if (!password) {
                try {
                    const cfgMqtt = config?.mqtt;
                    const cfgBroker =
                        cfgMqtt && typeof cfgMqtt.broker === 'object' ? cfgMqtt.broker : null;
                    const cfgHost = String(cfgBroker?.host || '').trim();
                    const cfgPort = Number(cfgBroker?.port || 1883);
                    const cfgUser = String(cfgBroker?.username || '').trim();

                    if (
                        cfgBroker?.passwordEnvVar &&
                        (cfgHost === host || cfgHost === hostInput) &&
                        cfgPort === port &&
                        (!username || !cfgUser || cfgUser === username)
                    ) {
                        passwordEnvVar = String(cfgBroker.passwordEnvVar).trim();
                    }
                } catch (_) {
                    /* noop */
                }
            }

            // The same as for the connection itself: the setting, or the standard TLS port. The
            // admin page has no field for it, so for the stored broker the stored setting counts.
            const tls = broker.tls ?? (isSavedBroker && saved.tls);
            if (tls || (!scheme && port === 8883)) scheme = 'mqtts';

            const brokerUrl = `${scheme || 'mqtt'}://${host}:${port}`;

            const options = {
                clientId: `posterrama_test_${Date.now()}`,
                clean: true,
                reconnectPeriod: 0,
                connectTimeout: 5000,
            };
            if (username) options.username = username;
            if (password) {
                options.password = password;
            } else if (passwordEnvVar) {
                const envPw = process.env[passwordEnvVar];
                if (envPw) {
                    options.password = String(envPw);
                }
            }
            if (scheme === 'mqtts') options.protocol = 'mqtts';
            // MQTT has no password without a username: the client would hang without an error
            if (!username) delete options.password;

            let finished = false;
            const timeoutMs = 5500;

            let client;
            try {
                const mqtt = require('mqtt');
                if (!mqtt || typeof mqtt.connect !== 'function') {
                    return res.status(502).json({
                        success: false,
                        connected: false,
                        broker: { host, port },
                        message: 'MQTT client library is unavailable',
                    });
                }
                client = mqtt.connect(brokerUrl, options);
            } catch (e) {
                return res.status(502).json({
                    success: false,
                    connected: false,
                    broker: { host, port },
                    message: e?.message || 'MQTT connection failed to start',
                });
            }

            if (!client || typeof client.on !== 'function') {
                return res.status(502).json({
                    success: false,
                    connected: false,
                    broker: { host, port },
                    message: 'MQTT connection failed to start',
                });
            }

            // A login that is refused has a number instead of a code: 4 or 5, in MQTT 5 134 or 135
            const problem = err => {
                const text = connectionProblem(
                    [4, 5, 134, 135].includes(err?.code) ? { status: 401 } : err,
                    { name: 'the broker', secret: 'user name or password', address: host, port }
                );
                return text[0].toUpperCase() + text.slice(1);
            };

            const finish = (ok, message, extra = {}) => {
                if (finished) return;
                finished = true;

                // The listeners stay: an error without a listener would stop the whole server
                try {
                    client.end?.(true);
                } catch (_) {
                    /* noop */
                }

                const status = ok ? 200 : 502;
                res.status(status).json({
                    success: ok,
                    connected: ok,
                    broker: { host, port },
                    message,
                    ...extra,
                });
            };

            const timer = setTimeout(() => {
                finish(false, problem({ code: 'ETIMEDOUT' }));
            }, timeoutMs);

            client.on('connect', () => {
                clearTimeout(timer);
                finish(true, `Connected to ${host}:${port}`);
            });

            client.on('error', err => {
                clearTimeout(timer);
                finish(false, problem(err));
            });
        })
    );

    /**
     * @swagger
     * /api/admin/mqtt/reconnect:
     *   post:
     *     summary: Reconnect MQTT bridge using current config
     *     description: Stops and restarts the in-process MQTT bridge so config changes take effect without restarting the server.
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Reconnect scheduled
     */
    router.post(
        '/api/admin/mqtt/reconnect',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (_req, res) => {
            try {
                if (typeof global.__restartMqttBridge === 'function') {
                    // Fire-and-forget: the bridge connect timeout can be up to 30s.
                    global.__restartMqttBridge('admin-reconnect');
                }
            } catch (e) {
                logger.warn('[Admin] MQTT reconnect trigger failed', {
                    error: e?.message || String(e),
                });
            }

            res.json({
                success: true,
                restarting: true,
                enabled: !!config?.mqtt?.enabled,
            });
        })
    );

    /**
     * @swagger
     * /api/admin/mqtt/status:
     *   get:
     *     summary: Get MQTT bridge status and statistics
     *     description: Returns real-time status of MQTT connection, statistics, and recent command history
     *     tags: ['Admin']
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: MQTT status retrieved successfully
     *       503:
     *         description: MQTT bridge not available
     */
    router.get(
        '/api/admin/mqtt/status',
        // @ts-ignore - Express router overload with middleware
        isAuthenticated,
        asyncHandler(async (req, res) => {
            const mqttBridge = global.__posterramaMqttBridge;

            // Reflect configured enablement even if the bridge failed to start.
            const cfgMqtt = config.mqtt || null;
            const enabledInConfig = !!(cfgMqtt && cfgMqtt.enabled);

            if (!enabledInConfig) {
                return res.json({
                    enabled: false,
                    connected: false,
                    message: 'MQTT integration is disabled in configuration',
                });
            }

            if (!mqttBridge) {
                return res.json({
                    enabled: true,
                    connected: false,
                    message:
                        'MQTT is enabled, but the bridge is not running. Check broker settings, then restart the server or use Test connection.',
                });
            }

            const stats = mqttBridge.getStats();
            const devices = await deviceStore.getAll();
            const onlineDevices = devices.filter(d => d.status === 'online');

            res.json({
                enabled: true,
                ...stats,
                deviceSummary: {
                    total: devices.length,
                    online: onlineDevices.length,
                    offline: devices.length - onlineDevices.length,
                    published: stats.devices_published || 0,
                },
            });
        })
    );

    return router;
};
