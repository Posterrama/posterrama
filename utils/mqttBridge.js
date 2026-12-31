/**
 * MQTT Bridge
 *
 * Bridges Posterrama device management to MQTT for Home Assistant integration.
 * Handles:
 * - Connection to MQTT broker
 * - Publishing device state
 * - Publishing Home Assistant Discovery configs
 * - Receiving and routing commands
 * - Availability tracking
 */

const crypto = require('crypto');
const os = require('os');
const path = require('path');
const mqtt = require('mqtt');
const EventEmitter = require('events');
const logger = require('./logger');
const capabilityRegistry = require('./capabilityRegistry');
const deviceStore = require('./deviceStore');
const { getLocalIPAddress } = require('../lib/utils-helpers');
const { createGoneScreens } = require('../lib/gone-screens');
const { LEGACY_TRANSITION_MAP } = require('./cinema-transition-compat');

// Entities that earlier versions published and that no longer exist
const RETIRED_ENTITIES = [
    { component: 'sensor', objectId: 'device_preset' },
    // The changes of the poster until 5.2, that others came for
    ...Object.keys(LEGACY_TRANSITION_MAP).map(name => ({
        component: 'switch',
        objectId: `settings_cinema_poster_cinematicTransitions_enabled_${name}`,
    })),
];

class MqttBridge extends EventEmitter {
    /**
     * @param {any} config - The MQTT settings
     * @param {{gone?: ReturnType<typeof createGoneScreens>}} [options] - gone: the deleted devices
     *   that Home Assistant still has to forget
     */
    constructor(config, { gone = createGoneScreens() } = {}) {
        super();
        this.gone = gone;
        this.client = null;
        this.connected = false;
        this.config = config || null;
        this.stats = {
            published: 0,
            errors: 0,
            messagesPublished: 0,
            messagesReceived: 0,
            commandsExecuted: 0,
            connectedAt: null,
            lastPublish: null,
        };
        this.deviceStates = new Map();
        this.discoveryPublished = new Set();
        this.discoveryFingerprints = new Map();
        this.pendingDevices = new Map(); // Newest version of devices that wait to be published
        this.publishing = new Map(); // Publish run per device
        this.lastCameraPoster = new Map(); // Track camera poster URLs to avoid duplicate publishes
        this.lastCameraPublishAt = new Map(); // Track last publish time to periodically refresh retained images
        this.cameraInFlight = new Map(); // Poster URL being published per device
        this.cameraFailures = new Map(); // Last failed poster per device
        this.commandHistory = []; // Last 50 commands
        this.maxCommandHistory = 50;
        this.startTime = Date.now();
    }

    /**
     * Both are on unless they are turned off: a configuration made in the admin holds only the
     * settings that were changed
     */
    _discoveryEnabled() {
        return this.config?.discovery?.enabled !== false;
    }

    _availabilityEnabled() {
        return this.config?.availability?.enabled !== false;
    }

