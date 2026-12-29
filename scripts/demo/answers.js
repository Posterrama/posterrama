/**
 * The answers of the demo: every address that the admin and the displays ask for. The settings for
 * a screen and film night come from the same code as in the server; the rest is made up.
 */
const { state, begin, backup } = require('./state');
const live = require('./live');
const library = require('./library');
const deepMerge = require('../../utils/deep-merge');
const { scheduleAt, nextOn, clockText } = require('../../public/display-schedule');
const { START } = require('./data');

const VERSION = '{{APP_VERSION}}';
const NEXT_POSTER_MS = 20000;

/** An answer that is not 200 */
class Refusal extends Error {
    constructor(message, status = 400, more = {}) {
        super(message);
        this.status = status;
        this.more = more;
    }
}
const refuse = message => () => {
    throw new Refusal(message);
};
const NO_LOGIN = 'This demo has no login, so there is nothing to change here';
const done = (message = 'Done') => ({ success: true, message });
const uptime = () => (Date.now() - START) / 1000;

const routes = {};

/* ---- The parts of the server that run here too ---- */

let publicConfig;
/** Take over the routes of a router of the server */
function use(router, prefix = '') {
    for (const [address, handler] of Object.entries(router.routes)) {
        const [method, path] = address.split(' ');
        routes[`${method} ${prefix}${path}`] = ({ query, body, params, headers }) =>
            new Promise((resolve, reject) => {
                let status = 200;
                const res = {
                    set: () => res,
                    setHeader: () => res,
                    status: code => ((status = code), res),
                    json: answer =>
                        status < 400
                            ? resolve(answer)
                            : reject(new Refusal(answer.error, status, answer)),
                };
                const req = {
                    query,
                    body,
                    params,
                    headers,
                    get: name => headers[name.toLowerCase()],
                };
                Promise.resolve(handler(req, res)).catch(reject);
            });
    }
}

function start(base, storage) {
    begin(base, storage);
    const pass = (_req, _res, next) => next?.();
    const { config } = state;
    window.__posterramaSessionsPoller = { getSessions: () => ({ sessions: sessions('plex') }) };
    use(
        require('../../routes/config-public')({
            config,
            validateGetConfigQuery: pass,
            cacheMiddleware: () => pass,
            isDebug: false,
            deviceStore: { getById: async id => screenOf(id) },
            profilesStore: {
                getById: async id => state.profiles.find(one => one.id === id),
            },
        }),
        '/get-config'
    );
    publicConfig = routes['GET /get-config/'];
    routes['GET /get-config'] = publicConfig;
    delete routes['GET /get-config/'];
    use(
        require('../../routes/film-night')({
            config,
            isAuthenticated: pass,
            asyncHandler: handler => handler,
            cacheManager: null,
        })
    );
    live.start();
}

/* ---- Screens ---- */

const screenOf = id => state.screens.find(one => one.id === id);
function known(id) {
    const screen = screenOf(id);
    if (!screen) throw new Refusal('This screen does not exist any more', 404);
    return screen;
}

/** Somebody watches this one, over and over */
function sessions(type) {
    const film = library.titles().find(one => one.slug === 'fathom');
    if (type !== 'plex' || !film) return [];
    return [
        {
            ratingKey: film.slug,
            key: film.slug,
            type: 'movie',
            title: film.title,
            year: film.year,
            duration: film.runtimeMs,
            viewOffset: (31 * 60 * 1000 + Date.now() - START) % film.runtimeMs,
            username: 'Robin',
            playerId: 'plex:film-room',
            library: 'Films',
            playerState: 'playing',
            state: 'playing',
            posterUrl: film.posterUrl,
            backdropUrl: film.backgroundUrl,
            genres: film.genres,
            rating: film.rating,
            contentRating: film.contentRating,
            summary: film.overview,
            tagline: film.tagline,
            serverName: 'Home',
        },
    ];
}

