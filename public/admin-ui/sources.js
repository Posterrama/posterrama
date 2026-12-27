// The pages of the sources: Plex, Jellyfin, RomM and TMDB with the streaming services.
import { h, fill, button, note, toast, warn, plural, debounce, confirm } from './ui.js';
import { get, post, loadSettings, saveSettings, restart } from './api.js';
import { multi } from './fields.js';
import { settingsForm } from './form.js';

const EXAMPLE_HOST = 'your-server-address'; // from the example settings: means nothing is filled in
const csv = text =>
    Array.isArray(text)
        ? text
        : String(text || '')
              .split(',')
              .map(part => part.trim())
              .filter(Boolean);

/** Release years as "1995, 2010-2020"; returns what is wrong with a text, or nothing */
export function yearProblem(text) {
    for (const part of csv(text)) {
        const [, from, to = from] = /^(\d{4})(?:\s*-\s*(\d{4}))?$/.exec(part) || [];
        if (!from || Number(from) < 1900 || Number(to) < Number(from))
            return `“${part}” is not a year. Use for example 1995, 2010-2020`;
    }
    return '';
}
export const tidyYears = text =>
    csv(text)
        .map(part => part.replace(/\s*-\s*/, '-'))
        .join(', ');

/** Choices that come from the server; while they load, or when that fails, the chosen ones stay */
function live({ load, empty, ...field }) {
    return {
        ...field,
        type: 'custom',
        draw: (value, set) => {
            const box = h('div', { style: { display: 'grid', gap: '10px' } });
            let chosen = value || [];
            let inner;
            const draw = (options, problem) => {
                inner = multi(
                    options,
                    chosen,
                    next => {
                        chosen = next;
                        set(next);
                    },
                    { label: field.label, empty }
                );
                fill(box, problem && h('p', { class: 'soft small' }, problem), inner);
            };
            box.set = next => {
                if (JSON.stringify(next || []) === JSON.stringify(chosen)) return;
                chosen = next || [];
                inner?.set(chosen);
            };
            box.reload = async () => {
                if (!inner) fill(box, h('span', { class: 'soft' }, 'Loading'));
                try {
                    draw(await load());
                } catch (error) {
                    draw(
                        chosen.map(id => [id, id]),
                        error.message
                    );
                }
            };
            box.reload();
            return box;
        },
    };
}

/** The genres of the libraries in use, with how many titles have them */
export const genresOf = async type =>
    (type === 'jellyfin'
        ? await post('/api/admin/jellyfin-genres-with-counts')
        : await get('/api/admin/plex-genres-with-counts')
    ).genres || [];

const FILTER_FIELDS = ({ type, has }) =>
    [
        { type: 'note', text: 'Choose nothing to show everything.' },
        live({
            key: 'genres',
            label: 'Genres',
            empty: has ? 'No genres found' : 'Connect first',
            load: async () =>
                has ? (await genresOf(type)).map(one => [one.genre, one.genre, one.count]) : [],
        }),
        live({
            key: 'ratings',
            label: 'Age ratings',
            empty: has ? 'No age ratings found' : 'Connect first',
            load: async () =>
                has
                    ? ((await get(`/api/sources/${type}/ratings-with-counts`)).data || []).map(
                          one => [one.rating, one.rating, one.count]
                      )
                    : [],
        }),
        type === 'plex' &&
            live({
                key: 'qualities',
                label: 'Picture quality',
                empty: has ? 'No qualities found' : 'Connect first',
                load: async () =>
                    has
                        ? (
                              (await get(`/api/admin/${type}-qualities-with-counts`)).qualities ||
                              []
                          ).map(one => [one.quality, one.quality, one.count])
                        : [],
            }),
        {
            key: 'yearFilter',
            label: 'Release years',
            type: 'text',
            placeholder: '1995, 2010-2020',
            def: '',
            check: yearProblem,
            maxlength: 200,
        },
        {
            key: 'recentlyAddedOnly',
            label: 'Only what was added lately',
            type: 'switch',
            def: false,
        },
        {
            key: 'recentlyAddedDays',
            label: 'Added in the last',
            type: 'number',
            unit: 'days',
            min: 1,
            max: 365,
            def: 30,
            when: v => v('recentlyAddedOnly'),
        },
    ].filter(Boolean);

/** After saving: some changes only work after a restart, and the server says which */
export async function finish(answer, text) {
    if (answer?.restartRequired) return restart({ text });
    toast('Saved');
}

