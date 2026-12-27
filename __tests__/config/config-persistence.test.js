const fs = require('fs');
const os = require('os');
const path = require('path');
const { migrateMediaServerNames } = require('../../config/media-server-names');
const { checkConfigRanges } = require('../../config/range-validation');
const config = require('../../config/');

const example = () =>
    JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'config.example.json'), 'utf8'));

describe('media server name migration', () => {
    let dir;
    let file;
    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-migrate-'));
        file = path.join(dir, 'config.json');
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    test('only adds names and leaves every other setting as it was', () => {
        const original = {
            clockWidget: false,
            customKey: { keep: true },
            mediaServers: [
                { type: 'plex', enabled: true, hostname: 'plex.lan', port: 32400 },
                { type: 'jellyfin', name: 'Mine', enabled: false },
                { type: 'jellyfin', enabled: false },
            ],
        };
        fs.writeFileSync(file, JSON.stringify(original));
        process.env.MIGRATION_TEST_SECRET = 'do-not-write-me';

        expect(migrateMediaServerNames(file)).toBe(true);

        const text = fs.readFileSync(file, 'utf8');
        delete process.env.MIGRATION_TEST_SECRET;
        expect(text).not.toContain('do-not-write-me');
        const saved = JSON.parse(text);
        expect(saved.mediaServers.map(s => s.name)).toEqual([
            'Plex Server',
            'Mine',
            'Jellyfin Server 3',
        ]);
        saved.mediaServers.forEach((s, i) => {
            if (!original.mediaServers[i].name) delete s.name;
        });
        expect(saved).toEqual(original);
        expect(fs.readdirSync(dir)).toEqual(['config.json']);
    });

    test('does not touch a file that needs no names', () => {
        const text = '{"mediaServers":[{"name":"A","type":"plex"}]}';
        fs.writeFileSync(file, text);
        expect(migrateMediaServerNames(file)).toBe(false);
        expect(fs.readFileSync(file, 'utf8')).toBe(text);
    });
});

describe('Config instance', () => {
    test('never exposes the environment in a copy or JSON dump', () => {
        process.env.CONFIG_DUMP_SECRET = 'do-not-leak-me';
        try {
            expect(Object.keys({ ...config })).not.toContain('env');
            expect(JSON.stringify(config)).not.toContain('do-not-leak-me');
            expect(JSON.stringify({ ...config })).not.toContain('do-not-leak-me');
            expect(config.env.CONFIG_DUMP_SECRET).toBe('do-not-leak-me');
            config.reload();
            expect(Object.keys(config)).not.toContain('env');
        } finally {
            delete process.env.CONFIG_DUMP_SECRET;
        }
    });

    test('exposes every top-level field of the schema, read-only and not enumerable', () => {
        const schema = require('../../config.schema.json');
        const before = config.config;
        const marker = key => ({ marker: key });
        const keys = Object.keys(schema.properties).filter(key => !key.startsWith('$'));
        config.config = Object.fromEntries(keys.map(key => [key, marker(key)]));
        try {
            const missing = keys.filter(key => config[key]?.marker !== key);
            // Computed by the Config class itself, from more than config.json alone
            const computed = missing.filter(key => key in config);
            expect(missing.filter(key => !(key in config))).toEqual([]);
            expect(computed.every(key => config[key] !== undefined)).toBe(true);
            expect(missing).toEqual(computed);
        } finally {
            config.config = before;
        }
    });

    test('exposes top-level settings from config.json', () => {
        const before = config.config;
        config.config = {
            ...before,
            rottenTomatoesMinimumScore: 7,
            backgroundRefreshMinutes: 0,
            transitionIntervalSeconds: 42,
            syncEnabled: false,
            cache: { maxSizeGB: 3 },
            clockWidget: false,
            transitionEffect: 'slide',
        };
        try {
            expect(config.rottenTomatoesMinimumScore).toBe(7);
            expect(config.backgroundRefreshMinutes).toBe(0);
            expect(config.transitionIntervalSeconds).toBe(42);
            expect(config.syncEnabled).toBe(false);
            expect(config.cache).toEqual({ maxSizeGB: 3 });
            expect(config.clockWidget).toBe(false);
            expect(config.transitionEffect).toBe('slide');
        } finally {
            config.config = before;
        }
    });
});

describe('checkConfigRanges', () => {
    test('accepts the example config and 0 for background refresh', () => {
        expect(checkConfigRanges(example(), null).errors).toEqual([]);
        expect(
            checkConfigRanges({ ...example(), backgroundRefreshMinutes: 0 }, example()).errors
        ).toEqual([]);
    });

    test('reports schema and startup limits with the field name', () => {
        const next = example();
        next.uiScaling = { ...next.uiScaling, clock: 900 };
        next.backgroundRefreshMinutes = 3;
        next.transitionIntervalSeconds = 99999; // only limited by the startup validation
        const fields = checkConfigRanges(next, example()).errors.map(e => e.field);
        expect(fields.sort()).toEqual([
            'backgroundRefreshMinutes',
            'transitionIntervalSeconds',
            'uiScaling.clock',
        ]);
    });

    test('does not report a stored problem again, also when a server before it is removed', () => {
        const prev = example();
        prev.mediaServers = [
            { name: 'A', type: 'plex', tokenEnvVar: 'A', enabled: false },
            { name: 'B', type: 'plex', tokenEnvVar: 'B', enabled: false, recentlyAddedDays: 0 },
        ];
        const next = { ...prev, mediaServers: [prev.mediaServers[1]], clockWidget: false };
        expect(checkConfigRanges(next, prev).errors).toEqual([]);
        next.mediaServers = [{ ...prev.mediaServers[1], recentlyAddedDays: -1 }];
        expect(checkConfigRanges(next, prev).errors).toHaveLength(1);
    });

    test.each([
        ['a wrong type', { clockWidget: 'yes' }, 'clockWidget'],
        ['a server without a type', { mediaServers: [{ name: 'A', enabled: true }] }, 'type'],
    ])('reports %s, which would stop the next start', (_name, change, field) => {
        const { errors, startupErrors } = checkConfigRanges({ ...example(), ...change }, example());
        expect(errors).toEqual([]);
        expect(startupErrors.join()).toContain(field);
    });

    test('does not refuse what is repaired at startup', () => {
        const next = { ...example(), leftoverOfAnOldVersion: true };
        next.cinema = { ...next.cinema, orientation: 'sideways' };
        const { errors, startupErrors } = checkConfigRanges(next, example());
        expect(errors).toEqual([]);
        expect(startupErrors).toEqual([]);
        expect(next.cinema.orientation).toBe('sideways');
    });
});

test('settings of MQTT and RomM survive a restart', () => {
    const { removeUnknownProperties } = require('../../config/config-repair');
    const schema = require('../../config.schema.json');
    const settings = {
        mqtt: {
            enabled: true,
            broker: { host: 'ha.lan', port: 8883, tls: true },
            topicPrefix: 'posters',
            publishInterval: 60,
            discovery: { enabled: true, prefix: 'ha' },
        },
        mediaServers: [
            {
                type: 'romm',
                name: 'Games',
                filters: { favouritesOnly: true, playableOnly: true, excludeUnidentified: true },
            },
        ],
    };
    const restarted = structuredClone(settings);
    removeUnknownProperties(restarted, schema, { persist: false });
    expect(restarted).toEqual(settings);
});
