/**
 * Connection behaviour of the MQTT bridge: a broker that is down at boot, reconnects,
 * the last will and camera images that fail to load.
 */
const EventEmitter = require('events');

jest.mock('mqtt', () => ({ connect: jest.fn() }));
jest.mock('axios', () => ({ get: jest.fn() }));
jest.mock('../../utils/logger', () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
}));
jest.mock('../../utils/capabilityRegistry', () => ({
    init: jest.fn(),
    getAvailableCapabilities: jest.fn(() => []),
    getAllCapabilities: jest.fn(() => []),
    get: jest.fn(),
}));
const mockDevices = [];
jest.mock('../../utils/deviceStore', () => ({
    getAll: jest.fn(async () => mockDevices),
    getById: jest.fn(),
    deviceEvents: new (require('events'))(),
}));

const mqtt = require('mqtt');
const axios = require('axios');
const deviceStore = require('../../utils/deviceStore');
const capabilityRegistry = require('../../utils/capabilityRegistry');
const MqttBridge = require('../../utils/mqttBridge');

class FakeClient extends EventEmitter {
    constructor() {
        super();
        this.published = [];
        this.subscribe = jest.fn((topics, cb) => cb && cb());
        this.end = jest.fn((force, opts, cb) => cb && cb());
    }
    publish(topic, payload, options, cb) {
        this.published.push({ topic, payload: String(payload), options });
        cb();
    }
    sent(topic) {
        return this.published.filter(m => m.topic === topic);
    }
}

const flush = () => new Promise(resolve => setTimeout(resolve, 20));
const STATE = 'posterrama/device/d1/state';
const BRIDGE = expect.stringMatching(/^posterrama\/bridge\/[0-9a-f]{12}\/availability$/);
const bridgeMessages = client =>
    client.published.filter(m => /^posterrama\/bridge\/.+\/availability$/.test(m.topic));