/** A screen as the admin gets it: what it shows follows from its settings */
async function describe({ by, ...screen }) {
    if (by.isNew) return { ...screen, wsConnected: false, status: 'unknown', currentState: {} };
    const config = await publicConfig({
        query: { deviceId: screen.id },
        headers: {},
        params: {},
    });
    const mode = config.cinemaMode
        ? 'cinema'
        : config.wallartMode?.enabled
          ? 'wallart'
          : 'screensaver';
    const { cinema = {}, displaySchedule: schedule, clockTimezone: zone } = config;
    const playing = mode === 'cinema' && cinema.nowPlaying?.enabled && sessions('plex')[0];
    const all = library.playlist();
    const those =
        cinema.titles === 'coming' && mode === 'cinema'
            ? all.filter(one => one.comingSoon)
            : all.filter(one => cinema.titles !== 'library' || !one.comingSoon);
    const turns = by.paused ? 0 : Math.floor((Date.now() - START) / NEXT_POSTER_MS);
    const film =
        all.find(one => mode === 'cinema' && one.key === cinema.pinnedMediaKey) ||
        all.find(one => playing && one.slug === playing.ratingKey) ||
        those[(((by.step + turns) % those.length) + those.length) % those.length];
    const isOff = !scheduleAt(schedule, zone, Date.now()).on;
    const offUntil = isOff && !by.isDark ? nextOn(schedule, zone, Date.now()) : null;
    return {
        ...screen,
        wsConnected: !by.isAway,
        status: by.isAway ? 'offline' : 'online',
        lastSeenAt: by.isAway ? screen.lastSeenAt : new Date().toISOString(),
        currentState: {
            mode,
            title: film?.title,
            year: film?.year,
            posterUrl: film?.posterUrl,
            backgroundUrl: film?.backgroundUrl,
            paused: by.paused,
            poweredOff: by.isDark || isOff,
            ...(offUntil && { offUntil: clockText(offUntil, zone) }),
        },
    };
}

Object.assign(routes, {
    'GET /api/devices': () => Promise.all(state.screens.map(describe)),
    'GET /api/devices/bypass-check': () => ({ bypass: true }),
    'POST /api/devices/check': () => ({ valid: true, isRegistered: true }),
    'POST /api/devices/heartbeat': () => ({ queuedCommands: [], serverTime: Date.now() }),
    'POST /api/devices/pair': refuse('In this demo a screen connects by itself'),
    'POST /api/devices/register': ({ body }) => {
        const id = `screen-${Date.now().toString(36)}`;
        state.screens.push({
            id,
            name: body.name || 'New screen',
            location: body.location || '',
            tags: [],
            profileId: null,
            settingsOverride: {},
            plexUsername: null,
            createdAt: new Date().toISOString(),
            lastSeenAt: null,
            clientInfo: { screen: { w: 1920, h: 1080, dpr: 1 } },
            by: { step: 1, paused: false, isDark: false, isAway: false, isNew: true },
        });
        return { deviceId: id, deviceSecret: 'made-up' };
    },
    'GET /api/devices/:id': ({ params }) => describe(known(params.id)),
    'PATCH /api/devices/:id': ({ params, body }) => {
        const screen = Object.assign(known(params.id), body, {
            updatedAt: new Date().toISOString(),
        });
        live.tell('device-updated', { id: screen.id });
        return describe(screen);
    },
    'DELETE /api/devices/:id': ({ params }) => {
        known(params.id);
        state.screens = state.screens.filter(one => one.id !== params.id);
        return done();
    },
    'POST /api/devices/:id/command': ({ params, body }) => {
        const isThere = live.command(known(params.id).id, body.type, body.payload);
        return isThere ? { queued: false, live: true, ack: { status: 'ok' } } : { queued: true };
    },
    'POST /api/devices/:id/pairing-code': ({ params, body }) => {
        const screen = known(params.id);
        // Nobody can type the code here, so the made-up screen does
        setTimeout(() => {
            Object.assign(screen.by, { isNew: false, isAway: false });
            live.log('INFO', `[Device] ${screen.name} is connected`);
            live.tell('device-ws', { deviceId: screen.id });
        }, 8000);
        const code = String(Math.floor(100000 + Math.random() * 900000));
        return { code, expiresInMs: body.ttlMs || 600000 };
    },
    'POST /api/devices/:id/merge': ({ params, body }) => {
        known(params.id);
        const gone = (body.sourceIds || []).filter(id => id !== params.id);
        state.screens = state.screens.filter(one => !gone.includes(one.id));
        return { ok: true, merged: gone.length };
    },
    'GET /api/devices/:id/preview': ({ params }) => describe(known(params.id)),

    'GET /api/profiles': () => state.profiles,
    'POST /api/profiles': ({ body }) => {
        const profile = { ...body, id: `profile-${Date.now().toString(36)}` };
        state.profiles.push(profile);
        return profile;
    },
    'PATCH /api/profiles/:id': ({ params, body }) => {
        const profile = state.profiles.find(one => one.id === params.id);
        if (!profile) throw new Refusal('This profile does not exist any more', 404);
        return Object.assign(profile, body);
    },
    'DELETE /api/profiles/:id': ({ params }) => {
        state.profiles = state.profiles.filter(one => one.id !== params.id);
        for (const one of state.screens) if (one.profileId === params.id) one.profileId = null;
        return done();
    },

    'GET /api/plex/users': () => ({
        success: true,
        users: ['Robin', 'Sam', 'Charlie'].map(username => ({ username })),
    }),
    'GET /api/players': () => ({
        players: [
            { id: 'plex:film-room', name: 'Film room', source: 'plex', playing: true },
            { id: 'plex:bedroom', name: 'Bedroom', source: 'plex', playing: false },
            { id: 'jellyfin:tablet', name: 'Tablet', source: 'jellyfin', playing: false },
        ],
        libraries: ['Films', 'Series', 'Music'],
    }),
    'GET /api/:type/sessions': ({ params }) => ({
        sessions: sessions(params.type),
        isActive: true,
        serverName: params.type === 'plex' ? 'Home' : 'Upstairs',
    }),
});

