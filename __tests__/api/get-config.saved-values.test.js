const express = require('express');
const request = require('supertest');

const config = require('../../config/');
const schema = require('../../config.schema.json');
const createConfigPublicRouter = require('../../routes/config-public');

// Not for displays: server settings, secrets, and fields the display gets in another form
const NOT_PUBLIC = ['backups', 'baseUrl', 'cache', 'cinemaMode', 'serverPort'];

/** A valid value that differs from both the saved one and the default */
function otherValue(property, current) {
    const type = [].concat(property.type)[0];
    if (property.enum) {
        return property.enum.find(v => v !== current && v !== property.default && v !== null);
    }
    if (type === 'boolean') return !(property.default ?? false);
    if (type === 'integer' || type === 'number') {
        const base = property.default ?? property.minimum ?? 1;
        return base + 1 > (property.maximum ?? Infinity) ? base - 1 : base + 1;
    }
    return undefined;
}

test('/get-config returns the saved value of every simple setting, not its default', async () => {
    const before = config.config;
    const saved = {};
    for (const [key, property] of Object.entries(schema.properties)) {
        if (key.startsWith('$') || NOT_PUBLIC.includes(key)) continue;
        const value = otherValue(property, before[key]);
        if (value !== undefined) saved[key] = value;
    }
    expect(Object.keys(saved)).toEqual(
        expect.arrayContaining(['transitionIntervalSeconds', 'clockWidget', 'syncEnabled'])
    );

    const app = express();
    app.use(
        '/get-config',
        createConfigPublicRouter({
            config,
            validateGetConfigQuery: (req, res, next) => next(),
            cacheMiddleware: () => (req, res, next) => next(),
            isDebug: false,
            deviceStore: { getAll: async () => [], getById: async () => null },
            profilesStore: { getAll: async () => [], getById: async () => null },
        })
    );
    // cinema.orientation takes precedence over the older top-level cinemaOrientation
    const cinema = { ...before.cinema, orientation: saved.cinemaOrientation };
    config.config = { ...before, ...saved, cinema };
    config.syncBackingFields();
    try {
        const { body } = await request(app).get('/get-config').expect(200);
        const received = Object.fromEntries(Object.keys(saved).map(key => [key, body[key]]));
        expect(received).toEqual(saved);
        // So that a screen notices an update of the server
        expect(body.version).toBe(require('../../package.json').version);
    } finally {
        config.config = before;
        config.syncBackingFields();
    }
});

test('one screen can be turned and the others not', async () => {
    const before = config.config;
    const devices = {
        hall: {},
        attic: { profileId: 'sideways' },
        desk: { profileId: 'sideways', settingsOverride: { displayRotation: 0 } },
        stairs: { settingsOverride: { displayRotation: 270 } },
    };
    const app = express();
    app.use(
        '/get-config',
        createConfigPublicRouter({
            config,
            validateGetConfigQuery: (req, res, next) => next(),
            cacheMiddleware: () => (req, res, next) => next(),
            isDebug: false,
            deviceStore: {
                getAll: async () => [],
                getById: async id => devices[id] && { id, ...devices[id] },
            },
            profilesStore: {
                getAll: async () => [],
                getById: async id => id === 'sideways' && { id, settings: { displayRotation: 90 } },
            },
        })
    );
    const turnOf = async id =>
        (await request(app).get('/get-config').set('X-Device-Id', id)).body.displayRotation;
    config.config = { ...before };
    delete config.config.displayRotation;
    try {
        expect(await turnOf('hall')).toBe(0);
        expect(await turnOf('attic')).toBe(90);
        expect(await turnOf('desk')).toBe(0);
        expect(await turnOf('stairs')).toBe(270);
    } finally {
        config.config = before;
    }
});

test('a screen gets the players that count by their id, and whether there are others to ask', async () => {
    const before = config.config;
    const app = express();
    app.use(
        '/get-config',
        createConfigPublicRouter({
            config,
            validateGetConfigQuery: (req, res, next) => next(),
            cacheMiddleware: () => (req, res, next) => next(),
            isDebug: false,
            deviceStore: { getAll: async () => [], getById: async () => null },
            profilesStore: { getAll: async () => [], getById: async () => null },
        })
    );
    const ask = async players => {
        const nowPlaying = { enabled: true, players: [{ id: 'plex:abc', name: 'Room of Ada' }] };
        config.config = { ...before, cinema: { ...before.cinema, nowPlaying }, players };
        config.syncBackingFields();
        return (await request(app).get('/get-config').expect(200)).body;
    };
    try {
        const plain = await ask(undefined);
        expect(plain.cinema.nowPlaying).toEqual({ enabled: true, players: ['plex:abc'] });
        const kodi = { enabled: true, hostname: 'private-attic', username: 'private-lamp' };
        const more = await ask({ kodi });
        expect(more.cinema.nowPlaying.otherPlayers).toBe(true);
        expect(JSON.stringify(more)).not.toMatch(/private-|Room of Ada/);
        // The settings themselves stay as they are
        expect(config.cinema.nowPlaying.players[0].name).toBe('Room of Ada');
    } finally {
        config.config = before;
        config.syncBackingFields();
    }
});
