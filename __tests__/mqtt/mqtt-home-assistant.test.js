/**
 * What Home Assistant and other MQTT clients see, with the real list of entities: what is
 * announced and withdrawn, which commands are taken, and the address of the poster.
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
const mockDevices = [];
jest.mock('../../utils/deviceStore', () => ({
    getAll: async () => mockDevices,
    getById: async id => mockDevices.find(d => d.id === id) || null,
    patchDevice: jest.fn(),
    deviceEvents: new (require('events'))(),
}));
jest.mock('../../utils/wsHub', () => ({
    isConnected: () => false,
    sendCommand: jest.fn(),
    sendApplySettings: () => false,
}));

const mqtt = require('mqtt');
const axios = require('axios');
const config = require('../../config/');
const deviceStore = require('../../utils/deviceStore');
const wsHub = require('../../utils/wsHub');
const MqttBridge = require('../../utils/mqttBridge');
const { restartMqttBridge, stopMqttBridge } = require('../../lib/mqtt-bridge-manager');

/** Keeps the retained messages, as a broker does */
class Broker extends EventEmitter {
    constructor() {
        super();
        this.retained = new Map();
        this.silent = false;
        this.subscribe = jest.fn();
        this.end = jest.fn((force, options, done) => done());
        setImmediate(() => this.emit('connect'));
    }
    publish(topic, payload, options, done) {
        if (this.silent) return;
        if (String(payload)) this.retained.set(topic, String(payload));
        else this.retained.delete(topic);
        done();
    }
    topics(text) {
        return [...this.retained.keys()].filter(topic => topic.includes(text));
    }
}

const flush = () => new Promise(resolve => setTimeout(resolve, 20));
const bare = { enabled: true, broker: { host: 'broker', port: 1883 } };

let broker;
let bridge;

const start = async (settings = {}) => {
    broker = new Broker();
    mqtt.connect.mockReturnValue(broker);
    bridge = new MqttBridge({ ...bare, ...settings });
    await bridge.init();
    await flush();
};

beforeEach(() => {
    jest.clearAllMocks();
    axios.get.mockResolvedValue({ data: Buffer.from('img') });
    wsHub.sendCommand.mockReturnValue(false);
    mockDevices.splice(0, Infinity, {
        id: 'd1',
        name: 'Hall',
        lastSeenAt: new Date().toISOString(),
        clientInfo: { mode: 'screensaver' },
        currentState: {},
    });
});

afterEach(async () => {
    await bridge?.shutdown();
    bridge = null;
});

describe('announcing screens', () => {
    test('works with only the settings that the admin saves', async () => {
        await start();
        const [topic] = broker.topics('homeassistant/select/posterrama_d1/mode_select');
        expect(JSON.parse(broker.retained.get(topic)).availability).toHaveLength(2);
        expect(broker.retained.get('posterrama/device/d1/availability')).toBe('online');
    });

    test('stays away when both are turned off', async () => {
        await start({ discovery: { enabled: false }, availability: { enabled: false } });
        expect(broker.topics('homeassistant/')).toEqual([]);
        expect(broker.topics('d1/availability')).toEqual([]);
        expect(broker.topics('d1/state')).toHaveLength(1);
    });

    test('a new name reaches every entity', async () => {
        await start();
        await bridge.onDeviceUpdate({ ...mockDevices[0], name: 'Landing' });
        const names = broker
            .topics('homeassistant/')
            .map(topic => JSON.parse(broker.retained.get(topic)).device.name);
        expect(names.length).toBeGreaterThan(20);
        expect(new Set(names)).toEqual(new Set(['Landing']));
    });

    test('a deleted screen leaves nothing behind, also when discovery is off by then', async () => {
        await start();
        expect(broker.topics('d1').length).toBeGreaterThan(20);
        bridge.config = { ...bridge.config, discovery: { enabled: false } };
        // Another mode than when it was announced
        await bridge.onDeviceDelete({ ...mockDevices[0], clientInfo: { mode: 'cinema' } });
        expect(broker.topics('d1')).toEqual([]);
    });
});

describe('turning "Screens appear by themselves" off', () => {
    const before = config.mqtt;
    let stopTimer;

    beforeEach(async () => {
        broker = new Broker();
        mqtt.connect.mockReturnValue(broker);
        config.mqtt = { ...bare };
        await restartMqttBridge('test');
        await flush();
        stopTimer = jest.spyOn(config, 'getTimeout');
    });
    afterEach(async () => {
        stopTimer.mockRestore();
        await stopMqttBridge('test');
        config.mqtt = before;
    });

    test('removes the screens from Home Assistant', async () => {
        expect(broker.topics('homeassistant/').length).toBeGreaterThan(20);
        config.mqtt = { ...bare, discovery: { enabled: false } };
        const old = broker;
        broker = new Broker();
        broker.retained = old.retained;
        mqtt.connect.mockReturnValue(broker);
        await restartMqttBridge('config-save');
        await flush();
        expect(broker.topics('homeassistant/')).toEqual([]);
        expect(broker.topics('d1/state')).toHaveLength(1);
    });

    test('keeps them at any other restart', async () => {
        await stopMqttBridge('shutdown');
        expect(broker.topics('homeassistant/').length).toBeGreaterThan(20);
    });

    test('does not wait forever for a broker that no longer answers', async () => {
        stopTimer.mockReturnValue(10);
        broker.silent = true;
        config.mqtt = { ...bare, discovery: { enabled: false } };
        await stopMqttBridge('test');
        expect(broker.end).toHaveBeenCalled();
    });
});