/* ---- Titles ---- */

const isFound = words => title =>
    words
        .toLowerCase()
        .split(/\s+/)
        .every(word => `${title.title} ${title.year}`.toLowerCase().includes(word));

/** Games and music only come by when they were asked for */
function media({ query = {}, body }) {
    const wish = { ...query, ...body };
    const is = key => ['1', 'true', true].includes(wish[key]);
    if (is('gamesOnly')) return state.games;
    if (is('musicMode')) return state.albums;
    if (wish.titles === 'coming') return library.coming();
    if (wish.titles === 'library') return library.titles();
    return library.playlist();
}

Object.assign(routes, {
    'GET /get-media': media,
    'POST /api/admin/media/preview': media,
    'GET /get-music-artists': () => state.albums,
    'GET /api/media/lookup': ({ query }) => {
        const found = library.playlist().find(one => one.key === query.key);
        if (!found) throw new Refusal('This title is not found', 404);
        return found;
    },
    'GET /api/admin/media/search': ({ query }) => {
        const from = query.source;
        const all = from === 'romm' ? state.games : library.titles();
        return {
            results: all
                .filter(one => ['any', one.source].includes(from || 'any'))
                .filter(isFound(query.q || ''))
                .slice(0, Number(query.limit) || 24)
                .map(({ key, title, year, type, source, posterUrl, backgroundUrl }) => ({
                    key,
                    title,
                    year,
                    type,
                    source,
                    posterUrl,
                    backdropUrl: backgroundUrl,
                })),
        };
    },
    'GET /api/admin/media/details': ({ query }) => {
        const found = library.playlist().find(one => one.key === query.key) || {};
        return { details: { key: query.key, title: found.title, cast: [], director: null } };
    },
    'GET /api/admin/refresh-media': library.counts,
    'POST /api/admin/refresh-media': async () => {
        await new Promise(resolve => setTimeout(resolve, 700));
        live.log('INFO', '[Library] Read again', { titles: library.playlist().length });
        return library.counts();
    },

    'GET /api/admin/source-status': () => {
        const server = type => state.config.mediaServers.find(one => one.type === type);
        const one = (enabled, configured = true) => ({
            enabled: !!enabled,
            configured,
            lastFetch: new Date(START).toISOString(),
            lastFetchMs: START,
        });
        return {
            plex: one(server('plex')?.enabled),
            jellyfin: one(server('jellyfin')?.enabled),
            romm: one(server('romm')?.enabled),
        };
    },
    'GET /api/admin/:type-server-status': ({ params }) => {
        const server = state.config.mediaServers.find(one => one.type === params.type);
        return {
            enabled: !!server?.enabled,
            configured: !!server,
            connected: true,
            serverName: server?.name,
        };
    },
    'POST /api/admin/test-arr': () => done('It answers'),
    'POST /api/admin/test-player': ({ body }) => ({
        ...done(`${body.type === 'kodi' ? 'Kodi' : 'Home Assistant'} answers`),
        ...(body.type !== 'kodi' && {
            players: [
                { id: 'media_player.kitchen', name: 'Kitchen speaker' },
                { id: 'media_player.living_room', name: 'Living room TV' },
            ],
        }),
    }),
    'POST /api/admin/test-:type': ({ params }) =>
        done(`${{ plex: 'Plex', jellyfin: 'Jellyfin', romm: 'RomM' }[params.type]} answers`),
    'POST /api/admin/:type-libraries': ({ params }) => ({
        success: true,
        missingLibraries: [],
        libraries: [
            { key: '1', id: '1', name: 'Films', type: 'movie' },
            { key: '2', id: '2', name: 'Series', type: 'show' },
            ...(params.type === 'plex'
                ? [{ key: '3', id: '3', name: 'Music', type: 'artist' }]
                : []),
        ].map(one => ({
            ...one,
            itemCount:
                one.type === 'artist'
                    ? new Set(state.albums.map(album => album.artist)).size
                    : library.of(params.type, [one.name]).length,
        })),
    }),
    'POST /api/admin/:type-collections': ({ params }) => library.groups(params.type),
    'GET /api/admin/:type-genres-with-counts': ({ params }) => genres(params.type),
    'POST /api/admin/:type-genres-with-counts': ({ params }) => genres(params.type),
    'GET /api/admin/:type-qualities-with-counts': ({ params }) => ({
        qualities: library
            .tally(params.type, one => one.quality)
            .map(([quality, count]) => ({ quality, count })),
        partial: false,
    }),
    'GET /api/sources/:type/ratings-with-counts': ({ params }) => ({
        success: true,
        data: library
            .tally(params.type, one => one.contentRating)
            .map(([rating, count]) => ({ rating, count })),
    }),
    'GET /api/admin/plex/music-genres': () =>
        [...new Set(state.albums.flatMap(one => one.genres))].map(tag => ({ tag })),
    'GET /api/admin/plex/music-artists': () => ({
        artists: [...new Set(state.albums.map(one => one.artist))].map(title => ({ title })),
    }),
    'POST /api/admin/romm-platforms': () => ({
        platforms: [...new Set(state.games.map(one => one.platform))].map(label => ({
            value: label.toLowerCase().replace(' ', '-'),
            label,
            count: state.games.filter(one => one.platform === label).length,
        })),
    }),
    'POST /api/admin/filter-preview': ({ body }) => {
        const count = (type, rules) => {
            const { movies = [], shows = [] } = body[type] || {};
            const names = [...movies, ...shows];
            return names.length ? library.of(type, names, rules || {}).length : 0;
        };
        return {
            success: true,
            counts: {
                plex: count('plex', body.filtersPlex),
                jellyfin: count('jellyfin', body.filtersJellyfin),
            },
        };
    },
});

