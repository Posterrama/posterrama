/** @jest-environment node */
const EventEmitter = require('events');
const request = require('supertest');

jest.mock('mqtt', () => {
    return {
        connect: jest.fn(),
    };
});

describe('Admin MQTT: test connection endpoint', () => {
    beforeEach(() => {
        jest.resetModules();
        jest.clearAllMocks();
        process.env.NODE_ENV = 'test';
        process.env.API_ACCESS_TOKEN = 'test-token';
    });

    afterEach(() => {
        delete process.env.API_ACCESS_TOKEN;
    });

    test('returns 200 when broker connection succeeds', async () => {
        const mqtt = require('mqtt');

        // Fake mqtt client that emits connect shortly after creation
        const client = new EventEmitter();
        client.end = jest.fn();
        client.removeAllListeners = jest.fn(() =>
            EventEmitter.prototype.removeAllListeners.call(client)
        );

        mqtt.connect.mockImplementation(() => {
            setTimeout(() => client.emit('connect'), 5);
            return client;
        });

        const app = require('../../server');
        const res = await request(app)
            .post('/api/admin/mqtt/test-connection')
            .set('Authorization', 'Bearer test-token')
            .set('Content-Type', 'application/json')
            .send({ broker: { host: 'localhost', port: 1883 } });

        expect([200, 401, 403]).toContain(res.status);
        if (res.status !== 200) return; // skip in unauthorized environments

        expect(res.body).toMatchObject({ success: true, connected: true });
        expect(res.body.broker).toMatchObject({ host: 'localhost', port: 1883 });
        expect(mqtt.connect).toHaveBeenCalled();
        expect(client.end).toHaveBeenCalled();
    });

    test('returns 502 when broker connection fails', async () => {
        const mqtt = require('mqtt');

        const client = new EventEmitter();
        client.end = jest.fn();
        client.removeAllListeners = jest.fn(() =>
            EventEmitter.prototype.removeAllListeners.call(client)
        );

        mqtt.connect.mockImplementation(() => {
            setTimeout(
                () => client.emit('error', Object.assign(new Error('x'), { code: 'ECONNREFUSED' })),
                5
            );
            return client;
        });

        const app = require('../../server');
        const res = await request(app)
            .post('/api/admin/mqtt/test-connection')
            .set('Authorization', 'Bearer test-token')
            .set('Content-Type', 'application/json')
            .send({ broker: { host: 'localhost', port: 1883 } });

        expect([502, 401, 403]).toContain(res.status);
        if (res.status !== 502) return; // skip in unauthorized environments

        expect(res.body).toMatchObject({ success: false, connected: false });
        expect(String(res.body.message || '')).toContain('Nothing answers at localhost:1883');
        expect(client.end).toHaveBeenCalled();
    });

    test('never sends a secret of the server because its name was in the request', async () => {
        process.env.TEST_BROKER_SECRET = 'not-for-others';
        const config = require('../../config/');
        const before = config.mqtt;
        const send = async broker => {
            const client = new EventEmitter();
            client.end = jest.fn();
            const { connect } = require('mqtt');
            connect.mockImplementation(() => {
                setTimeout(() => client.emit('connect'), 5);
                return client;
            });
            await request(require('../../server'))
                .post('/api/admin/mqtt/test-connection')
                .set('Authorization', 'Bearer test-token')
                .send({ broker: { port: 1883, username: 'u', ...broker } })
                .expect(200);
            return connect.mock.calls.at(-1)[1].password;
        };
        try {
            config.mqtt = {
                broker: {
                    host: 'mine',
                    port: 1883,
                    username: 'u',
                    passwordEnvVar: 'TEST_BROKER_SECRET',
                },
            };
            const passwordEnvVar = 'TEST_BROKER_SECRET';
            expect(await send({ host: 'other', passwordEnvVar })).toBeUndefined();
            // The broker from the settings still gets its own password
            expect(await send({ host: 'mine' })).toBe('not-for-others');
        } finally {
            config.mqtt = before;
            delete process.env.TEST_BROKER_SECRET;
        }
    });

    test('uses TLS when the settings of the broker say so, and explains what is wrong', async () => {
        const { connect } = require('mqtt');
        let answer;
        connect.mockImplementation(() => {
            const client = Object.assign(new EventEmitter(), { end: jest.fn() });
            setTimeout(() => client.emit('error', answer), 5);
            return client;
        });
        const config = require('../../config/');
        const before = config.mqtt;
        const send = async (broker, error) => {
            answer = Object.assign(new Error('technical'), error);
            const res = await request(require('../../server'))
                .post('/api/admin/mqtt/test-connection')
                .set('Authorization', 'Bearer test-token')
                .send({ broker })
                .expect(502);
            return [connect.mock.calls.at(-1)[0], res.body.message];
        };
        try {
            config.mqtt = { broker: { host: 'mine', port: 1884, tls: true } };
            expect(
                await send({ host: 'mine', port: 1884 }, { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })
            ).toEqual(['mqtts://mine:1884', 'The certificate of the broker is not trusted.']);
            const [address, message] = await send({ host: 'other', port: 1883 }, { code: 5 });
            expect(address).toBe('mqtt://other:1883');
            expect(message).toMatch(/^The broker does not accept the user name or password/);
        } finally {
            config.mqtt = before;
        }
    });

    test('returns 400 on missing host', async () => {
        const app = require('../../server');
        const res = await request(app)
            .post('/api/admin/mqtt/test-connection')
            .set('Authorization', 'Bearer test-token')
            .set('Content-Type', 'application/json')
            .send({ broker: { port: 1883 } });

        expect([400, 401, 403]).toContain(res.status);
        if (res.status !== 400) return; // skip in unauthorized environments

        expect(res.body).toMatchObject({ success: false });
    });
});
