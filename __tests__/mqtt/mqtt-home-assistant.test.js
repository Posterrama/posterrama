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
let mockNight = null;
jest.mock('../../lib/film-night-runner', () => ({
    ...jest.requireActual('../../lib/film-night-runner'),
    filmNight: () => mockNight,
}));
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

// In memory: the bridge of the server keeps them in a file
jest.mock('../../lib/gone-screens', () => ({
    createGoneScreens: () => jest.requireActual('../../lib/gone-screens').createGoneScreens(),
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
        this.delay = 0;
        this.subscribe = jest.fn();
        this.end = jest.fn((force, options, done) => done());
        setImmediate(() => this.emit('connect'));
    }
    publish(topic, payload, options, done) {
        if (this.silent) return;
        if (String(payload)) this.retained.set(topic, String(payload));
        else this.retained.delete(topic);
        if (this.delay) setTimeout(done, this.delay);
        else done();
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
        // The id of the bridge is made up of letters and digits, and can have these two in it as well
        expect(broker.topics('d1').filter(one => !one.includes('/bridge/'))).toEqual([]);
    });
});

describe('a screen that is deleted while Home Assistant cannot hear it', () => {
    const left = () => broker.topics('d1').filter(one => !one.includes('/bridge/'));

    test('is removed when the broker is back', async () => {
        await start();
        const [device] = mockDevices;
        broker.emit('close');
        mockDevices.length = 0;
        await bridge.onDeviceDelete(device);
        expect(left().length).toBeGreaterThan(20);
        broker.emit('connect');
        await flush();
        expect(left()).toEqual([]);
    });

    test('stays when it is there again by then', async () => {
        await start();
        broker.emit('close');
        await bridge.onDeviceDelete(mockDevices[0]);
        broker.emit('connect');
        await flush();
        expect(left().length).toBeGreaterThan(20);
    });

    test('is removed when MQTT is turned on again', async () => {
        const before = config.mqtt;
        const turn = async enabled => {
            const { retained } = broker;
            broker = new Broker();
            broker.retained = retained;
            mqtt.connect.mockReturnValue(broker);
            config.mqtt = { ...bare, enabled };
            await restartMqttBridge('test');
            await flush();
        };
        try {
            broker = new Broker();
            await turn(true);
            await turn(false);
            expect(left().length).toBeGreaterThan(20);
            const [device] = mockDevices.splice(0);
            deviceStore.deviceEvents.emit('device:deleted', device);
            await turn(true);
            expect(left()).toEqual([]);
        } finally {
            await stopMqttBridge('test');
            config.mqtt = before;
        }
    });
});

test('a text with an apostrophe is a template that Home Assistant can read', async () => {
    mockDevices[0].clientInfo.mode = 'cinema';
    mockDevices[0].settingsOverride = { cinema: { header: { text: "Mark's \\ Cinema" } } };
    await start();
    const [topic] = broker.topics('/settings_cinema_header_text/');
    const { options, value_template: template } = JSON.parse(broker.retained.get(topic));
    expect(options[0]).toBe("Mark's \\ Cinema");
    expect(template).toContain("default('Mark\\'s \\\\ Cinema')");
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
        // With force: the client waits forever for the answers otherwise
        expect(broker.end).toHaveBeenCalledWith(true, expect.anything(), expect.anything());
    });

    test('removes all of them in time, also when each answer takes a while', async () => {
        stopTimer.mockReturnValue(500);
        broker.delay = 50;
        config.mqtt = { ...bare, discovery: { enabled: false } };
        await stopMqttBridge('test');
        expect(broker.topics('homeassistant/')).toEqual([]);
        expect(broker.end).toHaveBeenCalledWith(false, expect.anything(), expect.anything());
    });
});

test.each([
    ['Mozilla/5.0 (Windows NT 10.0) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0', 'Edge'],
    ['Mozilla/5.0 (Windows NT 10.0) Chrome/64.0 Safari/537.36 Edge/17.17134', 'Edge'],
    ['Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0.0.0 Safari/537.36', 'Chrome'],
    ['Mozilla/5.0 (Macintosh) Version/17.0 Safari/605.1.15', 'Safari'],
])('%s is %s', async (userAgent, name) => {
    await start();
    await bridge.onDeviceUpdate({ ...mockDevices[0], clientInfo: { userAgent } });
    const state = JSON.parse(broker.retained.get('posterrama/device/d1/state'));
    expect(state['device.clientType']).toBe(name);
});

