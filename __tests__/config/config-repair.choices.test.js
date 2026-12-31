/** The repairs at startup must leave everything alone that can be chosen in the admin. */
const { migrateConfig, removeUnknownProperties } = require('../../config/config-repair');
const schema = require('../../config.schema.json');
const look = require('../../public/admin-ui/look-settings.js');

const get = (config, key) => key.split('.').reduce((node, part) => node?.[part], config);
const set = (config, key, value) => {
    const parts = key.split('.');
    const last = parts.pop();
    const parent = parts.reduce((node, part) => (node[part] ??= {}), config);
    parent[last] = value;
};
/** What is left of a choice after the next start */
const afterRestart = (key, value) => {
    const config = {};
    set(config, key, value);
    removeUnknownProperties(config, schema, { persist: false });
    migrateConfig(config, { persist: false });
    return get(config, key);
};
const values = options =>
    options.flatMap(one => (Array.isArray(one) ? [one[0]] : values(one.options)));

const fields = look
    .allLookFields()
    .map(({ field }) => field)
    .filter(field => field.key?.includes('.'));
// One that is kept as several settings has switches below it, not a word of its own
const choices = fields.filter(field => Array.isArray(field.options) && !field.answers);

test.each(choices.map(field => [field.key, field]))('every choice for %s stays', (key, field) => {
    const offered = values(field.options);
    expect(offered.length).toBeGreaterThan(1);
    expect(offered.map(value => afterRestart(key, value))).toEqual(offered);
});

test('the ends of every slider stay', () => {
    const changed = fields
        .filter(field => field.type === 'range')
        .flatMap(field => [field.min, field.max].map(shown => [field, shown]))
        .map(([field, shown]) => [field.key, field.write ? field.write(shown) : shown])
        .filter(([key, value]) => afterRestart(key, value) !== value);
    expect(changed).toEqual([]);
});

test('texts that were made empty stay empty, texts that are missing are filled in', () => {
    expect(afterRestart('cinema.header.text', '')).toBe('');
    expect(afterRestart('cinema.footer.marqueeText', '')).toBe('');
    const config = {};
    migrateConfig(config, { persist: false });
    expect(config.cinema.header.text).toBe('Now Playing');
    expect(config.cinema.footer.marqueeText).toBe('Feature Presentation');
});

test('a value that does not exist is still replaced', () => {
    expect(afterRestart('cinema.header.typography.fontFamily', 'comic')).toBe('cinematic');
    // Was accepted by the repair, but not by the check after it: the server did not start
    expect(afterRestart('cinema.header.typography.decoration', 'backdrop')).toBe('none');
    expect(afterRestart('cinema.orientation', 'landscape')).toBe('auto');
});

test('a config of an old version with cinema.typography is valid right after the migration', () => {
    const Ajv = require('ajv');
    // @ts-ignore - Ajv constructor is valid but TypeScript doesn't recognize it from require()
    const validate = new Ajv({ allErrors: true, allowUnionTypes: true, strict: false }).compile(
        schema
    );
    const config = {
        mediaServers: [],
        cinema: { typography: { fontFamily: 'classic', titleSize: 110, titleColor: '#ff0000' } },
    };
    migrateConfig(config, { persist: false });
    expect(config.cinema.header.typography).toMatchObject({ fontFamily: 'classic', fontSize: 110 });
    validate(config);
    expect((validate.errors || []).filter(e => e.instancePath.startsWith('/cinema'))).toEqual([]);
});