const genres = type => ({
    genres: library.tally(type, one => one.genres).map(([genre, count]) => ({ genre, count })),
    partial: false,
});

/* ---- Settings ---- */

/** What somebody types as a key is not kept, not even here: only that there is one */
function hide(value, before) {
    if (Array.isArray(value)) return value.map((one, i) => hide(one, before?.[i]));
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(
        Object.entries(value).map(([key, one]) => {
            if (!/^(apiKey|password|token)$/.test(key)) return [key, hide(one, before?.[key])];
            return [key, one === '' ? '' : one === null ? (before?.[key] ?? '') : true];
        })
    );
}

Object.assign(routes, {
    'GET /api/admin/config': () => ({
        config: state.config,
        env: { SERVER_PORT: '4000', DEBUG: 'false', PLEX_TOKEN: true, JELLYFIN_API_KEY: true },
        security: { is2FAEnabled: false },
        server: { ipAddress: '192.168.1.5' },
    }),
    'POST /api/admin/config': ({ body }) => {
        const { config } = state;
        const before = JSON.stringify([
            config.mediaServers,
            config.comingSoon,
            config.libraryLimits,
        ]);
        deepMerge(config, hide(structuredClone(body.config || {}), config));
        const { mediaServers, comingSoon, libraryLimits } = config;
        live.log('INFO', '[Admin] Settings saved');
        return {
            ...done('Configuration saved successfully'),
            restartRequired: false,
            restartReasons: [],
            mediaRefreshing: before !== JSON.stringify([mediaServers, comingSoon, libraryLimits]),
        };
    },

    'GET /api/admin/config-backups': () => state.backups,
    'POST /api/admin/config-backups': () => {
        const made = backup(new Date());
        state.backups.unshift(made);
        return made;
    },
    'GET /api/admin/config-backups/schedule': () => state.config.backups,
    'POST /api/admin/config-backups/schedule': ({ body }) => {
        Object.assign(state.config.backups, body);
        return { ...done(), ...state.config.backups };
    },
    'POST /api/admin/config-backups/cleanup': ({ body }) => {
        const before = state.backups.length;
        state.backups = state.backups.slice(0, body.keep);
        return { deleted: before - state.backups.length, kept: state.backups.length };
    },
    'POST /api/admin/config-backups/restore': () => ({ ...done(), restartRequired: false }),
    'PATCH /api/admin/config-backups/:id': ({ params, body }) =>
        Object.assign(state.backups.find(one => one.id === params.id) || {}, body),
    'DELETE /api/admin/config-backups/:id': ({ params }) => {
        state.backups = state.backups.filter(one => one.id !== params.id);
        return done();
    },
});