describe('commands', () => {
    const decoration = style => ({ cinema: { header: { typography: { decoration: style } } } });
    const send = async (what, value) => {
        await bridge.handleDeviceCommand('d1', what, value);
        return bridge.commandHistory.at(-1);
    };

    test.each([
        ['settings_transitionInterval', 'abc'],
        ['settings_transitionInterval', ''],
        ['settings_transitionInterval', 'null'],
        ['settings_transitionInterval', '4'],
        ['settings_transitionInterval', '99999'],
        ['settings_transitionEffect', 'bogus'],
        ['mode_select', 'bogus'],
        ['mode_select', '{}'],
    ])('%s does not take "%s"', async (what, value) => {
        await start();
        expect(await send(what, value)).toMatchObject({
            success: false,
            error: expect.stringMatching(/must be/),
        });
        expect(deviceStore.patchDevice).not.toHaveBeenCalled();
    });

    test.each([
        ['settings_transitionInterval', '300', { transitionIntervalSeconds: 300 }],
        ['settings_transitionInterval', '{"value": 5}', { transitionIntervalSeconds: 5 }],
        ['settings_transitionEffect', 'fade', { transitionEffect: 'fade' }],
        // The option none is called off in Home Assistant
        ['settings_cinema_header_typography_decoration', 'off', decoration('none')],
        ['settings_cinema_header_typography_decoration', 'none', decoration('none')],
        ['settings_cinema_header_typography_decoration', 'frame', decoration('frame')],
        // An own text does not have to be in the list
        [
            'settings_cinema_header_text',
            'Our cinema',
            { cinema: { header: { text: 'Our cinema' } } },
        ],
    ])('%s takes "%s"', async (what, value, saved) => {
        await start();
        expect(await send(what, value)).toMatchObject({ success: true });
        expect(deviceStore.patchDevice).toHaveBeenCalledWith('d1', {
            settingsOverride: expect.objectContaining(saved),
        });
    });

    test.each([
        ['ON', 'power.on'],
        ['on', 'power.on'],
        ['true', 'power.on'],
        ['1', 'power.on'],
        ['OFF', 'power.off'],
        ['off', 'power.off'],
        ['false', 'power.off'],
        ['0', 'power.off'],
        ['{"value": "OFF"}', 'power.off'],
    ])('the power switch takes "%s"', async (value, type) => {
        await start();
        await send('power_toggle', value);
        expect(wsHub.sendCommand.mock.calls).toEqual([['d1', { type, payload: {} }]]);
    });

    test.each(['', 'null', '{}', 'toggle', '2'])('a switch does not take "%s"', async value => {
        await start();
        expect(await send('power_toggle', value)).toMatchObject({
            success: false,
            error: 'Power must be ON or OFF',
        });
        expect(wsHub.sendCommand).not.toHaveBeenCalled();
    });

    describe('for film night', () => {
        const film = { key: 'plex-1', title: 'The Paper Moon Hotel', year: 2019 };
        const make = require('../../lib/film-night-runner');
        let night;
        let saves;
        beforeEach(async () => {
            const settings = { mediaServers: [], filmNight: { screens: ['d1', 'd2'] } };
            saves = [];
            night = make.createFilmNight({
                config: settings,
                save: async part => {
                    await flush();
                    saves.push(part);
                    Object.assign(settings.filmNight, part);
                },
                getSessions: () => [],
                getTitles: () => [],
                wsHub: /** @type {any} */ (wsHub),
                forgetAnswers() {},
            });
            mockNight = night;
            mockDevices.push({ ...mockDevices[0], id: 'd2', name: 'Attic' });
            await start();
        });
        afterEach(() => {
            night.close();
            mockNight = null;
        });

        test('ON leaves an evening that is planned as it is', async () => {
            const time = new Date(Date.now() + 5 * 3600000).toISOString().slice(11, 16);
            const { evening } = await night.start({ time, zone: 'UTC', film });
            expect(await send('filmNight_toggle', 'ON')).toMatchObject({ success: true });
            expect(night.status().evening).toMatchObject({ film, startsAt: evening.startsAt });
            await send('filmNight_toggle', 'OFF');
            expect(night.isOn()).toBe(false);
        });

        test('ON for every screen at once starts one evening', async () => {
            await bridge.handleBroadcastCommand('filmNight_toggle', 'ON');
            expect(saves).toHaveLength(1);
            await night.stop();
            saves.length = 0;
            await Promise.all(
                ['d1', 'd2'].map(id => bridge.handleDeviceCommand(id, 'filmNight_toggle', 'ON'))
            );
            expect(saves).toHaveLength(1);
            expect(night.isOn()).toBe(true);
        });
    });

    test('a command for a screen that is not there is not a success', async () => {
        await start();
        expect(await send('mgmt_reload', '{}')).toMatchObject({
            success: false,
            error: 'Screen is not connected',
        });
        expect(bridge.stats.commandsExecuted).toBe(0);
        expect(bridge.stats.errors).toBe(0);

        wsHub.sendCommand.mockReturnValueOnce(true);
        expect(await send('mgmt_reload', '{}')).toMatchObject({ success: true });
        expect(bridge.stats.commandsExecuted).toBe(1);
    });
});

