/** What somebody gets who installs Posterrama today */
const example = require('../../config.example.json');
const fullSchema = require('../../config.schema.json');
const { migrateConfig, removeUnknownProperties } = require('../../config/config-repair');

const schema = fullSchema.properties;

test('nothing is open or left out that nobody asked for', () => {
    expect(example.siteServer.enabled).toBe(false);
    expect(example.deviceMgmt.bypass.ipAllowList).toEqual(['127.0.0.1', '::1']);
    expect(example.cinema.header.text).toBe('Now Playing');
});

test('Cinema starts as the owner has it on the wall: Premiere, without words above it', () => {
    const { design, header, promotional, poster } = example.cinema;
    expect(design).toBe('premiere');
    expect(header.enabled).toBe(false);
    expect(promotional.trailer.enabled || promotional.qrCode.enabled).toBe(false);
    expect(poster.cinematicTransitions.enabledTransitions).toHaveLength(7);
    expect(poster.transitionDuration).toBe(1.5);
});

test('the schema names the same defaults', () => {
    const { bypass } = schema.deviceMgmt.properties;
    expect(bypass.default).toEqual(example.deviceMgmt.bypass);
    expect(bypass.properties.ipAllowList.default).toEqual(bypass.default.ipAllowList);
    expect(schema.siteServer.properties.enabled.default).toBe(false);
    expect(schema.cinema.default.header.text).toBe('Now Playing');
    for (const part of ['mqtt', 'localDirectory']) {
        expect([part, example[part].enabled]).toEqual([part, false]);
        expect([part, schema[part].properties.enabled.default]).toEqual([part, false]);
    }
    expect(schema.mqtt.default).toEqual(example.mqtt);
});

test('the first start has nothing to repair', () => {
    const config = structuredClone(example);
    removeUnknownProperties(config, fullSchema, { persist: false });
    migrateConfig(config, { persist: false });
    expect(config).toEqual(example);
});

test('there is nothing in it that belongs to somebody else', () => {
    expect(example.mqtt).not.toHaveProperty('externalUrl');
    const known = Object.keys(schema.mediaServers.items.properties);
    for (const server of example.mediaServers) {
        expect(Object.keys(server).filter(key => !known.includes(key))).toEqual([]);
        expect(server.movieLibraryNames || []).toEqual([]);
    }
});