/* ---- Your own files ---- */

const fileName = path => path.split('/').pop();
const hasFile = (all, name) => Object.keys(all).some(path => fileName(path) === name);

/** What somebody chose stays in this tab: the page only gets an address of it in the browser */
async function upload(form, put, isThere) {
    const wish = form.get('ifExists');
    let count = 0;
    for (const file of form.getAll('files')) {
        if (isThere(file.name) && wish === 'ask')
            throw new Refusal('This file is already there', 409, { code: 'exists' });
        const name =
            isThere(file.name) && wish === 'keep'
                ? file.name.replace(/(\.\w+)?$/, ` (${Date.now() % 1000})$1`)
                : file.name;
        put(name, { size: file.size, url: URL.createObjectURL(file) });
        count++;
    }
    return { success: true, uploadedFiles: count };
}

const FOLDERS = ['backgrounds', 'complete', 'complete/plex-export', 'motion', 'posters'];
const kindOf = path => (/\.zip$/i.test(path) ? 'zip' : 'file');
function browse(at) {
    const inside = at ? `${at}/` : '';
    const paths = Object.keys(state.files).filter(path => path.startsWith(inside));
    return {
        currentPath: at,
        directories: FOLDERS.filter(
            folder => folder.startsWith(inside) && !folder.slice(inside.length).includes('/')
        )
            .filter(folder => folder !== at)
            .map(folder => {
                const own = paths.filter(path => path.startsWith(`${folder}/`));
                return {
                    name: folder.slice(inside.length),
                    itemCount: own.length,
                    sizeBytes: own.reduce((sum, path) => sum + state.files[path].size, 0),
                };
            }),
        files: paths
            .filter(path => !path.slice(inside.length).includes('/'))
            .map(path => ({
                name: path.slice(inside.length),
                sizeBytes: state.files[path].size,
                ...(kindOf(path) === 'zip' && { zipPills: state.files[path].inside }),
            })),
    };
}

/** Which titles a posterpack is asked for */
function chosenFor({ sourceType, itemIds, libraryIds = [], options = {}, platformId }) {
    if (sourceType === 'romm')
        return state.games.filter(
            one => itemIds || one.platform.toLowerCase().replace(' ', '-') === platformId
        );
    if (itemIds?.length) return library.titles().filter(one => itemIds.includes(one.key));
    const names = libraryIds.map(id => ({ 1: 'Films', 2: 'Series' })[id]).filter(Boolean);
    const rules = options.filtersPlex || options.filtersJellyfin || {};
    return library.of(sourceType, names, rules);
}