    /**
     * Address at which Home Assistant reaches Posterrama
     */
    _publicUrl() {
        const config = require('../config/');
        // Earlier versions put the example text in every new configuration
        const text = [this.config?.externalUrl, config.config?.baseUrl]
            .map(url => String(url || '').trim())
            .find(url => url && url !== 'your-server-address');
        if (!text) return `http://${getLocalIPAddress()}:${config.port}`;
        return (/^https?:\/\//i.test(text) ? text : `http://${text}`).replace(/\/+$/, '');
    }

    _getSelectOptions(device, capability) {
        let options = capability.options;
        if (typeof capability.optionsGetter === 'function') {
            try {
                const next = capability.optionsGetter(device);
                if (Array.isArray(next) && next.length) options = next;
            } catch (e) {
                logger.debug('MQTT discovery optionsGetter failed', {
                    capabilityId: capability.id,
                    message: e?.message,
                });
            }
        }
        return Array.isArray(options)
            ? options.map(option => this._toHaOption(capability, option))
            : [];
    }

    /**
     * Home Assistant reads the state "none" as "no value", so that option is called "off" there
     */
    _toHaOption(capability, value) {
        return capability.entityType === 'select' && value === 'none' ? 'off' : value;
    }

    _fromHaOption(capability, value) {
        const isNone =
            capability.entityType === 'select' &&
            value === 'off' &&
            capability.options?.includes('none');
        return isNone ? 'none' : value;
    }

    /**
     * Home Assistant only sends values that it was offered, other senders can send anything
     */
    _checkValue(device, capability, value) {
        if (capability.entityType === 'number') {
            const min = capability.min || 0;
            const max = capability.max || 100;
            const number = ['number', 'string'].includes(typeof value) ? Number(value) : NaN;
            if (String(value).trim() === '' || !(number >= min && number <= max)) {
                throw new Error(`${capability.name} must be a number from ${min} to ${max}`);
            }
        }
        // Lists that are made on the spot (texts, users) are only suggestions
        if (capability.entityType === 'select' && !capability.optionsGetter) {
            const options = this._getSelectOptions(device, capability);
            if (!options.includes(this._toHaOption(capability, value))) {
                throw new Error(`${capability.name} must be one of: ${options.join(', ')}`);
            }
        }
    }

    /**
     * ON or OFF, as Home Assistant sends it. Other senders write it their own way; what is not
     * clear is refused, so that a screen never turns on by accident.
     */
    _switchValue(capability, value) {
        const text = String(value).trim().toUpperCase();
        if (['ON', 'TRUE', '1'].includes(text)) return 'ON';
        if (['OFF', 'FALSE', '0'].includes(text)) return 'OFF';
        throw new Error(`${capability.name} must be ON or OFF`);
    }

    /**
     * Initialize MQTT connection and setup
     */
    async init() {
        if (!this.config || !this.config.enabled) {
            logger.info('MQTT bridge disabled in configuration');
            return;
        }

        try {
            const { host, port } = this._brokerAddress();
            logger.info('Initializing MQTT bridge...', {
                broker: `${host}:${port}`,
                discovery: this._discoveryEnabled(),
            });

            // Initialize capability registry
            capabilityRegistry.init();

            // Connect to broker
            await this.connect();

            // Setup periodic state publishing
            this.startStatePublishing();

            // Device changes reach the bridge through onDeviceUpdate()/onDeviceDelete()
            if (this.connected) logger.info('MQTT bridge initialized successfully');
        } catch (error) {
            logger.error('Failed to initialize MQTT bridge:', error);
            this.stats.errors++;
            throw error;
        }
    }

    /**
     * Address of the broker. The host may be written as host, host:port, mqtt://host[:port] or
     * mqtts://host[:port], as in the connection test. Port 8883 means TLS.
     */
    _brokerAddress() {
        const broker = this.config?.broker;
        const settings = typeof broker === 'string' ? { host: broker } : broker || {};
        const text = String(settings.host || 'localhost').trim();
        let host = text;
        let port = Number(settings.port || this.config?.port || 1883);
        let scheme = settings.tls || this.config?.tls ? 'mqtts' : null;
        try {
            const url = new URL(text.includes('://') ? text : `mqtt://${text}`);
            if (/^(mqtts|ssl|tls):$/.test(url.protocol)) scheme = 'mqtts';
            else if (text.includes('://')) scheme = scheme || 'mqtt';
            host = url.hostname || text;
            port = Number(url.port) || port;
        } catch {
            // Not a URL, use as it is
        }
        return { scheme: scheme || (port === 8883 ? 'mqtts' : 'mqtt'), host, port };
    }

    /**
     * Connect to MQTT broker. Resolves when the first attempt has succeeded or failed: a broker
     * that is not up yet is no reason to give up, the client keeps trying in the background.
     */
    async connect() {
        return new Promise(resolve => {
            const { scheme, host, port } = this._brokerAddress();
            const brokerUrl = `${scheme}://${host}:${port}`;

            const options = /** @type {import('mqtt').IClientOptions} */ ({
                clientId: `posterrama_${Date.now()}`,
                clean: true,
                reconnectPeriod: 5000,
                reconnectOnConnackError: true, // Brokers can refuse logins while starting up
                connectTimeout: 30000,
                // Published by the broker when Posterrama disappears without saying goodbye
                will: {
                    topic: this._bridgeAvailabilityTopic(),
                    payload: Buffer.from('offline'),
                    qos: 1,
                    retain: true,
                },
            });

            // Add authentication if configured - support both structures
            const username = this.config.broker?.username || this.config.username;
            // A password entered in the admin panel wins, as in its connection test; the
            // environment variable is for setups that keep it out of the configuration
            const password =
                this.config.broker?.password ||
                this.config.password ||
                process.env[this.config.broker?.passwordEnvVar];

            if (username) {
                options.username = username;
            }

            // MQTT has no password without a username: the client would hang without an error
            if (username && password) {
                options.password = password;
            }

            logger.debug('Connecting to MQTT broker...', {
                url: brokerUrl,
                clientId: options.clientId,
            });

            this.client = mqtt.connect(brokerUrl, options);

            // Bind message handler IMMEDIATELY
            this.client.on('message', (topic, message) => {
                this.handleMessage(topic, message);
            });

            let attemptTimer = null;
            const firstAttemptDone = () => {
                clearTimeout(attemptTimer);
                resolve();
            };
            let failureLogged = false;

            this.client.on('connect', () => {
                this.connected = true;
                failureLogged = false;
                this.stats.connectedAt = new Date().toISOString();
                logger.info('MQTT broker connected', { broker: brokerUrl });

                // Subscribe to command topics
                this.subscribeToCommands();
                this._onConnected();

                firstAttemptDone();
            });

            this.client.on('error', error => {
                this.stats.errors++;
                if (failureLogged) {
                    logger.debug('MQTT connection error:', error);
                } else {
                    logger.error('MQTT connection error:', error);
                    if (!this.connected) logger.warn('MQTT broker unreachable, will keep trying');
                    failureLogged = true;
                }
                firstAttemptDone();
            });

            this.client.on('reconnect', () => {
                logger.debug('MQTT reconnecting...');
            });

            this.client.on('close', () => {
                if (this.connected) logger.warn('MQTT connection lost, reconnecting');
                this.connected = false;
            });

            this.client.on('offline', () => {
                this.connected = false;
            });

            attemptTimer = setTimeout(() => {
                logger.warn('MQTT broker does not respond yet, will keep trying');
                firstAttemptDone();
            }, require('../config/').getTimeout('mqttFirstConnect'));
            attemptTimer.unref?.();
        });
    }

    /**
     * Topic that tells whether Posterrama itself is connected
     */
    _bridgeAvailabilityTopic() {
        // Unique per installation: several can share a broker, and one that stops must not
        // take the displays of the others offline
        const installation = crypto
            .createHash('sha256')
            .update(`${os.hostname()}:${path.join(__dirname, '..')}`)
            .digest('hex')
            .slice(0, 12);
        return `${this.config.topicPrefix || 'posterrama'}/bridge/${installation}/availability`;
    }

    /**
     * Announce the bridge and publish everything again: the broker may have restarted and
     * forgotten what it knew.
     */
    async _onConnected() {
        this.deviceStates.clear();
        this.discoveryPublished.clear();
        this.lastCameraPoster.clear();
        this.lastCameraPublishAt.clear();
        try {
            await this.publish(this._bridgeAvailabilityTopic(), 'online', { qos: 1, retain: true });
            await this.publishAllDeviceStates();
            await this._removeGone();
        } catch (error) {
            logger.warn('Publishing after MQTT connect failed', { error: error?.message });
        }
    }

    /**
     * Subscribe to command topics
     */
    subscribeToCommands() {
        if (!this.client || !this.connected) return;

        const prefix = this.config.topicPrefix || 'posterrama';

        // Subscribe to all device commands
        const deviceCommandTopic = `${prefix}/device/+/command/#`;

        // Subscribe to broadcast commands
        const broadcastCommandTopic = `${prefix}/broadcast/command/#`;

        this.client.subscribe([deviceCommandTopic, broadcastCommandTopic], err => {
            if (err) {
                logger.error('Failed to subscribe to command topics:', err);
                this.stats.errors++;
            } else {
                logger.info('Subscribed to MQTT command topics', {
                    device: deviceCommandTopic,
                    broadcast: broadcastCommandTopic,
                });
            }
        });
    }

    /**
     * Handle incoming MQTT messages
     */
    async handleMessage(topic, message) {
        try {
            this.stats.messagesReceived++;

            const payload = message.toString();
            logger.debug('MQTT message received', { topic, payload });

            // Parse topic to extract device ID and capability
            const prefix = this.config.topicPrefix || 'posterrama';

            // Device command: posterrama/device/{deviceId}/command/{capabilityId}
            const deviceMatch = topic.match(new RegExp(`^${prefix}/device/([^/]+)/command/(.+)$`));
            if (deviceMatch) {
                const [, deviceId, capabilityId] = deviceMatch;
                await this.handleDeviceCommand(deviceId, capabilityId, payload);
                return;
            }

            // Broadcast command: posterrama/broadcast/command/{capabilityId}
            const broadcastMatch = topic.match(new RegExp(`^${prefix}/broadcast/command/(.+)$`));
            if (broadcastMatch) {
                const [, capabilityId] = broadcastMatch;
                await this.handleBroadcastCommand(capabilityId, payload);
                return;
            }

            logger.warn('Unknown MQTT topic pattern:', topic);
        } catch (error) {
            logger.error('Error handling MQTT message:', error);
            this.stats.errors++;
        }
    }

    /**
     * Handle command for a specific device
     */
    async handleDeviceCommand(deviceId, capabilityId, payload) {
        try {
            // Convert MQTT topic format (underscores) to capability ID format (dots)
            // e.g., "playback_next" -> "playback.next"
            const normalizedCapabilityId = capabilityId.replace(/_/g, '.');

            const capability = capabilityRegistry.get(normalizedCapabilityId);

            if (!capability) {
                logger.warn('Unknown capability in command', {
                    deviceId,
                    capabilityId: normalizedCapabilityId,
                });
                return;
            }

            const device = await deviceStore.getById(deviceId);
            if (!device) {
                // Deleted, or a display of another Posterrama on the same broker
                logger.debug('MQTT command for unknown device ignored', { deviceId });
                return;
            }

            logger.debug('Executing MQTT command', {
                deviceId,
                capabilityId: normalizedCapabilityId,
                payload,
            });

            // Parse payload (might be JSON or simple string)
            let value = payload;
            try {
                const parsed = JSON.parse(payload);
                value = parsed?.value ?? parsed; // 0 and false are valid values
                // A text such as 1984 or true stays text
                if (capability.entityType === 'text' && typeof parsed !== 'object') value = payload;
            } catch {
                // Not JSON, use as-is
            }

            // Execute command handler
            this._checkValue(device, capability, value);
            value = this._fromHaOption(capability, value);
            if (capability.entityType === 'switch') value = this._switchValue(capability, value);
            const done = await capability.commandHandler(deviceId, value);

            // Setting handlers save the value and give no answer; false means nothing was sent
            if (done === false) {
                this._addToCommandHistory({
                    timestamp: new Date().toISOString(),
                    deviceId,
                    deviceName: device.name || deviceId,
                    capabilityId: capabilityId,
                    capabilityName: capability.name,
                    payload: value,
                    error: 'Screen is not connected',
                    success: false,
                });
                return;
            }

            this.stats.commandsExecuted++;

            // Add to command history
            this._addToCommandHistory({
                timestamp: new Date().toISOString(),
                deviceId,
                deviceName: device.name || deviceId,
                capabilityId: capabilityId,
                capabilityName: capability.name,
                payload: value,
                success: true,
            });

            logger.debug('Command executed successfully', {
                deviceId,
                capabilityId: normalizedCapabilityId,
            });
        } catch (error) {
            logger.error('Error executing device command:', error);
            this.stats.errors++;

            // Add failed command to history
            this._addToCommandHistory({
                timestamp: new Date().toISOString(),
                deviceId,
                capabilityId: capabilityId,
                error: error.message,
                success: false,
            });
        }
    }

    /**
     * Handle broadcast command to all devices
     */
    async handleBroadcastCommand(capabilityId, payload) {
        try {
            const deviceStore = require('./deviceStore');
            const devices = await deviceStore.getAll();

            logger.info('Executing broadcast command', {
                capabilityId,
                deviceCount: devices.length,
            });

            for (const device of devices) {
                await this.handleDeviceCommand(device.id, capabilityId, payload);
            }
        } catch (error) {
            logger.error('Error executing broadcast command:', error);
            this.stats.errors++;
        }
    }

    /**
     * Publish device state to MQTT
     */
    async publishDeviceState(device) {
        if (!this.client || !this.connected) return;

        try {
            const prefix = this.config.topicPrefix || 'posterrama';
            const stateTopic = `${prefix}/device/${device.id}/state`;

            // Build state payload
            const state = {
                device_id: device.id,
                name: device.name || device.id,
                location: device.location || '',
                status: device.status || 'unknown',
                mode: device.clientInfo?.mode || device.currentState?.mode || 'screensaver',
                paused: device.currentState?.paused || false,
                pinned: device.currentState?.pinned || false,
                powered_off: device.currentState?.poweredOff || false,
                media_id: device.currentState?.mediaId || null,
                pin_media_id: device.currentState?.pinMediaId || null,
                last_seen: device.lastSeenAt || null,
            };

            // Add capability-specific state values
            const capabilities = capabilityRegistry.getAvailableCapabilities(device);
            for (const cap of capabilities) {
                if (cap.stateGetter) {
                    try {
                        const value = this._toHaOption(cap, cap.stateGetter(device));
                        state[cap.id] = value;
                    } catch (error) {
                        logger.error(`Error getting state for ${cap.id}:`, error);
                    }
                }
            }

            // Check if state changed (avoid unnecessary publishes)
            // Exclude last_seen from comparison since it updates every heartbeat
            const stateForComparison = { ...state };
            delete stateForComparison.last_seen;
            const stateKey = JSON.stringify(stateForComparison);
            if (this.deviceStates.get(device.id) === stateKey) {
                logger.debug('Device state unchanged (excluding last_seen), skipping publish', {
                    deviceId: device.id,
                });
                return; // No change, skip publish
            }

            // Publish state
            await this.publish(stateTopic, JSON.stringify(state), { qos: 1, retain: true });

            this.deviceStates.set(device.id, stateKey);
            this.stats.lastPublish = new Date().toISOString();
            logger.debug('Published device state', { deviceId: device.id, topic: stateTopic });
        } catch (error) {
            logger.error('Error publishing device state:', error);
            this.stats.errors++;
        }
    }

    /**
     * Publish availability status for a device
     */
    async publishDeviceAvailability(device) {
        if (!this.client || !this.connected) return;
        if (!this._availabilityEnabled()) return;

        try {
            const prefix = this.config.topicPrefix || 'posterrama';
            const availTopic = `${prefix}/device/${device.id}/availability`;

            const timeout = this.config.availability?.timeout || 60;
            const lastSeen = device.lastSeenAt ? new Date(device.lastSeenAt) : null;
            const now = new Date();

            let payload = 'offline';
            if (lastSeen && (now.getTime() - lastSeen.getTime()) / 1000 < timeout) {
                payload = 'online';
            }

            await this.publish(availTopic, payload, { qos: 1, retain: true });
        } catch (error) {
            logger.error('Error publishing availability:', error);
            this.stats.errors++;
        }
    }

    /**
     * Publish camera state - hybrid approach:
     * 1. Binary image to camera topic (for thumbnail)
     * 2. URL with timestamp to state topic (for auto-refresh)
     */
    async publishCameraState(device) {
        if (!this.client || !this.connected) return;

        let inFlightPoster = null;
        try {
            const prefix = this.config.topicPrefix || 'posterrama';
            const cameraTopic = `${prefix}/device/${device.id}/camera`;
            const stateTopic = `${prefix}/device/${device.id}/camera/state`;

            // Get the poster URL from device state
            const posterUrl = device.currentState?.posterUrl;
            if (!posterUrl) {
                logger.debug('No poster URL available for camera state', { deviceId: device.id });
                return;
            }

            // Avoid unnecessary publishes, but periodically refresh the retained image so HA
            // always has something to show (e.g., after HA restart or discovery republish).
            const now = Date.now();
            const minRepublishMs = 5 * 60 * 1000; // 5 minutes
            const lastPoster = this.lastCameraPoster.get(device.id);
            const lastPublishedAt = this.lastCameraPublishAt.get(device.id) || 0;
            const shouldRepublish = now - lastPublishedAt >= minRepublishMs;
            if (lastPoster === posterUrl && !shouldRepublish) {
                logger.debug('Camera state unchanged, skipping publish', {
                    deviceId: device.id,
                });
                return;
            }
            // One attempt at a time per poster, and a pause after a failed one
            const failure = this.cameraFailures.get(device.id);
            if (
                this.cameraInFlight.get(device.id) === posterUrl ||
                (failure?.posterUrl === posterUrl && now - failure.at < 30 * 1000)
            ) {
                return;
            }
            this.cameraInFlight.set(device.id, posterUrl);
            inFlightPoster = posterUrl;

            // Build full image URL
            const config = require('../config/');
            const axios = require('axios');
            let imageUrl;

            if (posterUrl.startsWith('/')) {
                // Local path - fetch from localhost for binary, use external URL for HA
                const localUrl = `http://localhost:${config.port}${posterUrl}`;
                imageUrl = `${this._publicUrl()}${posterUrl}`;

                // Fetch image for MQTT camera publishing (base64)
                logger.debug('Fetching camera image for thumbnail...', {
                    deviceId: device.id,
                    url: localUrl.substring(0, 80),
                });

                // @ts-ignore - axios.get exists but TypeScript doesn't recognize require('axios') type
                const response = await axios.get(localUrl, {
                    responseType: 'arraybuffer',
                    timeout: 5000,
                    headers: {
                        'User-Agent': 'Posterrama-MQTT-Bridge/3.0.0',
                    },
                });

                // Publish base64 image (retain so HA has the last poster immediately)
                const imageBuffer = Buffer.from(response.data);
                const base64 = imageBuffer.toString('base64');
                await this.publish(cameraTopic, base64, { qos: 0, retain: true });

                logger.debug('Published camera image (base64)', {
                    deviceId: device.id,
                    size: Math.round(imageBuffer.length / 1024) + 'KB',
                });
            } else if (posterUrl.startsWith('http')) {
                // Already a full URL.
                // Don't fetch it here: (a) it may be unreachable from the server and
                // (b) tests should not depend on network. We still publish camera/state.
                imageUrl = posterUrl;
            } else {
                logger.warn('Invalid poster URL format', { posterUrl });
                return;
            }

            // Add cache-busting timestamp as query parameter
            const timestamp = Date.now();
            const separator = imageUrl.includes('?') ? '&' : '?';
            const imageUrlWithCacheBust = `${imageUrl}${separator}_t=${timestamp}`;

            // Publish state with URL for auto-refresh
            const statePayload = JSON.stringify({
                imageUrl: imageUrlWithCacheBust, // HA will fetch this URL
                updated: timestamp,
                posterUrl: posterUrl, // Original path for reference
            });

            await this.publish(stateTopic, statePayload, { qos: 0, retain: true });

            // Only now: a poster that could not be fetched or published must be tried again
            this.lastCameraPoster.set(device.id, posterUrl);
            this.lastCameraPublishAt.set(device.id, Date.now());

            logger.debug('Published camera state (thumbnail + URL)', {
                deviceId: device.id,
                imageUrl: imageUrlWithCacheBust.substring(0, 80) + '...',
            });
        } catch (error) {
            logger.error('Error publishing camera state:', {
                error: error.message,
                deviceId: device.id,
            });
            this.stats.errors++;
            this.cameraFailures.set(device.id, {
                posterUrl: device.currentState?.posterUrl,
                at: Date.now(),
            });
        } finally {
            if (inFlightPoster && this.cameraInFlight.get(device.id) === inFlightPoster) {
                this.cameraInFlight.delete(device.id);
            }
        }
    }

    /**
     * Publish Home Assistant Discovery configuration for a device
     */
    async publishDiscovery(device) {
        if (!this.client || !this.connected) return;
        if (!this._discoveryEnabled()) {
            logger.debug('⏭️  Skipping discovery - discovery.enabled is false', {
                deviceId: device.id,
            });
            return;
        }

        try {
            const topicPrefix = this.config.topicPrefix || 'posterrama';
            const discoveryPrefix = this.config.discovery?.prefix || 'homeassistant';

            const allCapabilities = capabilityRegistry.getAllCapabilities();
            const availableCapabilities = capabilityRegistry.getAvailableCapabilities(device);
            const availableIds = new Set(availableCapabilities.map(c => c.id));
            const skippedCount = allCapabilities.length - availableCapabilities.length;

            // Compute a lightweight fingerprint so we can republish only when
            // (a) availability changes, (b) dynamic option lists change or (c) it gets another name.
            const mode = device.clientInfo?.mode || device.currentState?.mode || null;
            const fingerprintObj = {
                name: device.name || null,
                mode,
                available: availableCapabilities.map(cap => {
                    if (cap.entityType === 'select') {
                        return { id: cap.id, t: 'select', o: this._getSelectOptions(device, cap) };
                    }
                    if (cap.entityType === 'text') {
                        return { id: cap.id, t: 'text', p: cap.pattern || '.*' };
                    }
                    return { id: cap.id, t: cap.entityType };
                }),
            };
            const fingerprint = JSON.stringify(fingerprintObj);
            const prevFingerprint = this.discoveryFingerprints.get(device.id);
            if (this.discoveryPublished.has(device.id) && prevFingerprint === fingerprint) {
                logger.debug('⏭️  Skipping discovery - unchanged', {
                    deviceId: device.id,
                });
                return;
            }

            logger.debug('Publishing Home Assistant discovery', {
                deviceId: device.id,
                mode,
                availableCapabilities: availableCapabilities.length,
                totalCapabilities: allCapabilities.length,
                skippedCapabilities: skippedCount,
            });

            // Publish only available capabilities
            for (const cap of availableCapabilities) {
                const discoveryConfig = this.buildDiscoveryConfig(device, cap, topicPrefix);
                const component = this.getHomeAssistantComponent(cap.entityType);
                const objectId = cap.id.replace(/\./g, '_');
                const discoveryTopic = `${discoveryPrefix}/${component}/posterrama_${device.id}/${objectId}/config`;

                await this.publish(discoveryTopic, JSON.stringify(discoveryConfig), {
                    qos: 1,
                    retain: true,
                });

                // Commented out to reduce log noise - summary is logged below
                // logger.debug('Published discovery config', {
                //     deviceId: device.id,
                //     capability: cap.id,
                //     category: cap.category,
                //     topic: discoveryTopic,
                // });
            }

            // Explicitly unpublish unavailable capabilities to ensure they're removed from HA
            for (const cap of allCapabilities) {
                if (!availableIds.has(cap.id)) {
                    const component = this.getHomeAssistantComponent(cap.entityType);
                    const objectId = cap.id.replace(/\./g, '_');
                    const discoveryTopic = `${discoveryPrefix}/${component}/posterrama_${device.id}/${objectId}/config`;

                    await this.publish(discoveryTopic, '', {
                        qos: 1,
                        retain: true,
                    });

                    // Commented out to reduce log noise - summary is logged below
                    // logger.debug('� Unpublished unavailable capability', {
                    //     deviceId: device.id,
                    //     capability: cap.id,
                    //     reason: 'availableWhen check failed',
                    // });
                }
            }

            // Entities of earlier versions would otherwise stay in Home Assistant forever
            for (const { component, objectId } of RETIRED_ENTITIES) {
                await this.publish(
                    `${discoveryPrefix}/${component}/posterrama_${device.id}/${objectId}/config`,
                    '',
                    { qos: 1, retain: true }
                );
            }

            this.discoveryPublished.add(device.id);
            this.discoveryFingerprints.set(device.id, fingerprint);

            // Force a fresh camera publish after discovery changes so HA camera isn't blank.
            this.lastCameraPoster.delete(device.id);
            this.lastCameraPublishAt.delete(device.id);
            logger.debug('Discovery publishing completed', {
                deviceId: device.id,
                published: availableCapabilities.length,
                unpublished: skippedCount,
            });

            // Immediately publish state after discovery so switches show correct state
            await this.publishDeviceState(device);

            // Ensure HA camera gets an image after discovery republish
            await this.publishCameraState(device);
        } catch (error) {
            logger.error('Error publishing discovery:', error);
            this.stats.errors++;
            return false;
        }
    }

    /**
     * Force republish discovery for a device (clears cache first). Answers false when it failed.
     */
    async republishDiscovery(device) {
        this.discoveryPublished.delete(device.id);
        this.discoveryFingerprints.delete(device.id);
        return this.publishDiscovery(device);
    }

    /**
     * Remove every entity of a device from Home Assistant: an empty retained message does that
     */
    async _withdrawEntities(deviceId) {
        const discoveryPrefix = this.config.discovery?.prefix || 'homeassistant';
        // All at once: waiting for each answer takes too long with a broker far away
        await Promise.all(
            capabilityRegistry.getAllCapabilities().map(cap => {
                const component = this.getHomeAssistantComponent(cap.entityType);
                const objectId = cap.id.replace(/\./g, '_');
                return this.publish(
                    `${discoveryPrefix}/${component}/posterrama_${deviceId}/${objectId}/config`,
                    '',
                    { qos: 1, retain: true }
                );
            })
        );
    }

    /**
     * Clear the retained messages of a deleted device
     */
    _clearRetained(deviceId) {
        const base = `${this.config?.topicPrefix || 'posterrama'}/device/${deviceId}`;
        for (const topic of ['state', 'availability', 'camera', 'camera/state']) {
            this.publish(`${base}/${topic}`, '', { qos: 1, retain: true }).catch(error =>
                logger.debug('Failed to clear retained topic', { topic, error: error.message })
            );
        }
    }

    /**
     * Remove the devices that were deleted while the broker was away or MQTT was off
     */
    async _removeGone() {
        for (const deviceId of this.gone.list()) {
            // It can be back, from a backup
            if (!(await deviceStore.getById(deviceId))) {
                await this._withdrawEntities(deviceId);
                this._clearRetained(deviceId);
            }
            this.gone.remove(deviceId);
        }
    }

    /**
     * Remove what this connection announced, after discovery is turned off
     */
    async _withdrawAnnounced() {
        await Promise.allSettled([...this.publishing.values()]);
        await Promise.all([...this.discoveryPublished].map(id => this._withdrawEntities(id)));
        this.discoveryPublished.clear();
    }

    /**
     * A broker that does not answer may not hold up a restart. Answers whether the work was done.
     */
    async _inTime(work) {
        let timer;
        const limit = new Promise(resolve => {
            timer = setTimeout(resolve, require('../config/').getTimeout('mqttDisconnect'), false);
        });
        const done = work.then(
            () => true,
            () => false
        );
        const inTime = await Promise.race([done, limit]);
        clearTimeout(timer);
        return inTime;
    }

    /**
     * Unpublish ALL capabilities for a device, so that a republish starts from scratch
     */
    async unpublishAllCapabilities(device) {
        if (!this.client || !this.connected) return;
        if (!this._discoveryEnabled()) return;

        try {
            logger.debug('Unpublishing all capabilities for mode change', {
                deviceId: device.id,
            });

            await this._withdrawEntities(device.id);

            logger.debug('All capabilities unpublished', {
                deviceId: device.id,
            });
        } catch (error) {
            logger.error('Error unpublishing all capabilities:', error);
            this.stats.errors++;
        }
    }

    /**
     * Unpublish Home Assistant Discovery configuration for a deleted device
     * Sends empty payload with retain flag to remove all entities
     */
    async unpublishDiscovery(device) {
        if (!this.client || !this.connected) return this.gone.add(device.id);

        // Also when discovery is off: the entities may be from the time that it was on
        try {
            logger.info('Removing Home Assistant discovery for deleted device', {
                deviceId: device.id,
            });

            await this._withdrawEntities(device.id);

            // Remove from tracking
            this.discoveryPublished.delete(device.id);
            this.discoveryFingerprints.delete(device.id);

            logger.info('Device removed from Home Assistant', {
                deviceId: device.id,
                name: device.name,
            });
        } catch (error) {
            // The connection was lost halfway: again at the next one
            this.gone.add(device.id);
            logger.error('Error unpublishing discovery:', error);
            this.stats.errors++;
        }
    }

    /**
     * Build Home Assistant Discovery configuration
     */
    buildDiscoveryConfig(device, capability, topicPrefix) {
        const packageJson = require('../package.json');

        // Create unique object_id using first 8 chars of device ID
        // This ensures entities are unique per device
        // Format: {capability}_{deviceShort} -> e.g., "camera_preview_ae4b77cb"
        const deviceShortId = this._getDeviceShortId(device.id);
        const entityName = `${capability.id.replace(/\./g, '_')}_${deviceShortId}`;

        const baseConfig = {
            // Entity id with the device short ID, unique per device. Home Assistant 2026.4 and
            // later only read default_entity_id, versions before 2025.10 only object_id.
            default_entity_id: `${this.getHomeAssistantComponent(capability.entityType)}.${entityName}`,
            object_id: entityName,
            name: capability.name, // Short name without device prefix
            unique_id: `posterrama_${device.id}_${capability.id}`,
            device: {
                identifiers: [`posterrama_${device.id}`],
                name: device.name || `Posterrama ${device.id}`,
                manufacturer: 'Posterrama',
                model: 'Media Display',
                sw_version: packageJson.version,
            },
        };

        // Add entity_category based on capability category
        // 'mode' stays as main entity, 'settings' goes to configuration section
        if (capability.category === 'settings') {
            baseConfig.entity_category = 'config';
        } else if (capability.category === 'diagnostic' || capability.category === 'sensor') {
            baseConfig.entity_category = 'diagnostic';
        }
        // 'mode' and 'camera' categories get no entity_category = they appear as main controls

        // Add availability topic if enabled
        if (this._availabilityEnabled()) {
            baseConfig.availability = [
                { topic: `${topicPrefix}/device/${device.id}/availability` },
                { topic: this._bridgeAvailabilityTopic() },
            ];
            baseConfig.availability_mode = 'all';
        }

        const objectId = capability.id.replace(/\./g, '_');
        const commandTopic = `${topicPrefix}/device/${device.id}/command/${objectId}`;
        const stateTopic = `${topicPrefix}/device/${device.id}/state`;

        // Entity-type specific configuration
        switch (capability.entityType) {
            case 'button':
                return {
                    ...baseConfig,
                    command_topic: commandTopic,
                    icon: capability.icon,
                    payload_press: '{}',
                };

            case 'switch':
                return {
                    ...baseConfig,
                    state_topic: stateTopic,
                    value_template: `{{ value_json['${capability.id}'] | default(false) }}`,
                    command_topic: commandTopic,
                    payload_on: 'ON',
                    payload_off: 'OFF',
                    state_on: true,
                    state_off: false,
                    icon: capability.icon,
                };

            case 'select': {
                const options = this._getSelectOptions(device, capability);
                // A text such as Mark's Cinema would end the quotes around it
                const fallbackOpt = String(options[0] ?? '').replace(/[\\']/g, '\\$&');
                return {
                    ...baseConfig,
                    state_topic: stateTopic,
                    value_template: `{{ value_json['${capability.id}'] | default('${fallbackOpt}') }}`,
                    command_topic: commandTopic,
                    options: options || [],
                    icon: capability.icon,
                };
            }

            case 'number':
                return {
                    ...baseConfig,
                    state_topic: stateTopic,
                    value_template: `{{ value_json['${capability.id}'] | default(${capability.min || 0}) }}`,
                    command_topic: commandTopic,
                    min: capability.min || 0,
                    max: capability.max || 100,
                    step: capability.step || 1,
                    unit_of_measurement: capability.unit || '',
                    icon: capability.icon,
                };

            case 'text':
                return {
                    ...baseConfig,
                    state_topic: stateTopic,
                    value_template: `{{ value_json['${capability.id}'] | default('') }}`,
                    command_topic: commandTopic,
                    mode: 'text',
                    pattern: capability.pattern || '.*',
                    icon: capability.icon,
                };

            case 'camera': {
                // MQTT Camera discovery: Home Assistant expects `topic` for the image payload.
                // Keep `image_topic` as well for backwards compatibility.
                const cameraTopic = `${topicPrefix}/device/${device.id}/camera`;
                const cameraStateTopic = `${topicPrefix}/device/${device.id}/camera/state`;
                return {
                    ...baseConfig,
                    topic: cameraTopic,
                    image_topic: cameraTopic,
                    image_encoding: 'b64',
                    content_type: 'image/jpeg',
                    json_attributes_topic: cameraStateTopic, // Metadata with timestamp
                    icon: capability.icon,
                };
            }

            case 'sensor': {
                const sensorConfig = {
                    ...baseConfig,
                    state_topic: stateTopic,
                    value_template: `{{ value_json['${capability.id}'] | default('unknown') }}`,
                    icon: capability.icon,
                };

                // Add optional sensor fields
                const config = /** @type {any} */ (sensorConfig);
                if (capability.unitOfMeasurement) {
                    config.unit_of_measurement = capability.unitOfMeasurement;
                }
                if (capability.deviceClass) {
                    config.device_class = capability.deviceClass;
                }

                return sensorConfig;
            }

            default:
                return baseConfig;
        }
    }

    /**
     * Map entity type to Home Assistant component
     */
    getHomeAssistantComponent(entityType) {
        const mapping = {
            button: 'button',
            switch: 'switch',
            select: 'select',
            number: 'number',
            text: 'text',
            sensor: 'sensor',
            camera: 'camera',
        };
        return mapping[entityType] || 'sensor';
    }

    /**
     * Start periodic state publishing
     */
    startStatePublishing() {
        // Periodic publishing as backup - event-driven updates are already real-time
        // Default 30s is fine since device:updated/patched events trigger immediate publishes
        const interval = (this.config.publishInterval || 30) * 1000;

        this.publishTimer = setInterval(async () => {
            await this.publishAllDeviceStates();
        }, interval);

        logger.info(`⏰ State publishing started (interval: ${interval / 1000}s)`);
    }

    /**
     * Publish state for all devices
     */
    async publishAllDeviceStates() {
        if (!this.connected) return;

        try {
            const deviceStore = require('./deviceStore');
            const devices = await deviceStore.getAll();

            for (const device of devices) {
                await this.onDeviceUpdate(device);
            }

            this.stats.lastPublish = new Date().toISOString();
        } catch (error) {
            logger.error('Error publishing all device states:', error);
            this.stats.errors++;
        }
    }

    /**
     * Publish to MQTT topic
     */
    async publish(topic, message, options = {}) {
        return new Promise((resolve, reject) => {
            if (!this.client || !this.connected) {
                reject(new Error('MQTT client not connected'));
                return;
            }

            this.client.publish(topic, message, options, err => {
                if (err) {
                    reject(err);
                } else {
                    this.stats.messagesPublished++;
                    resolve();
                }
            });
        });
    }

    /**
     * Handle device update event from deviceStore
     */
    onDeviceUpdate(device) {
        // One run per device at a time, always with its newest version. Overlapping runs would
        // announce and withdraw the same entities over and over during a mode change.
        this.pendingDevices.set(device.id, device);
        if (!this.publishing.has(device.id)) {
            const run = this._publishPending(device.id).finally(() =>
                this.publishing.delete(device.id)
            );
            this.publishing.set(device.id, run);
        }
        return this.publishing.get(device.id);
    }

    async _publishPending(deviceId) {
        while (this.pendingDevices.has(deviceId)) {
            const device = this.pendingDevices.get(deviceId);
            this.pendingDevices.delete(deviceId);
            // Entities first: a mode change adds and removes some of them
            await this.publishDiscovery(device);
            await this.publishDeviceState(device);
            await this.publishDeviceAvailability(device);
            await this.publishCameraState(device);
        }
    }

    /**
     * Handle device deletion event from deviceStore
     */
    async onDeviceDelete(device) {
        this.pendingDevices.delete(device.id);
        await this.publishing.get(device.id);

        // Remove all Home Assistant discovery configs for this device
        await this.unpublishDiscovery(device);

        if (this.connected) this._clearRetained(device.id);

        // Clean up tracking
        this.deviceStates.delete(device.id);
        this.cameraFailures.delete(device.id);
        this.discoveryFingerprints.delete(device.id);
        this.lastCameraPoster.delete(device.id);
        this.lastCameraPublishAt.delete(device.id);

        logger.info('Device cleanup complete', {
            deviceId: device.id,
            name: device.name,
        });
    }

    /**
     * Get current statistics
     */
    getStats() {
        const uptime = this.startTime ? Math.floor((Date.now() - this.startTime) / 1000) : 0;

        const { host, port } = this._brokerAddress();

        return {
            ...this.stats,
            connected: this.connected,
            devices_published: this.deviceStates.size,
            discoveries_published: this.discoveryPublished.size,
            uptime_seconds: uptime,
            broker: {
                host,
                port,
                username: this.config?.broker?.username || this.config?.username || null,
            },
            discovery: {
                enabled: this.config?.discovery?.enabled !== false,
                prefix: this.config?.discovery?.prefix || 'homeassistant',
            },
            topicPrefix: this.config?.topicPrefix || 'posterrama',
            commandHistory: this.commandHistory.slice(-20), // Last 20 commands for status display
        };
    }

    /**
     * Add command to history (keep last N commands)
     */
    _addToCommandHistory(command) {
        this.commandHistory.push(command);

        // Keep only last N commands
        if (this.commandHistory.length > this.maxCommandHistory) {
            this.commandHistory = this.commandHistory.slice(-this.maxCommandHistory);
        }
    }

    /**
     * Shutdown MQTT bridge
     * @param {Object} [options]
     * @param {boolean} [options.withdraw] - Also remove the screens from Home Assistant
     */
    async shutdown({ withdraw = false } = {}) {
        logger.info('Shutting down MQTT bridge...');

        if (this.publishTimer) {
            clearInterval(this.publishTimer);
            this.publishTimer = null;
        }

        if (withdraw && this.client && this.connected) {
            const done = await this._inTime(this._withdrawAnnounced());
            if (!done) logger.warn('Could not remove all screens from Home Assistant');
        }

        if (this.client) {
            // A clean disconnect does not trigger the will
            const answers =
                this.connected &&
                (await this._inTime(
                    this.publish(this._bridgeAvailabilityTopic(), 'offline', {
                        qos: 1,
                        retain: true,
                    })
                ));
            await new Promise(resolve => {
                // Without force, end() waits for every answer of the broker, however long
                this.client.end(!answers, {}, () => {
                    logger.info('MQTT client disconnected');
                    resolve();
                });
            });
            this.client = null;
        }

        this.connected = false;
    }

    /**
     * Get short device ID for entity naming (first 8 chars)
     */
    _getDeviceShortId(deviceId) {
        return deviceId.substring(0, 8).replace(/-/g, '').toLowerCase();
    }
}

module.exports = MqttBridge;
