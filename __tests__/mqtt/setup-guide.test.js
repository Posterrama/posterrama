/**
 * The MQTT guide shows entity names, options and topics to copy. They have to be the ones that the
 * bridge really makes.
 */
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const MqttBridge = require('../../utils/mqttBridge');
const registry = require('../../utils/capabilityRegistry');

const guide = fs.readFileSync(path.join(__dirname, '../../docs/MQTT-SETUP-GUIDE.md'), 'utf8');
const COMPONENTS = 'button|switch|select|number|text|sensor|camera';
const device = { id: 'ab12cd34-0000-4000-8000-000000000001', name: 'Living room' };
const entities = new Map();

beforeAll(() => {
    registry.init();
    const bridge = new MqttBridge({ enabled: true });
    for (const capability of registry.getAllCapabilities()) {
        const config = bridge.buildDiscoveryConfig(device, capability, 'posterrama');
        // Home Assistant writes entity names in small letters
        entities.set(config.default_entity_id.toLowerCase(), { capability, config });
    }
});

const known = id => entities.get(id.replace(/_(ab12cd34|ef56ab78)$/, '_ab12cd34'));

test('every entity in the examples exists', () => {
    const used = guide.match(
        new RegExp(`\\b(${COMPONENTS})\\.[a-z0-9_]+_(ab12cd34|ef56ab78)`, 'g')
    );
    expect(used.length).toBeGreaterThan(20);
    expect([...new Set(used)].filter(id => !known(id))).toEqual([]);
});

test('every entity in the tables exists, and none is missing', () => {
    const names = [...guide.matchAll(new RegExp(`\`((?:${COMPONENTS})\\.[a-z0-9_]+)(…?)\``, 'g'))];
    const single = names.filter(([, name, more]) => !more && !/_ab12cd34$/.test(name));
    const wrong = single.map(([, name]) => name).filter(name => !known(`${name}_ab12cd34`));
    expect(wrong).toEqual([]);

    const listed = new Set(single.map(([, name]) => `${name}_ab12cd34`));
    const groups = [
        ...names.filter(([, , more]) => more).map(([, name]) => name.split('.')[1]),
        ...[...guide.matchAll(/`(settings_\w+_)`/g)].map(match => match[1]),
    ];
    const missing = [...entities]
        // Never offered in any mode
        .filter(([, { capability }]) =>
            ['screensaver', 'wallart', 'cinema'].some(mode =>
                [false, true].some(flag =>
                    capability.availableWhen({
                        ...device,
                        clientInfo: { mode },
                        currentState: { mode, poweredOff: flag, pinned: flag },
                    })
                )
            )
        )
        .map(([id]) => id)
        .filter(id => !listed.has(id) && !groups.some(group => id.split('.')[1].startsWith(group)));
    expect(missing).toEqual([]);
});

test('the YAML can be read, and uses options and numbers that exist', () => {
    const blocks = [...guide.matchAll(/```yaml\n([\s\S]*?)```/g)].map(match => match[1]);
    expect(blocks.length).toBeGreaterThan(5);
    let checked = 0;
    const visit = node => {
        if (!node || typeof node !== 'object') return;
        for (const id of [].concat(node.target?.entity_id || [])) {
            const { config } = known(id);
            if (node.data?.option !== undefined) {
                expect(config.options).toContain(node.data.option);
                checked++;
            }
            if (node.data?.value !== undefined) {
                expect(node.data.value).toBeGreaterThanOrEqual(config.min);
                expect(node.data.value).toBeLessThanOrEqual(config.max);
                checked++;
            }
        }
        Object.values(node).forEach(visit);
    };
    blocks.forEach(block => visit(yaml.load(block)));
    expect(checked).toBeGreaterThan(4);
});

test('commands in the guide are known', () => {
    const commands = [...guide.matchAll(/\/command\/([A-Za-z_]+)'/g)].map(match => match[1]);
    expect(commands.length).toBeGreaterThan(2);
    for (const command of commands) expect(registry.get(command.replace(/_/g, '.'))).toBeTruthy();
});

test('every setting in the table exists', () => {
    const { mqtt } = require('../../config.schema.json').properties;
    const table = guide.slice(guide.indexOf('## Settings'), guide.indexOf('## When something'));
    const settings = [...table.matchAll(/^\| `([\w.]+)`/gm)].map(match => match[1]);
    const all = Object.entries(mqtt.properties).flatMap(([key, value]) =>
        value.properties ? Object.keys(value.properties).map(sub => `${key}.${sub}`) : [key]
    );
    expect(settings.sort()).toEqual(all.sort());
});