describe('MQTT bridge connection', () => {
    let bridge;
    let client;

    beforeEach(() => {
        jest.clearAllMocks();
        capabilityRegistry.getAvailableCapabilities.mockReturnValue([]);
        capabilityRegistry.getAllCapabilities.mockReturnValue([]);
        deviceStore.getAll.mockImplementation(async () => mockDevices);
        client = new FakeClient();
        mqtt.connect.mockReturnValue(client);
        mockDevices.splice(0, Infinity, {
            id: 'd1',
            name: 'Hall',
            lastSeenAt: new Date().toISOString(),
            currentState: {},
        });
        bridge = new MqttBridge({
            enabled: true,
            broker: { host: 'broker', port: 1883 },
            availability: { enabled: true, timeout: 60 },
        });
    });

    afterEach(() => bridge.shutdown());

    const start = async () => {
        const ready = bridge.init();
        client.emit('connect');
        await ready;
        await flush();
    };

    test('starts when the broker is down and publishes once it is up', async () => {
        const ready = bridge.init();
        client.emit('error', new Error('connect ECONNREFUSED'));
        client.emit('close');
        await expect(ready).resolves.toBeUndefined();
        expect(bridge.connected).toBe(false);
        expect(mqtt.connect).toHaveBeenCalledTimes(1);

        client.emit('connect');
        await flush();

        expect(client.sent(STATE)).toHaveLength(1);
        expect(bridgeMessages(client).at(-1)).toMatchObject({
            payload: 'online',
            options: { retain: true },
        });
    });

    test('an entered password wins from the environment variable', async () => {
        process.env.TEST_MQTT_PW = 'from-env';
        const broker = { host: 'b', port: 1883, username: 'u', passwordEnvVar: 'TEST_MQTT_PW' };
        try {
            for (const [changes, expected] of [
                [{ password: 'typed' }, 'typed'],
                [{ password: '' }, 'from-env'],
                [{ username: '' }, undefined], // Not allowed without a username
            ]) {
                const other = new MqttBridge({ enabled: true, broker: { ...broker, ...changes } });
                const ready = other.connect();
                client.emit('connect');
                await ready;
                expect(mqtt.connect.mock.calls.at(-1)[1].password).toBe(expected);
                await other.shutdown();
            }
        } finally {
            delete process.env.TEST_MQTT_PW;
        }
    });

    test.each([
        [{ host: 'b', port: 1884 }, 'mqtt://b:1884'],
        [{ host: 'b:1999', port: 1883 }, 'mqtt://b:1999'],
        [{ host: 'mqtt://b', port: 1883 }, 'mqtt://b:1883'],
        [{ host: 'mqtts://b', port: 8884 }, 'mqtts://b:8884'],
        [{ host: '10.0.0.1', port: 8883 }, 'mqtts://10.0.0.1:8883'],
        ['b', 'mqtt://b:1883'],
    ])('connects to %j like the connection test does', async (broker, url) => {
        const other = new MqttBridge({ enabled: true, broker });
        const ready = other.connect();
        client.emit('connect');
        await ready;
        expect(mqtt.connect.mock.calls.at(-1)[0]).toBe(url);
        await other.shutdown();
    });

    test('publishes everything again after a reconnect', async () => {
        await start();
        await bridge.onDeviceUpdate(mockDevices[0]);
        expect(client.sent(STATE)).toHaveLength(1); // unchanged

        client.emit('close');
        expect(bridge.connected).toBe(false);
        client.emit('connect');
        await flush();

        expect(client.sent(STATE)).toHaveLength(2);
    });

    test('announces every screen when it starts, so an update brings its new entities by itself', async () => {
        const added = { id: 'media.details', name: 'Details', entityType: 'sensor' };
        capabilityRegistry.getAllCapabilities.mockReturnValue([added]);
        capabilityRegistry.getAvailableCapabilities.mockReturnValue([added]);
        bridge.config.discovery = { enabled: true };
        await start();
        const announced = client.sent('homeassistant/sensor/posterrama_d1/media_details/config');
        expect(announced).toHaveLength(1);
        expect(announced[0].options.retain).toBe(true);
    });

    test('has a will, and says goodbye itself on a clean shutdown', async () => {
        await start();
        const { will } = mqtt.connect.mock.calls[0][1];
        expect(will).toMatchObject({ topic: BRIDGE, qos: 1, retain: true });
        expect(String(will.payload)).toBe('offline');

        await bridge.shutdown();
        expect(bridgeMessages(client).at(-1).payload).toBe('offline');
    });

    test('a mode change withdraws only what no longer applies, however many updates arrive', async () => {
        const clock = { id: 'clock', name: 'Clock', entityType: 'switch' };
        const layout = { id: 'layout', name: 'Layout', entityType: 'select', options: ['a'] };
        const mode = { id: 'mode', name: 'Mode', entityType: 'select', options: ['x', 'y'] };
        capabilityRegistry.getAllCapabilities.mockReturnValue([clock, layout, mode]);
        capabilityRegistry.getAvailableCapabilities.mockImplementation(device =>
            device.currentState.mode === 'wallart' ? [layout, mode] : [clock, mode]
        );
        bridge.config.discovery = { enabled: true };
        await start();
        client.published = [];

        const device = { ...mockDevices[0], currentState: { mode: 'wallart' } };
        await Promise.all([1, 2, 3, 4].map(() => bridge.onDeviceUpdate({ ...device })));

        const discovery = name =>
            client.published
                .filter(m => m.topic.endsWith(`/${name}/config`))
                .map(m => (m.payload ? 'announced' : 'withdrawn'));
        expect(discovery('clock')).toEqual(['withdrawn']);
        expect(discovery('layout')).toEqual(['announced']);
        expect(discovery('mode')).toEqual(['announced']);
    });

    test('names entities for old and new versions of Home Assistant', () => {
        const config = bridge.buildDiscoveryConfig(
            { id: 'abcd1234-5', name: 'Hall' },
            { id: 'mode.select', name: 'Mode', entityType: 'select', options: [] },
            'posterrama'
        );
        expect(config.object_id).toBe('mode_select_abcd1234');
        expect(config.default_entity_id).toBe('select.mode_select_abcd1234');
    });

    test('ignores commands for unknown displays and keeps text as text', async () => {
        const commandHandler = jest.fn();
        capabilityRegistry.get.mockReturnValue({
            id: 't',
            name: 'T',
            entityType: 'text',
            commandHandler,
        });
        deviceStore.getById.mockImplementation(async id => (id === 'd1' ? mockDevices[0] : null));

        await bridge.handleDeviceCommand('other', 't', 'x');
        expect(commandHandler).not.toHaveBeenCalled();
        await bridge.handleDeviceCommand('d1', 't', '1984');
        expect(commandHandler).toHaveBeenCalledWith('d1', '1984');
    });

    test('calls the option none "off", which Home Assistant would read as no value', async () => {
        const commandHandler = jest.fn();
        const shadow = {
            id: 'shadow',
            name: 'Shadow',
            entityType: 'select',
            options: ['none', 'glow'],
            stateGetter: () => 'none',
            commandHandler,
        };
        capabilityRegistry.get.mockReturnValue(shadow);
        capabilityRegistry.getAvailableCapabilities.mockReturnValue([shadow]);
        deviceStore.getById.mockResolvedValue(mockDevices[0]);
        await start();

        expect(bridge.buildDiscoveryConfig(mockDevices[0], shadow, 'p').options).toEqual([
            'off',
            'glow',
        ]);
        expect(JSON.parse(client.sent(STATE).at(-1).payload).shadow).toBe('off');
        await bridge.handleDeviceCommand('d1', 'shadow', 'off');
        expect(commandHandler).toHaveBeenCalledWith('d1', 'none');
    });

    test('entities are available only while both the device and the bridge are', () => {
        const config = bridge.buildDiscoveryConfig(
            mockDevices[0],
            { id: 'a.b', name: 'x', entityType: 'button' },
            'posterrama'
        );
        expect(config.availability.map(a => a.topic)).toEqual([
            'posterrama/device/d1/availability',
            BRIDGE,
        ]);
        expect(config.availability_mode).toBe('all');
    });

    test('does not listen to the device store itself', async () => {
        await start();
        expect(deviceStore.deviceEvents.listenerCount('device:updated')).toBe(0);
        expect(deviceStore.deviceEvents.listenerCount('device:patched')).toBe(0);
    });

    test('a deleted device leaves no retained messages behind', async () => {
        await start();
        await bridge.onDeviceDelete(mockDevices[0]);
        for (const topic of ['state', 'availability', 'camera', 'camera/state']) {
            expect(client.sent(`posterrama/device/d1/${topic}`).at(-1)).toMatchObject({
                payload: '',
                options: { retain: true },
            });
        }
    });

    test('a poster is loaded once while it is on its way', async () => {
        await start();
        const device = { ...mockDevices[0], currentState: { posterUrl: '/image?x=2' } };
        let finish;
        axios.get.mockReturnValue(new Promise(resolve => (finish = resolve)));

        const first = bridge.publishCameraState(device);
        await bridge.publishCameraState(device);
        await bridge.publishCameraState(device);
        expect(axios.get).toHaveBeenCalledTimes(1);

        finish({ data: Buffer.from('img') });
        await first;
        expect(client.sent('posterrama/device/d1/camera')).toHaveLength(1);
    });

    test('a poster that failed to load is tried again, on the right address', async () => {
        await start();
        const device = { ...mockDevices[0], currentState: { posterUrl: '/image?x=1' } };
        const camera = () => client.sent('posterrama/device/d1/camera');
        const now = jest.spyOn(Date, 'now');
        const base = 1e12;

        now.mockReturnValue(base);
        axios.get.mockRejectedValueOnce(new Error('503'));
        await bridge.publishCameraState(device);
        expect(camera()).toHaveLength(0);

        now.mockReturnValue(base + 10 * 1000);
        await bridge.publishCameraState(device);
        expect(axios.get).toHaveBeenCalledTimes(1); // short pause after a failure

        now.mockReturnValue(base + 31 * 1000);
        axios.get.mockResolvedValue({ data: Buffer.from('img') });
        await bridge.publishCameraState(device);
        expect(camera()).toHaveLength(1);

        const state = client.sent('posterrama/device/d1/camera/state').at(-1);
        expect(state.options.retain).toBe(true);
        expect(state.payload).not.toContain('192.168.10.20');
        expect(axios.get.mock.calls[0][0]).toBe(
            `http://localhost:${require('../../config/').port}/image?x=1`
        );

        await bridge.publishCameraState(device);
        expect(camera()).toHaveLength(1); // unchanged
        now.mockRestore();
    });
});