/** Takes a moment, as if it were real */
function make(job, titles, ready) {
    const all = {
        id: `job-${Date.now().toString(36)}-${state.jobs.length}`,
        status: 'running',
        created: new Date().toISOString(),
        totalItems: titles.length,
        processedItems: 0,
        progress: 0,
        ...job,
    };
    state.jobs.unshift(all);
    const timer = setInterval(() => {
        if (all.status !== 'running') return clearInterval(timer);
        const title = titles[all.processedItems];
        if (title) ready(title);
        all.processedItems = Math.min(titles.length, all.processedItems + 1);
        all.progress = (all.processedItems / titles.length) * 100;
        if (all.processedItems < titles.length) return;
        clearInterval(timer);
        all.status = 'completed';
        all.results = { totalGenerated: titles.length, totalFailed: 0, failed: [] };
    }, 700);
    return { success: true, jobId: all.id };
}

Object.assign(routes, {
    'GET /api/local/browse': ({ query }) => browse(query.path || ''),
    'GET /api/local/search': ({ query }) =>
        Object.entries(state.files)
            .filter(([path]) => fileName(path).toLowerCase().includes(query.query.toLowerCase()))
            .map(([path, { size }]) => ({
                name: fileName(path),
                path,
                type: 'file',
                sizeBytes: size,
            })),
    'POST /api/local/scan': () => ({ ...done(), metadataCreated: 0 }),
    'POST /api/local/upload': ({ body }) => {
        const folder = body.get('targetDirectory') || 'posters';
        return upload(
            body,
            (name, file) => (state.files[`${folder}/${name}`] = file),
            name => `${folder}/${name}` in state.files
        );
    },
    'POST /api/local/bulk-delete': ({ body }) => {
        for (const path of body.paths || []) delete state.files[path];
        return done();
    },
    'POST /api/local/bulk-download': refuse('Downloading is not part of this demo'),
    'POST /api/local/cleanup': ({ body }) => {
        for (const { path } of body.operations || [])
            for (const file of Object.keys(state.files))
                if (file.startsWith(`${path}/`)) delete state.files[file];
        return { ...done(), errors: [] };
    },
    'GET /api/local/jobs': () => ({ jobs: state.jobs.map(job => ({ ...job })) }),
    'POST /api/local/jobs/:id/cancel': ({ params }) => {
        const job = state.jobs.find(one => one.id === params.id);
        if (job) job.status = 'cancelled';
        return done();
    },
    'POST /api/local/preview-posterpack': ({ body }) => ({
        success: true,
        estimatedToGenerate: chosenFor(body).length,
    }),
    'POST /api/local/generate-posterpack': ({ body }) =>
        make(
            { type: 'posterpack-generation', sourceType: body.sourceType },
            chosenFor(body),
            title => {
                state.files[
                    `complete/${body.sourceType}-export/${title.title} (${title.year}).zip`
                ] = {
                    size: 2500000 + title.title.length * 31000,
                    url: title.posterUrl,
                    inside: ['poster', 'background', 'metadata'],
                };
            }
        ),
    'POST /api/local/motion-jobs': ({ body }) =>
        make({ type: 'motion-posterpack', motion: { title: body.title } }, [body], ({ title }) => {
            state.files[`motion/${title}.zip`] = {
                size: 9100000,
                url: body.posterUrl,
                inside: ['motion'],
            };
        }),

    'GET /api/own-posters': () => ({
        pictures: Object.entries(state.own).map(([name, { size, url }]) => ({
            name,
            title: name.replace(/\.\w+$/, ''),
            size,
            url,
        })),
    }),
    'POST /api/own-posters': ({ body }) =>
        upload(
            body,
            (name, file) => (state.own[name] = file),
            name => hasFile(state.own, name)
        ),
    'DELETE /api/own-posters/:name': ({ params }) => {
        delete state.own[params.name];
        return done();
    },
});

/* ---- The system ---- */

/** A calm line over the last hours, always the same one */
const wave = (i, low, high) => low + ((Math.sin(i / 7) + Math.sin(i / 3.1) + 2) / 4) * (high - low);
const history = values =>
    Array.from({ length: 96 }, (_, i) => ({
        timestamp: Date.now() - (95 - i) * 15 * 60 * 1000,
        ...values(i),
    }));
const GB = 1024 ** 3;

