const Ajv = require('ajv');
const { validateConfig } = require('./validators');
const { migrateConfig, removeUnknownProperties } = require('./config-repair');

const RANGE_KEYWORDS = new Set(['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum']);

const schema = require('../config.schema.json');

const compile = options =>
    // @ts-ignore - Ajv constructor is valid but TypeScript doesn't recognize it from require()
    new Ajv({ allErrors: true, allowUnionTypes: true, strict: false, ...options }).compile(schema);

const validators = {};
function getSchemaValidator({ useDefaults = false } = {}) {
    const key = useDefaults ? 'startup' : 'plain';
    if (!validators[key]) validators[key] = compile({ useDefaults });
    return validators[key];
}

/**
 * Problems that remain after the automatic repairs at startup: the server exits on these.
 * @param {object} config
 * @returns {string[]}
 */
function findStartupErrors(config) {
    const repaired = JSON.parse(JSON.stringify(config));
    removeUnknownProperties(repaired, schema, { persist: false });
    migrateConfig(repaired, { persist: false });
    // Startup also fills in defaults for missing settings
    getSchemaValidator({ useDefaults: true })(repaired);
    return inspect(repaired).structural;
}

function valueAt(root, segments) {
    return segments.reduce((node, key) => (node == null ? undefined : node[key]), root);
}

function formatPath(segments) {
    return segments
        .map((s, i) => (/^\d+$/.test(String(s)) ? `[${s}]` : i ? `.${s}` : String(s)))
        .join('');
}

/**
 * Collect config problems, split in out-of-range numbers and everything else. Checks both
 * config.schema.json and the stricter startup validation, because the server refuses to
 * start on the latter.
 */
function inspect(config) {
    const range = new Map();
    const structural = [];

    const addRange = (segments, message) => {
        const value = valueAt(config, segments);
        const field = formatPath(segments);
        if (!range.has(field)) {
            // Array positions are left out, so removing an earlier entry does not turn an old
            // problem into a new one.
            const generic = segments.map(s => (/^\d+$/.test(String(s)) ? '*' : s)).join('.');
            range.set(field, { field, message, value, id: `${generic}=${JSON.stringify(value)}` });
        }
    };

    const validate = getSchemaValidator();
    if (!validate(config)) {
        for (const err of validate.errors || []) {
            const segments = err.instancePath
                .split('/')
                .slice(1)
                .map(s => s.replace(/~1/g, '/').replace(/~0/g, '~'));
            if (RANGE_KEYWORDS.has(err.keyword)) addRange(segments, err.message);
            else structural.push(`${formatPath(segments) || 'root'}: ${err.message}`);
        }
    }

    const startup = validateConfig(config);
    if (!startup.valid) {
        for (const err of startup.errors) {
            const segments = err.path ? err.path.split('.') : [];
            if (/^number\.(min|max|integer|greater|less)$/.test(err.type)) {
                addRange(segments, err.message.replace(/^"[^"]*"\s*/, ''));
            } else {
                structural.push(`${formatPath(segments) || 'root'}: ${err.message}`);
            }
        }
    }
    return { range: [...range.values()], structural };
}

/**
 * Check a config before it is written.
 *
 * @param {object} nextConfig - Config about to be saved
 * @param {object|null} previousConfig - Config currently on disk; numbers that were already out
 *   of range there and did not change are not reported
 * @returns {{errors: Array<{field: string, message: string, value: any}>, startupErrors: string[], warnings: string[]}}
 */
function checkConfigRanges(nextConfig, previousConfig) {
    const next = inspect(nextConfig);
    let errors = next.range;
    if (errors.length && previousConfig) {
        const known = new Set(inspect(previousConfig).range.map(e => e.id));
        errors = errors.filter(e => !known.has(e.id));
    }
    return {
        errors: errors.map(({ field, message, value }) => ({ field, message, value })),
        startupErrors: next.structural.length ? findStartupErrors(nextConfig) : [],
        warnings: next.structural,
    };
}

module.exports = { checkConfigRanges };
