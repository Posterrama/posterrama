/** The schema knows the settings that the example uses */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');

// Load schema
function loadSchema() {
    const schemaPath = path.join(ROOT, 'config.schema.json');
    return JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
}

// All settings, as dotted paths
function getSchemaPropertyPaths(obj, prefix = '') {
    const paths = new Set();

    if (!obj || typeof obj !== 'object') return paths;

    if (obj.properties) {
        for (const [key, value] of Object.entries(obj.properties)) {
            const fullPath = prefix ? `${prefix}.${key}` : key;
            paths.add(fullPath);

            // Recurse into nested objects
            if (value.type === 'object' && value.properties) {
                const nested = getSchemaPropertyPaths(value, fullPath);
                nested.forEach(p => paths.add(p));
            }

            // Handle array items
            if (value.type === 'array' && value.items && value.items.properties) {
                const nested = getSchemaPropertyPaths(value.items, `${fullPath}[]`);
                nested.forEach(p => paths.add(p));
            }
        }
    }

    return paths;
}

describe('Schema Completeness', () => {
    let schema;
    let schemaPaths;

    beforeAll(() => {
        schema = loadSchema();
        schemaPaths = getSchemaPropertyPaths(schema);
    });

    test('schema has required top-level properties', () => {
        const requiredTopLevel = [
            'cinema',
            'wallartMode',
            'mediaServers',
            'clockWidget',
            'transitionIntervalSeconds',
            'backgroundRefreshMinutes',
        ];

        for (const prop of requiredTopLevel) {
            expect(schemaPaths.has(prop)).toBe(true);
        }
    });

    test('cinema.globalEffects has all expected properties', () => {
        const expectedGlobalEffects = [
            'cinema.globalEffects.colorFilter',
            'cinema.globalEffects.tintColor',
            'cinema.globalEffects.contrast',
            'cinema.globalEffects.brightness',
            'cinema.globalEffects.fontFamily',
            'cinema.globalEffects.textColorMode',
            'cinema.globalEffects.textColor',
            'cinema.globalEffects.tonSurTonIntensity',
            'cinema.globalEffects.textEffect',
            'cinema.globalEffects.hideAllUI', // Newly added
        ];

        for (const prop of expectedGlobalEffects) {
            expect(schemaPaths.has(prop)).toBe(true);
        }
    });

    test('config.example.json validates against schema', () => {
        const Ajv = require('ajv');
        const ajv = new Ajv({ allErrors: true, strict: false });
        const validate = ajv.compile(schema);

        const examplePath = path.join(ROOT, 'config.example.json');
        const example = JSON.parse(fs.readFileSync(examplePath, 'utf8'));

        const valid = validate(example);
        if (!valid) {
            const errors = validate.errors
                .map(e => `${e.instancePath || 'root'}: ${e.message}`)
                .join('\n');
            throw new Error(`config.example.json does not validate:\n${errors}`);
        }

        expect(valid).toBe(true);
    });
});
