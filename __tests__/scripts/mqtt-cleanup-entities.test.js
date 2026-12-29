/**
 * scripts/mqtt-cleanup-entities.js with a made-up broker: it announces the same entities as the
 * server, at the same address.
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { createAppFolder } = require('../../test-support/runningServer');

const ID = 'ab12cd34-0000-4000-8000-000000000001';
const device = { id: ID, name: 'Hall', clientInfo: { mode: 'cinema' }, settingsOverride: {} };
// Takes the place of the mqtt package and writes down what is sent
const BROKER = `
const Module = require('module');
const fs = require('fs');
const load = Module._load;
const note = line => fs.appendFileSync(process.env.SENT, JSON.stringify(line) + '\\n');
const client = {
    on(name, done) { if (name === 'connect') setImmediate(done); return client; },
    off() {},
    subscribe: (filter, options, done) => done(),
    unsubscribe: (filter, done) => done(),
    publish(topic, message, options, done) { note([topic, message]); done(); },
    end() {},
};
Module._load = function (name, ...rest) {
    if (name !== 'mqtt') return load.call(this, name, ...rest);
    return { connect: (url, { password }) => (note(['connect', url, password]), client) };
};
`;
let dir;
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

test('announces what the server announces', () => {
    const mqtt = {
        enabled: true,
        broker: {
            host: 'broker.invalid',
            port: 8883,
            username: 'lamp',
            passwordEnvVar: 'MQTT_PASSWORD',
        },
    };
    dir = createAppFolder({ config: { mqtt }, env: { MQTT_PASSWORD: 'made-up' } });
    fs.cpSync(path.join(__dirname, '../../scripts'), path.join(dir, 'scripts'), {
        recursive: true,
    });
    fs.writeFileSync(path.join(dir, 'devices.json'), JSON.stringify([device]));
    fs.writeFileSync(path.join(dir, 'broker.js'), BROKER);
    const sent = path.join(dir, 'sent');
    const { JEST_WORKER_ID: _worker, ...env } = process.env;
    const done = spawnSync(
        process.execPath,
        ['-r', './broker.js', 'scripts/mqtt-cleanup-entities.js', '--mqtt-only'],
        { cwd: dir, encoding: 'utf8', env: { ...env, NODE_ENV: 'production', SENT: sent } }
    );
    expect(done.status).toBe(0);
    const [[, url, password], ...messages] = fs
        .readFileSync(sent, 'utf8')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line));
    expect(url).toBe('mqtts://broker.invalid:8883');
    expect(password).toBe('made-up');

    const said = Object.fromEntries(
        messages.map(([topic, message]) => [topic, JSON.parse(message)])
    );
    const of = (component, name) =>
        said[`homeassistant/${component}/posterrama_${ID}/${name}/config`];
    expect(of('switch', 'power_toggle')).toMatchObject({
        default_entity_id: 'switch.power_toggle_ab12cd34',
        availability: [{ topic: `posterrama/device/${ID}/availability` }, expect.anything()],
    });
    expect(of('camera', 'camera_preview').topic).toBe(`posterrama/device/${ID}/camera`);
}, 30000);