/* ---- Plex and Jellyfin ---- */

const SERVERS = {
    plex: {
        name: 'Plex',
        port: 32400,
        secret: 'PLEX_TOKEN',
        secretName: 'Token',
        secretHelp: h => [
            'A key that belongs to your account. ',
            h(
                'a',
                {
                    href: 'https://support.plex.tv/articles/204059436-finding-an-authentication-token-x-plex-token/',
                    target: '_blank',
                    rel: 'noopener',
                },
                'How to find it'
            ),
        ],
    },
    jellyfin: {
        name: 'Jellyfin',
        port: 8096,
        secret: 'JELLYFIN_API_KEY',
        secretName: 'API key',
        secretHelp: () => 'Make one in Jellyfin or Emby under Dashboard, API keys.',
    },
};

export async function mediaServer(box, type, { changed }) {
    const about = SERVERS[type];
    const { config, env } = await loadSettings(true);
    const find = settings => (settings.mediaServers || []).find(one => one.type === type);
    const source = find(config) || {};
    const secretKey = source.tokenEnvVar || about.secret;
    let has = !!env[secretKey];
    const host = source.hostname === EXAMPLE_HOST ? '' : source.hostname || '';
    const stored = {
        enabled: !!source.enabled,
        hostname: host,
        port: source.port || about.port,
        insecure: String(env.JELLYFIN_INSECURE_HTTPS || '').toLowerCase() === 'true',
        // The example settings name a library that nobody has
        movies: (host && source.movieLibraryNames) || [],
        shows: (host && source.showLibraryNames) || [],
        music: source.musicLibraryNames || [],
        musicGenres: csv(source.musicFilters?.genres),
        musicArtists: csv(source.musicFilters?.artists),
        genres: csv(source.genreFilter),
        ratings: csv(source.ratingFilter),
        qualities: csv(source.qualityFilter),
        yearFilter: source.yearFilter ? String(source.yearFilter) : '',
        recentlyAddedOnly: !!source.recentlyAddedOnly,
        recentlyAddedDays: source.recentlyAddedDays || 30,
    };
    const ready = !!host && has;

    /* What is typed now goes along, so that connecting works before saving */
    let libraries;
    // Filled below: the choices ask for it while the form is being made
    let form = null;
    const typed = () => {
        const value = key => (form ? form.value(key) : stored[key]);
        const secret = form?.value('secret');
        return {
            hostname: value('hostname'),
            port: value('port'),
            ...(type === 'jellyfin'
                ? { insecureHttps: value('insecure'), ...(secret ? { apiKey: secret } : {}) }
                : secret
                  ? { token: secret }
                  : {}),
        };
    };
    const askLibraries = () => {
        if (!typed().hostname || !(has || form?.value('secret'))) return Promise.resolve([]);
        return (libraries ||= post(`/api/admin/${type}-libraries`, typed()).then(
            answer => answer.libraries || [],
            error => {
                libraries = undefined;
                throw error;
            }
        ));
    };
    const libraryField = (key, label, kind, help) =>
        live({
            key,
            label,
            help,
            empty: 'None found',
            load: async () =>
                (await askLibraries())
                    .filter(one => one.type === kind)
                    .map(one => [one.name, one.name, one.itemCount]),
        });
    const state = h('span');
    const match = h('span');
    const told = note(h('span', {}, state, ' ', match));
    told.hidden = !source.enabled;

    const connection = [
        {
            key: 'enabled',
            label: `Use ${about.name}`,
            help: `Posters from your ${about.name} library`,
            type: 'switch',
            def: false,
        },
        {
            key: 'hostname',
            label: 'Address',
            type: 'text',
            placeholder: '192.168.1.10',
            trim: true,
            maxlength: 253,
            help: `Of the computer where ${about.name} runs`,
            def: '',
        },
        { key: 'port', label: 'Port', type: 'number', min: 1, max: 65535, def: about.port },
        { key: 'secret', label: about.secretName, type: 'secret', help: about.secretHelp(h) },
        type === 'jellyfin' && {
            key: 'insecure',
            label: 'Accept its own certificate',
            help: 'Only when it uses https with a certificate you made yourself',
            type: 'switch',
            def: false,
        },
    ].filter(Boolean);
    const what = [
        libraryField('movies', 'Films from', 'movie'),
        libraryField(
            'shows',
            'Series from',
            'show',
            'With no films and no series chosen, everything is used.'
        ),
    ];
    // Genres and artists are asked per library, by its number
    const musicKeys = async () => {
        if (!source.enabled) return [];
        const chosen = form?.value('music') || stored.music;
        return (await askLibraries())
            .filter(one => one.type === 'artist' && (!chosen.length || chosen.includes(one.name)))
            .map(one => encodeURIComponent(one.key));
    };
    const music =
        type === 'plex'
            ? [
                  {
                      type: 'note',
                      text: 'For the music wall: choose “Only music” under Look, Wallart.',
                  },
                  libraryField(
                      'music',
                      'Music from',
                      'artist',
                      'Choose nothing to use all of them.'
                  ),
                  live({
                      key: 'musicGenres',
                      label: 'Music genres',
                      empty: ready && source.enabled ? 'None found' : 'Connect and save first',
                      load: async () => {
                          const all = new Set();
                          for (const library of await musicKeys())
                              for (const one of await get(
                                  `/api/admin/plex/music-genres?library=${library}`
                              ))
                                  all.add(one.tag);
                          return [...all].sort().map(name => [name, name]);
                      },
                  }),
                  live({
                      key: 'musicArtists',
                      label: 'Artists',
                      empty: ready && source.enabled ? 'None found' : 'Connect and save first',
                      load: async () => {
                          const all = new Set();
                          for (const library of await musicKeys())
                              for (let offset = 0; offset < 5000; offset += 500) {
                                  const { artists = [] } = await get(
                                      `/api/admin/plex/music-artists?library=${library}&limit=500&offset=${offset}`
                                  );
                                  for (const one of artists) all.add(one.title);
                                  if (artists.length < 500) break;
                              }
                          return [...all].sort().map(name => [name, name]);
                      },
                  }),
              ]
            : [];
    const filters = FILTER_FIELDS({ type, has: ready && source.enabled });

    form = settingsForm({
        sections: [
            { title: 'Connection', list: connection },
            { title: 'What to show', list: what },
            { title: 'Only some of it', list: filters },
            music.length && { title: 'Music', list: music },
        ].filter(Boolean),
        stored,
        secrets: { secret: has },
        restarts: ['enabled'],
        onChange: debounce(() => count(), 700),
        save: async (draft, keys) => {
            if (draft.enabled && !draft.hostname)
                throw new Error(`Type the address of ${about.name} first`);
            if (draft.enabled && !has && !draft.secret)
                throw new Error(`Type the ${about.secretName.toLowerCase()} first`);
            // Only the libraries that are named are read, so nothing chosen becomes all of them
            const all = kind => found.filter(one => one.type === kind).map(one => one.name);
            const nothing = !draft.movies.length && !draft.shows.length;
            const found = draft.enabled && (nothing || type === 'plex') ? await askLibraries() : [];
            if (nothing) Object.assign(draft, { movies: all('movie'), shows: all('show') });
            if (type === 'plex' && !draft.music.length) draft.music = all('artist');
            // From what is stored now, or a change made elsewhere would be undone
            const fresh = (await loadSettings(true)).config;
            const servers = [...(fresh.mediaServers || [])];
            const at = servers.findIndex(one => one.type === type);
            const next = at >= 0 ? { ...servers[at] } : { type, name: about.name };
            Object.assign(next, {
                enabled: draft.enabled,
                port: draft.port,
                tokenEnvVar: secretKey,
                movieLibraryNames: draft.movies,
                showLibraryNames: draft.shows,
                genreFilter: draft.genres.join(','),
                ratingFilter: draft.ratings,
                qualityFilter: type === 'plex' ? draft.qualities.join(',') : '',
                recentlyAddedOnly: draft.recentlyAddedOnly,
                recentlyAddedDays: draft.recentlyAddedDays,
            });
            if (draft.hostname) next.hostname = draft.hostname;
            else delete next.hostname;
            if (draft.yearFilter) next.yearFilter = tidyYears(draft.yearFilter);
            else delete next.yearFilter;
            if (type === 'plex') {
                next.musicLibraryNames = draft.music;
                next.musicFilters = {
                    ...next.musicFilters,
                    genres: draft.musicGenres,
                    artists: draft.musicArtists,
                };
            }
            if (at >= 0) servers[at] = next;
            else servers.push(next);
            const change = {};
            if (draft.secret) change[secretKey] = draft.secret.trim();
            if (keys.includes('insecure')) change.JELLYFIN_INSECURE_HTTPS = String(draft.insecure);
            const answer = await saveSettings({ mediaServers: servers }, change);
            has ||= !!draft.secret;
            if (answer) answer.restartRequired ||= keys.includes('enabled');
            await finish(
                answer,
                draft.enabled
                    ? `It continues with ${about.name}.`
                    : `It continues without ${about.name}.`
            );
            changed();
        },
    });

    const connect = button('Connect', {
        icon: 'link',
        onClick: async () => {
            if (!typed().hostname) throw new Error('Type the address first');
            const answer = await post(`/api/admin/test-${type}`, typed());
            if (answer?.success === false) throw new Error(answer.message || answer.error);
            libraries = undefined;
            await form.reload();
            toast(answer?.message || `${about.name} answers`);
        },
    });
    form.section(0).append(h('div', { class: 'group' }, connect));

    /* How many titles are left with these choices */
    async function count() {
        if (!ready || !source.enabled) return (match.textContent = '');
        const list = await askLibraries().catch(() => null);
        if (!list) return;
        const v = form.value;
        const every = !v('movies').length && !v('shows').length;
        const pick = (key, kind) =>
            every ? list.filter(one => one.type === kind).map(one => one.name) : v(key);
        const chosen = { movies: pick('movies', 'movie'), shows: pick('shows', 'show') };
        const all = list
            .filter(one => chosen.movies.includes(one.name) || chosen.shows.includes(one.name))
            .reduce((sum, one) => sum + (one.itemCount || 0), 0);
        const rules = {
            years: yearProblem(v('yearFilter')) ? '' : v('yearFilter'),
            genres: v('genres').join(','),
            ratings: v('ratings').join(','),
            qualities: v('qualities').join(','),
            recentOnly: v('recentlyAddedOnly'),
            recentDays: v('recentlyAddedDays'),
        };
        let left = all;
        if (rules.years || rules.genres || rules.ratings || rules.qualities || rules.recentOnly) {
            const answer = await post('/api/admin/filter-preview', {
                plex: type === 'plex' ? chosen : { movies: [], shows: [] },
                jellyfin: type === 'jellyfin' ? chosen : { movies: [], shows: [] },
                [type === 'plex' ? 'filtersPlex' : 'filtersJellyfin']: rules,
            }).catch(() => null);
            if (!Number.isFinite(answer?.counts?.[type])) return (match.textContent = '');
            left = answer.counts[type];
        }
        told.classList.toggle('warn', !left);
        match.textContent =
            left === all
                ? `${plural(all, 'title')} to choose from.`
                : `${plural(left, 'title')} of ${all.toLocaleString('en-US')} left with these choices.`;
    }
    if (source.enabled)
        get(`/api/admin/${type}-server-status`).then(
            answer => {
                if (answer.configured === false) return;
                told.classList.toggle('bad', !answer.connected);
                state.textContent = answer.connected
                    ? `Connected to ${answer.serverName || about.name}.`
                    : `${about.name} does not answer: ${answer.error || 'check the address'}`;
            },
            error => (state.textContent = error.message)
        );
    fill(box, told, form.node, form.bar);
    count();
    return form;
}