const pictures = () =>
    [...state.library, ...state.coming].map((one, index) => ({
        filename: `${one.slug}-${index}.webp`,
        size: 64000 + ((index * 37123) % 190000),
        mtime: START - index * 47 * 60 * 1000,
        url: one.posterUrl,
        thumbnailUrl: one.posterUrl,
    }));
const ORDERS = {
    newest: (a, b) => b.mtime - a.mtime,
    oldest: (a, b) => a.mtime - b.mtime,
    largest: (a, b) => b.size - a.size,
    smallest: (a, b) => a.size - b.size,
};

const dashboard = ids => {
    const cards = ids.map(id => {
        const { name } = known(id);
        const entity = `posterrama_${id.replace(/-/g, '_')}`;
        return [
            '- type: entities',
            `  title: ${name}`,
            '  entities:',
            `    - switch.${entity}_power`,
            `    - select.${entity}_mode`,
            `    - button.${entity}_next`,
            `    - button.${entity}_previous`,
        ].join('\n');
    });
    return `type: grid\ncards:\n${cards.join('\n').replace(/^/gm, '  ')}\n`;
};

Object.assign(routes, {
    'GET /health': () => ({
        status: 'ok',
        service: 'posterrama',
        version: VERSION,
        // Just restarted, for whoever waits for that
        uptime: state.isRestarting ? 0.5 : uptime(),
    }),
    'POST /api/admin/restart-app': () => {
        state.isRestarting = true;
        return done();
    },
    'GET /api/admin/status': () => ({
        app: { status: 'running' },
        disk: { available: '61.4 GB available', status: 'success' },
        uptimeSeconds: 11 * 24 * 3600 + 5 * 3600 + uptime(),
    }),
    'GET /api/admin/performance': () => ({
        cpu: { usage: Math.round(wave(uptime() / 10, 4, 19)) },
        memory: { usage: 38, used: '1.5 GB', total: '4 GB' },
        disk: { usage: 47, used: '54.2 GB', total: '115.6 GB' },
    }),
    'GET /api/admin/performance/metrics': () => ({
        success: true,
        data: {
            requests: {
                current: {
                    requestsPerMinute: 24,
                    latency: { average: 9, median: 4, p95: 31, p99: 62 },
                    errorRate: 0,
                },
                history: history(i => ({
                    p95: wave(i, 18, 58),
                    requestsPerMinute: wave(i + 9, 12, 44),
                })),
                topEndpoints: [
                    ['GET /image', 8120, 11],
                    ['POST /api/devices/heartbeat', 5764, 3],
                    ['GET /get-config', 2310, 2],
                    ['GET /get-media', 188, 14],
                    ['GET /api/plex/sessions', 960, 2],
                ].map(([path, count, avgLatency]) => ({ path, count, avgLatency, errorRate: 0 })),
            },
            cache: { current: { hitRate: 94 }, history: [] },
            websocket: {
                current: { activeDevices: state.screens.filter(one => !one.by.isAway).length },
            },
            system: {
                history: history(i => ({ cpu: wave(i, 3, 27), memory: wave(i + 4, 35, 42) })),
            },
        },
    }),
    'GET /api/v1/metrics/dashboard': () => ({ summary: { averageResponseTime: 9 } }),
    'GET /api/v1/metrics/dashboard-kpi': () => ({
        success: true,
        kpi: {
            fallbackRate: { total: 0 },
            libraryFreshness: { lastSync: { timestamp: START - 23 * 60 * 1000, source: 'plex' } },
            mostDisplayed: {
                totalDisplays: 4212,
                items: state.library
                    .slice(0, 5)
                    .map(({ title }, i) => ({ title, count: 96 - i * 7 })),
            },
        },
    }),
    'POST /api/v1/metrics/track-display': () => done(),
    'POST /api/telemetry/error': () => done(),

    'GET /api/admin/logs': ({ query }) => {
        const wanted = { error: /^ERROR$/, warn: /^(ERROR|WARN)$/ }[query.level] || /./;
        const logs = state.log.filter(one => wanted.test(one.level));
        return {
            success: true,
            logs: logs.slice(-(Number(query.limit) || 200)),
            pagination: { total: logs.length },
        };
    },
    'GET /api/admin/logs/level': () => ({ currentLevel: state.level || 'info' }),
    'POST /api/admin/logs/level': ({ body }) => {
        state.level = body.level;
        return done();
    },

    'GET /api/admin/cache-stats': () => ({
        diskUsage: { imageCache: 0.42 * GB, logFiles: 3.1 * 1024 ** 2 },
        diskFreeBytes: 61.4 * GB,
        cachePerformance: { combinedHitRatio: 0.94 },
    }),
    'GET /api/admin/cache/browser': ({ query }) => {
        const files = pictures().sort(ORDERS[query.sort] || ORDERS.newest);
        const all = files.reduce((sum, one) => sum + one.size, 0);
        return {
            success: true,
            files,
            pagination: { totalFiles: files.length, hasNext: false },
            analytics: { totalFiles: files.length, totalSizeMB: all / 1024 ** 2 },
        };
    },
    'GET /api/admin/cache/analyze': () => ({
        success: true,
        analysis: {
            qualityTiers: {
                preview: { count: 5, totalMB: 0.4 },
                medium: { count: 8, totalMB: 1.1 },
                high: { count: 4, totalMB: 0.9 },
            },
        },
    }),
    'POST /api/admin/cleanup-cache': () => done('Nothing had to be removed'),
    'POST /api/admin/clear-image-cache': () => done('All copies are removed'),

    'GET /api/admin/update-check': () => ({
        currentVersion: VERSION,
        latestVersion: VERSION,
        hasUpdate: false,
        container: false,
        releaseUrl: null,
        releaseNotes: null,
    }),
    'GET /api/admin/update/status': () => ({ phase: 'idle', progress: 0, isUpdating: false }),
    'GET /api/admin/update/backups': () => [],
    'POST /api/admin/update/:what': refuse('Updates are not part of this demo'),

    'GET /api/admin/mqtt/status': () => {
        const { enabled, broker } = state.config.mqtt;
        return {
            enabled,
            connected: enabled,
            broker: { host: broker.host },
            devices_published: state.screens.length,
        };
    },
    'POST /api/admin/mqtt/reconnect': () => done(),
    'POST /api/admin/mqtt/republish': () => done('All screens are announced again'),
    'POST /api/admin/mqtt/test-connection': () => done('The broker answers'),
    'POST /api/admin/mqtt/generate-dashboard': ({ body }) => ({
        success: true,
        yaml: dashboard(body.deviceIds || []),
    }),

    'GET /api/admin/api-key/status': () => ({ hasKey: state.hasKey }),
    'GET /api/admin/api-key': () => ({ apiKey: 'only-a-demo-this-key-opens-nothing' }),
    'POST /api/admin/api-key/generate': () => {
        state.hasKey = true;
        return { apiKey: 'only-a-demo-this-key-opens-nothing' };
    },
    'POST /api/admin/api-key/revoke': () => {
        state.hasKey = false;
        return done();
    },
    'POST /api/admin/change-password': refuse(NO_LOGIN),
    'POST /api/admin/2fa/:what': refuse(NO_LOGIN),
    'GET /api/admin/profile/photo': async () =>
        state.photo ? (await fetch(state.photo)).blob() : null,
    'POST /api/admin/profile/photo': async ({ body }) => {
        const reader = new FileReader();
        reader.readAsDataURL(body.get('avatar'));
        await new Promise(resolve => (reader.onload = resolve));
        state.photo = reader.result;
        return done();
    },
    'DELETE /api/admin/profile/photo': () => {
        state.photo = null;
        return done();
    },
});

/* ---- Finding the answer ---- */

const pattern = path =>
    new RegExp(`^${path.replace(/[\\.]/g, '\\$&').replace(/:(\w+)/g, '(?<$1>[^/]+?)')}$`);

/** The route for an address; a fixed one goes before one with a part that differs */
function find(method, path) {
    const exact = routes[`${method} ${path}`];
    if (exact) return { handler: exact, params: {} };
    for (const [address, handler] of Object.entries(routes)) {
        const [verb, own] = address.split(' ');
        if (verb !== method || !own.includes(':')) continue;
        const found = pattern(own).exec(path);
        if (!found) continue;
        const params = Object.entries(found.groups).map(([key, value]) => [
            key,
            decodeURIComponent(value),
        ]);
        return { handler, params: Object.fromEntries(params) };
    }
    return null;
}

module.exports = { start, routes, find, state };
