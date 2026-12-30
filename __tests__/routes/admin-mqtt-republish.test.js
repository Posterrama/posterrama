/**
 * "Send again" for Home Assistant: says that it worked only when it did.
 */
const express = require('express');
const request = require('supertest');

jest.mock('mqtt', () => ({ connect: jest.fn() }));
jest.mock('../../utils/logger', () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
}));

const MqttBridge = require('../../utils/mqttBridge');
const registry = require('../../utils/capabilityRegistry');
const createRouter = require('../../routes/admin-mqtt');

let bridge, refuses;
const ask = () => {
    const app = express();
    app.use(
        createRouter({
            config: {},
            isAuthenticated: (req, res, next) => next(),
            asyncHandler: handler => (req, res, next) => handler(req, res, next).catch(next),
            isDebug: false,
            deviceStore: { getAll: async () => ['hall', 'attic'].map(id => ({ id, name: id })) },
        })
    );
    return request(app).post('/api/admin/mqtt/republish');
};

beforeEach(() => {
    registry.init();
    bridge = new MqttBridge({ enabled: true });
    bridge.connected = true;
    bridge.client = {
        publish: (topic, message, options, done) =>
            done(refuses(topic) ? new Error('refused') : null),
    };
    refuses = () => false;
    global.__posterramaMqttBridge = bridge;
});
afterEach(() => delete global.__posterramaMqttBridge);

test('all screens are announced', async () => {
    const { body } = await ask();
    expect(body).toMatchObject({ success: true, successCount: 2, failCount: 0 });
});

test('a screen that could not be announced is counted', async () => {
    refuses = topic => topic.includes('posterrama_attic');
    const { body } = await ask();
    expect(body).toMatchObject({ successCount: 1, failCount: 1, totalDevices: 2 });
});

test('without a broker it is an error', async () => {
    bridge.connected = false;
    const { status, body } = await ask();
    expect(status).toBe(503);
    expect(body.success).toBe(false);
});