/* ---- RomM ---- */

export async function romm(box, { app, changed }) {
    const { config } = await loadSettings(true);
    const source = (config.mediaServers || []).find(one => one.type === 'romm') || {};
    const has = !!source.password;
    const stored = {
        enabled: !!source.enabled,
        url: source.url || '',
        username: source.username || '',
        insecureHttps: !!source.insecureHttps,
        platforms: source.selectedPlatforms || [],
    };
    // Filled below: the choices ask for it while the form is being made
    let form = null;
    const typed = () => {
        const value = key => (form ? form.value(key) : stored[key]);
        const password = form?.value('password');
        return {
            url: value('url'),
            username: value('username'),
            insecureHttps: value('insecureHttps'),
            ...(password ? { password } : {}),
        };
    };
    form = settingsForm({
        sections: [
            {
                title: 'Connection',
                list: [
                    {
                        key: 'enabled',
                        label: 'Use RomM',
                        help: 'Box art of the games in your collection',
                        type: 'switch',
                        def: false,
                    },
                    {
                        key: 'url',
                        label: 'Address',
                        type: 'text',
                        placeholder: 'http://192.168.1.10:8080',
                        trim: true,
                        def: '',
                        maxlength: 500,
                    },
                    {
                        key: 'username',
                        label: 'Username',
                        type: 'text',
                        trim: true,
                        def: '',
                        maxlength: 200,
                    },
                    { key: 'password', label: 'Password', type: 'secret' },
                    {
                        key: 'insecureHttps',
                        label: 'Accept its own certificate',
                        help: 'Only when it uses https with a certificate you made yourself',
                        type: 'switch',
                        def: false,
                    },
                ],
            },
            {
                title: 'What to show',
                list: [
                    live({
                        key: 'platforms',
                        label: 'Consoles and computers',
                        help: 'Choose nothing to use all of them.',
                        empty: 'Connect first',
                        load: async () =>
                            typed().url && (has || form?.value('password'))
                                ? (
                                      (await post('/api/admin/romm-platforms', typed()))
                                          .platforms || []
                                  ).map(one => [one.value, one.label || one.slug, one.count])
                                : [],
                    }),
                ],
            },
        ],
        stored,
        secrets: { password: has },
        restarts: ['enabled', 'url', 'username', 'password', 'insecureHttps'],
        save: async (draft, keys) => {
            if (draft.enabled && !draft.url) throw new Error('Type the address of RomM first');
            if (draft.url && !/^https?:\/\//i.test(draft.url))
                throw new Error('The address starts with http:// or https://');
            if (draft.enabled && (!draft.username || (!has && !draft.password)))
                throw new Error('Type the username and the password first');
            const fresh = (await loadSettings(true)).config;
            const servers = [...(fresh.mediaServers || [])];
            const at = servers.findIndex(one => one.type === 'romm');
            const next = at >= 0 ? { ...servers[at] } : { type: 'romm', name: 'RomM' };
            Object.assign(next, {
                enabled: draft.enabled,
                url: draft.url.replace(/\/+$/, ''),
                username: draft.username,
                insecureHttps: draft.insecureHttps,
                selectedPlatforms: draft.platforms,
            });
            if (draft.password) next.password = draft.password;
            if (at >= 0) servers[at] = next;
            else servers.push(next);
            const change = { mediaServers: servers };
            // Without RomM there is nothing for a wall with only games
            if (!draft.enabled && fresh.wallartMode?.gamesOnly)
                change.wallartMode = { gamesOnly: false };
            const answer = await saveSettings(change);
            const again = keys.some(key => key !== 'platforms');
            if (answer) answer.restartRequired ||= again;
            await finish(
                answer,
                draft.enabled ? 'It continues with RomM.' : 'It continues without RomM.'
            );
            if (!again) await post('/api/admin/refresh-media').catch(() => {});
            changed();
        },
    });
    form.section(0).append(
        h(
            'div',
            { class: 'group' },
            button('Connect', {
                icon: 'link',
                onClick: async () => {
                    if (!typed().url) throw new Error('Type the address first');
                    const answer = await post('/api/admin/test-romm', typed());
                    if (answer?.success === false) throw new Error(answer.message || answer.error);
                    await form.reload();
                    toast(answer?.message || 'RomM answers');
                },
            })
        )
    );
    fill(
        box,
        stored.enabled &&
            !config.wallartMode?.gamesOnly &&
            note(
                'Games do not mix with films. They show in Wallart when you choose “Only games”.',
                {
                    action: button('Go there', { onClick: () => app.go('look/content/wallart') }),
                }
            ),
        form.node,
        form.bar
    );
    return form;
}

/* ---- TMDB and streaming services ---- */

const REGIONS =
    'US NL GB DE FR CA AU ES IT BR MX AR JP KR IN CN RU BE AT CH SE NO DK FI PL CZ HU PT GR TR IL ZA EG SA AE TH SG MY ID PH VN TW HK NZ CL CO PE VE UY EC BO PY';
const SERVICES = [
    ['netflix', 'Netflix'],
    ['disney', 'Disney+'],
    ['prime', 'Prime Video'],
    ['hbo', 'HBO Max'],
    ['hulu', 'Hulu'],
    ['apple', 'Apple TV+'],
    ['paramount', 'Paramount+'],
    ['crunchyroll', 'Crunchyroll'],
];
const CATEGORIES = [
    {
        group: 'Films',
        options: [
            ['popular', 'Popular films'],
            ['top_rated', 'Best rated films'],
            ['now_playing', 'In the cinema now'],
            ['upcoming', 'Coming to the cinema'],
            ['latest', 'Newest films'],
            ['discover_movie', 'All kinds of films'],
        ],
    },
    {
        group: 'Series',
        options: [
            ['tv_popular', 'Popular series'],
            ['tv_top_rated', 'Best rated series'],
            ['tv_on_the_air', 'Series that are running'],
            ['tv_airing_today', 'On television today'],
            ['tv_latest', 'Newest series'],
            ['discover_tv', 'All kinds of series'],
        ],
    },
    {
        group: 'Talked about',
        options: [
            ['trending_all_day', 'Everything, today'],
            ['trending_movie_day', 'Films, today'],
            ['trending_tv_day', 'Series, today'],
            ['trending_all_week', 'Everything, this week'],
            ['trending_movie_week', 'Films, this week'],
            ['trending_tv_week', 'Series, this week'],
        ],
    },
];

export async function tmdb(box, { changed }) {
    const { config, env } = await loadSettings(true);
    const source = config.tmdbSource || {};
    const streaming = config.streamingSources || {};
    let has = !!(source.apiKey || env.TMDB_API_KEY);
    const names = new Intl.DisplayNames(['en'], { type: 'region' });
    const regions = REGIONS.split(' ')
        .map(id => [id, names.of(id) || id])
        .sort((a, b) => a[1].localeCompare(b[1]));
    const rating = v => (v ? `${v} of 10` : 'Every rating');
    const form = settingsForm({
        sections: [
            {
                title: 'Key',
                list: [
                    {
                        key: 'secret',
                        label: 'Key of TMDB',
                        type: 'secret',
                        help: [
                            'Free, after you make an account. Also used for trailers and where to watch. ',
                            h(
                                'a',
                                {
                                    href: 'https://www.themoviedb.org/settings/api',
                                    target: '_blank',
                                    rel: 'noopener',
                                },
                                'Get a key'
                            ),
                        ],
                    },
                ],
            },
            {
                title: 'Films and series from TMDB',
                list: [
                    {
                        key: 'enabled',
                        label: 'Show posters from TMDB',
                        help: 'Also of films you do not have yourself',
                        type: 'switch',
                        def: false,
                    },
                    {
                        key: 'category',
                        label: 'Which ones',
                        type: 'select',
                        options: CATEGORIES,
                        def: 'popular',
                    },
                    {
                        key: 'minRating',
                        label: 'Only from a rating of',
                        type: 'range',
                        min: 0,
                        max: 10,
                        step: 0.5,
                        def: 0,
                        show: rating,
                    },
                    {
                        key: 'yearFilter',
                        label: 'Release years',
                        type: 'text',
                        placeholder: '1995, 2010-2020',
                        def: '',
                        check: yearProblem,
                        maxlength: 200,
                    },
                    live({
                        key: 'genres',
                        label: 'Genres',
                        help: 'Choose nothing for all genres.',
                        empty: 'Save a key first',
                        load: async () =>
                            has
                                ? ((await get('/api/admin/tmdb-genres')).genres || []).map(one =>
                                      typeof one === 'string' ? [one, one] : [one.name, one.name]
                                  )
                                : [],
                    }),
                ],
            },
            {
                title: 'Streaming services',
                list: [
                    {
                        key: 'streaming.enabled',
                        label: 'Show what is on streaming services',
                        type: 'switch',
                        def: false,
                    },
                    {
                        key: 'streaming.region',
                        label: 'Country',
                        help: 'Also for “Where to watch” in cinema',
                        type: 'select',
                        options: regions,
                        def: 'US',
                    },
                    {
                        key: 'streaming.services',
                        label: 'Services',
                        type: 'multi',
                        options: SERVICES,
                        def: [],
                    },
                    {
                        key: 'streaming.newReleases',
                        label: 'New on all services',
                        type: 'switch',
                        def: false,
                    },
                    {
                        key: 'streaming.minRating',
                        label: 'Only from a rating of',
                        type: 'range',
                        min: 0,
                        max: 10,
                        step: 0.5,
                        def: 0,
                        show: rating,
                    },
                ],
            },
        ],
        stored: {
            enabled: !!source.enabled,
            category: source.category || 'popular',
            minRating: Number(source.minRating) || 0,
            yearFilter: source.yearFilter ? String(source.yearFilter) : '',
            genres: csv(source.genreFilter),
            streaming: {
                enabled: !!streaming.enabled,
                region: streaming.region || 'US',
                minRating: Number(streaming.minRating) || 0,
                newReleases: !!streaming.newReleases,
                services: SERVICES.map(([id]) => id).filter(id => streaming[id]),
            },
        },
        secrets: { secret: has },
        save: async draft => {
            const on = draft.enabled || draft.streaming.enabled;
            if (on && !has && !draft.secret) throw new Error('Type the key of TMDB first');
            if (
                draft.streaming.enabled &&
                !draft.streaming.services.length &&
                !draft.streaming.newReleases
            )
                throw new Error('Choose at least one streaming service');
            const fresh = (await loadSettings(true)).config;
            const { services, ...rest } = draft.streaming;
            const answer = await saveSettings({
                tmdbSource: {
                    ...fresh.tmdbSource,
                    enabled: draft.enabled,
                    category: draft.category,
                    minRating: draft.minRating,
                    // Not left out: null makes the stored one empty
                    yearFilter: tidyYears(draft.yearFilter) || null,
                    genreFilter: draft.genres.join(','),
                    // null keeps the stored key
                    apiKey: draft.secret?.trim() || null,
                },
                streamingSources: {
                    ...rest,
                    ...Object.fromEntries(SERVICES.map(([id]) => [id, services.includes(id)])),
                },
            });
            has ||= !!draft.secret;
            await finish(answer, 'It continues with the new choices.');
            await form.reload();
            changed();
        },
    });
    form.section(0).append(
        h(
            'div',
            { class: 'group' },
            button('Try the key', {
                icon: 'check',
                onClick: async () => {
                    const key = form.value('secret');
                    if (!key && !has) throw new Error('Type the key first');
                    const answer = await post('/api/admin/test-tmdb', {
                        apiKey: key || 'stored_key',
                        category: form.value('category'),
                    });
                    if (!answer.success) throw new Error(answer.error || answer.message);
                    toast('The key works');
                },
            }),
            button('Try the streaming services', {
                onClick: async () => {
                    const key = form.value('secret');
                    if (!key && !has) throw new Error('Type the key first');
                    const answer = await post('/api/admin/test-tmdb', {
                        apiKey: key || 'stored_key',
                        testType: 'streaming',
                        region: form.value('streaming.region'),
                    });
                    if (!answer.success) throw new Error(answer.error || answer.message);
                    toast(
                        `This works: ${plural(answer.totalResults || 0, 'title')} in this country`
                    );
                },
            })
        )
    );
    fill(box, form.node, form.bar);
    return form;
}

/** The switch in the list of sources: on only works when it is set up */
export async function turn(type, on, app) {
    const { config, env } = await loadSettings(true);
    if (type === 'tmdb') {
        if (on && !(config.tmdbSource?.apiKey || env.TMDB_API_KEY)) {
            warn('TMDB needs a key first');
            app.go('library/tmdb');
            return false;
        }
        const answer = await saveSettings({
            tmdbSource: { ...config.tmdbSource, enabled: on, apiKey: null },
        });
        await finish(answer);
        return true;
    }
    if (type === 'local') {
        const answer = await saveSettings({ localDirectory: { enabled: on } });
        await finish(
            answer,
            on ? 'It continues with your own files.' : 'It continues without your own files.'
        );
        return true;
    }
    const servers = [...(config.mediaServers || [])];
    const at = servers.findIndex(one => one.type === type);
    const one = servers[at] || {};
    const set =
        type === 'romm'
            ? one.url && one.username && one.password
            : one.hostname &&
              one.hostname !== EXAMPLE_HOST &&
              env[one.tokenEnvVar || SERVERS[type].secret];
    if (on && !set) {
        app.go(`library/${type}`);
        warn('Fill in the connection first');
        return false;
    }
    const sure = await confirm({
        title: on ? 'Turn on and restart?' : 'Turn off and restart?',
        text: 'Posterrama restarts for this. Your screens connect again by themselves.',
        yes: 'Continue',
    });
    if (!sure) return false;
    servers[at] = { ...one, enabled: on };
    const change = { mediaServers: servers };
    if (type === 'romm' && !on && config.wallartMode?.gamesOnly)
        change.wallartMode = { gamesOnly: false };
    await saveSettings(change);
    await restart();
    return true;
}