describe('address of the poster', () => {
    const imageUrl = async () => {
        await bridge.publishCameraState({
            ...mockDevices[0],
            currentState: { posterUrl: '/image?x=1' },
        });
        return JSON.parse(broker.retained.get('posterrama/device/d1/camera/state')).imageUrl;
    };

    test.each([
        ['your-server-address', /^http:\/\/[\d.a-z]+:\d+\/image\?x=1&/],
        ['', /^http:\/\/[\d.a-z]+:\d+\/image\?x=1&/],
        ['https://posters.example.com/', /^https:\/\/posters\.example\.com\/image\?x=1&/],
        ['192.0.2.10:4000', /^http:\/\/192\.0\.2\.10:4000\/image\?x=1&/],
    ])('with externalUrl "%s"', async (externalUrl, expected) => {
        await start({ externalUrl });
        expect(await imageUrl()).toMatch(expected);
    });

    test('is the address from outside when only that is filled in', async () => {
        const before = config.config.baseUrl;
        try {
            config.config.baseUrl = 'https://posters.example.com';
            await start();
            expect(await imageUrl()).toMatch(/^https:\/\/posters\.example\.com\/image\?/);
            await bridge.shutdown();
            await start({ externalUrl: 'http://192.0.2.10:4000' });
            expect(await imageUrl()).toMatch(/^http:\/\/192\.0\.2\.10:4000\/image\?/);
        } finally {
            config.config.baseUrl = before;
        }
    });

    test('the switches of the screensaver are all kept, as in a scene', async () => {
        const [device] = mockDevices;
        deviceStore.patchDevice.mockImplementation(async (id, patch) => {
            await flush();
            Object.assign(device, patch);
        });
        await start();
        for (const one of ['showClock', 'showLogo', 'showMetadata', 'showRottenTomatoes'])
            broker.emit('message', `posterrama/device/d1/command/settings_${one}`, 'OFF');
        for (let i = 0; i < 4; i++) await flush();
        await flush();
        expect(device.settingsOverride).toEqual({
            clockWidget: false,
            showClearLogo: false,
            showMetadata: false,
            showRottenTomatoes: false,
        });
        deviceStore.patchDevice.mockReset();
    });

    test('many settings at once are all kept, as in a scene', async () => {
        const device = { id: 'dev-scene', name: 'Hall', clientInfo: { mode: 'cinema' } };
        mockDevices.push(device);
        deviceStore.patchDevice.mockImplementation(async (id, patch) => {
            await flush();
            Object.assign(device, patch);
        });
        const bridge = new MqttBridge(bare);
        await Promise.all([
            bridge.handleDeviceCommand('dev-scene', 'mode_select', 'cinema'),
            bridge.handleDeviceCommand('dev-scene', 'settings_uiScaling_clock', '120'),
            bridge.handleDeviceCommand('dev-scene', 'settings_uiScaling_content', '90'),
            bridge.handleDeviceCommand('dev-scene', 'settings_transitionEffect', 'fade'),
            ...['fade', 'slideUp', 'swing'].map(one =>
                bridge.handleDeviceCommand(
                    'dev-scene',
                    `settings_cinema_poster_cinematicTransitions_enabled_${one}`,
                    'OFF'
                )
            ),
        ]);
        const { enabledTransitions } = device.settingsOverride.cinema.poster.cinematicTransitions;
        expect(enabledTransitions).toContain('cinematic');
        for (const one of ['fade', 'slideUp', 'swing'])
            expect(enabledTransitions).not.toContain(one);
        expect(device.settingsOverride).toMatchObject({
            mode: 'cinema',
            uiScaling: { clock: 120, content: 90 },
            transitionEffect: 'fade',
        });
        deviceStore.patchDevice.mockReset();
    });
});
