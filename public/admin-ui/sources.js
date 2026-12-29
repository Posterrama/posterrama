// The pages of the sources: Plex, Jellyfin, RomM and TMDB with the streaming services.
import { h, fill, button, note, toast, warn, plural, debounce, confirm } from './ui.js';
import { get, post, loadSettings, saveSettings, restart } from './api.js';
import { finish, howMany, limitsOf, limitsButton } from './reading.js';
import { multi } from './fields.js';
import { settingsForm } from './form.js';
import { turnedComing } from './coming.js';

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

/** Something is wrong with one field: said next to it */
export const wrong = (field, message) => Object.assign(new Error(message), { body: { field } });

const UNREADABLE = 'Cannot be read now';
const INCOMPLETE = 'Some libraries cannot be read now, so more can be missing here';
const gone = name => `not found in ${name} any more`;

/**
 * Choices that come from the server; while they load, or when that fails, the chosen ones stay.
 * load() returns the choices, or { options, sure } when it knows that there are no others: then a
 * chosen one that is not among them is marked with the text in `gone`. With `problem` it says that
 * something could not be read. `told` says whether the page already tells why.
 */
function live({ load, empty, gone: lost, told = () => false, ...field }) {
    return {
        ...field,
        type: 'custom',
        draw: (value, set) => {
            const box = h('div', { style: { display: 'grid', gap: '10px' } });
            let chosen = value || [];
            let inner;
            let fit;
            const draw = ({ options, sure, problem }) => {
                // The sources do not look at capitals either
                const small = new Map(options.map(([id]) => [String(id).toLowerCase(), id]));
                const exact = new Set(options.map(([id]) => id));
                fit = list =>
                    list.map(id =>
                        exact.has(id) ? id : (small.get(String(id).toLowerCase()) ?? id)
                    );
                inner = multi(
                    options,
                    fit(chosen),
                    next => {
                        chosen = next;
                        set(next);
                    },
                    {
                        label: field.label,
                        empty: problem || (typeof empty === 'function' ? empty() : empty),
                        gone: sure && lost,
                    }
                );
                // Without any choice the problem takes their place
                const said = problem && options.length + chosen.length > 0;
                fill(box, said && h('p', { class: 'soft small' }, problem), inner);
            };
            box.set = next => {
                if (JSON.stringify(next || []) === JSON.stringify(chosen)) return;
                chosen = next || [];
                inner?.set(fit(chosen));
            };
            box.reload = async () => {
                if (!inner) fill(box, h('span', { class: 'soft' }, 'Loading'));
                try {
                    const answer = await load();
                    draw(Array.isArray(answer) ? { options: answer } : answer);
                } catch (error) {
                    draw({
                        options: chosen.map(id => [id, id]),
                        problem: told() ? UNREADABLE : error.message,
                    });
                }
            };
            box.reload();
            return box;
        },
    };
}

/** Filters: an empty list, or one from only a part of the library, does not tell what is gone */
const known = (options, partial) => ({
    options,
    sure: options.length > 0 && !partial,
    problem: partial && (options.length ? INCOMPLETE : UNREADABLE),
});

/** The genres of the libraries in use, with how many titles have them */
const askGenres = type =>
    type === 'jellyfin'
        ? post('/api/admin/jellyfin-genres-with-counts')
        : get('/api/admin/plex-genres-with-counts');
export const genresOf = async type => (await askGenres(type)).genres || [];

const FILTER_FIELDS = ({ type, has, name, told }) =>
    [
        { type: 'note', text: 'Choose nothing to show everything.' },
        live({
            key: 'genres',
            label: 'Genres',
            empty: has ? 'No genres found' : 'Connect first',
            gone: gone(name),
            told,
            load: async () => {
                if (!has) return [];
                const { genres = [], partial } = await askGenres(type);
                return known(
                    genres.map(one => [one.genre, one.genre, one.count]),
                    partial
                );
            },
        }),
        live({
            key: 'ratings',
            label: 'Age ratings',
            empty: has ? 'No age ratings found' : 'Connect first',
            gone: gone(name),
            told,
            load: async () => {
                if (!has) return [];
                const { data, partial } = await get(`/api/sources/${type}/ratings-with-counts`);
                return known(
                    (data || []).map(one => [one.rating, one.rating, one.count]),
                    partial
                );
            },
        }),
        {
            key: 'includeUnrated',
            label: 'Also titles without an age rating',
            help: 'Turn this off to show only titles with one of the ratings above',
            type: 'switch',
            def: true,
            when: v => v('ratings').length > 0,
        },
        type === 'plex' &&
            live({
                key: 'qualities',
                label: 'Picture quality',
                empty: has ? 'No qualities found' : 'Connect first',
                gone: gone(name),
                told,
                load: async () => {
                    if (!has) return [];
                    const { qualities, partial } = await get(
                        `/api/admin/${type}-qualities-with-counts`
                    );
                    return known(
                        (qualities || []).map(one => [one.quality, one.quality, one.count]),
                        partial
                    );
                },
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

/**
 * A first connection is made to be used, but the switch for that is easy to miss. So when it works,
 * ask. Returns whether to use it, and why not when it does not work.
 */
export async function useNow(name, test, { text } = {}) {
    try {
        const answer = await test();
        if (answer?.success === false) throw new Error(answer.message || answer.error);
    } catch (error) {
        return { problem: `Saved, but not in use yet. ${error.message}` };
    }
    return {
        yes: await confirm({
            title: `${name} answers. Use it now?`,
            text:
                text ||
                `Then posters from ${name} come on your screens. Posterrama restarts for this.`,
            yes: 'Use it',
            no: 'Not yet',
        }),
    };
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

export async function mediaServer(box, type, { changed, counted }) {
    const about = SERVERS[type];
    const { config, env } = await loadSettings(true);
    let limits = limitsOf(config);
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
        includeUnrated: source.includeUnrated !== false,
        qualities: csv(source.qualityFilter),
        yearFilter: source.yearFilter ? String(source.yearFilter) : '',
        recentlyAddedOnly: !!source.recentlyAddedOnly,
        recentlyAddedDays: source.recentlyAddedDays || 30,
    };
    const ready = !!host && has;
    // Whether to use it was already asked here
    let decided = false;
    const isNew = () =>
        !decided &&
        (!!form.value('secret') ||
            ['hostname', 'port', 'insecure'].some(key => form.value(key) !== stored[key]));

    /* What is typed now goes along, so that connecting works before saving */
    let libraries;
    // Names of libraries that are there but cannot be chosen
    let others = [];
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
        if (!canAsk()) return Promise.resolve([]);
        return (libraries ||= post(`/api/admin/${type}-libraries`, typed()).then(
            answer => {
                others = answer.others || [];
                return answer.libraries || [];
            },
            error => {
                libraries = undefined;
                throw error;
            }
        ));
    };
    // With the saved connection the note at the top says why something cannot be read
    const explained = () =>
        source.enabled &&
        !form?.value('secret') &&
        ['hostname', 'port', 'insecure'].every(key => !form || form.value(key) === stored[key]);
    const canAsk = () => !!typed().hostname && !!(has || form?.value('secret'));
    const libraryField = (key, label, kind, help) =>
        live({
            key,
            label,
            help,
            empty: 'None found',
            gone: gone(about.name),
            told: explained,
            load: async () => {
                const list = await askLibraries();
                const chosen = (form ? form.value(key) : stored[key]) || [];
                return {
                    sure: canAsk(),
                    options: [
                        ...list
                            .filter(one => one.type === kind)
                            .map(one => [one.name, one.name, one.itemCount]),
                        ...others.filter(one => chosen.includes(one)).map(one => [one, one]),
                    ],
                };
            },
        });
    // Something is there at once, so that the page does not jump when the answers come
    const state = h('span', {}, `Looking for ${about.name}.`);
    const match = h('span', {}, 'Counting the titles that are left with these choices.');
    const told = note(h('span', {}, state, ' ', match));
    told.hidden = !source.enabled;
    const lost = note(
        `None of the libraries you chose is in ${about.name} any more, so nothing is shown from it. Choose others below.`,
        { kind: 'warn' }
    );
    lost.hidden = true;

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
                      told: explained,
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
                      told: explained,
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
    const filters = FILTER_FIELDS({
        type,
        has: ready && source.enabled,
        name: about.name,
        told: explained,
    });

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
        onChange: () => {
            look();
            countSoon();
        },
        save: async (draft, keys) => {
            if (draft.enabled && !draft.hostname)
                throw wrong('hostname', `Type the address of ${about.name} first`);
            if (draft.enabled && !has && !draft.secret)
                throw wrong('secret', `Type the ${about.secretName.toLowerCase()} first`);
            const first =
                isNew() && !draft.enabled && !keys.includes('enabled') && canAsk()
                    ? await useNow(about.name, () => post(`/api/admin/test-${type}`, typed()))
                    : {};
            if (first.yes) draft.enabled = true;
            decided ||= first.yes !== undefined;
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
                includeUnrated: draft.includeUnrated,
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
            if (answer) answer.restartRequired ||= keys.includes('enabled') || !!first.yes;
            await finish(
                answer,
                draft.enabled
                    ? `It continues with ${about.name}.`
                    : `It continues without ${about.name}.`,
                counted
            );
            if (first.problem) warn(first.problem);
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
            look();
            if (form.value('enabled'))
                return void toast(answer?.message || `${about.name} answers`);
            if (!isNew())
                return void toast(`${about.name} answers. Turn on “Use ${about.name}” to show it.`);
            decided = true;
            form.change('enabled', true);
            toast(`${about.name} answers, and is turned on. Choose what to show, then save.`, {
                time: 7000,
            });
        },
    });
    form.section(0).append(h('div', { class: 'group' }, connect));

    /* Whether anything that was chosen is still there */
    async function look() {
        const list = canAsk() ? await askLibraries().catch(() => null) : null;
        const chosen = [...form.value('movies'), ...form.value('shows')];
        const there = new Set([...(list || []).map(one => one.name), ...others]);
        lost.hidden = !list || !chosen.length || chosen.some(one => there.has(one));
    }

    /* How many titles are left with these choices */
    const countSoon = debounce(() => count(), 700);
    let counting;
    async function count() {
        if (!ready || !source.enabled) return (match.textContent = '');
        const mine = (counting = {});
        const list = await askLibraries().catch(() => null);
        if (mine !== counting) return;
        if (!list) return (match.textContent = '');
        const v = form.value;
        const every = !v('movies').length && !v('shows').length;
        const pick = (key, kind) =>
            list.filter(one => one.type === kind && (every || v(key).includes(one.name)));
        const picked = { movies: pick('movies', 'movie'), shows: pick('shows', 'show') };
        const all = {};
        for (const key in picked)
            all[key] = picked[key].reduce((sum, one) => sum + (one.itemCount || 0), 0);
        const rules = {
            years: yearProblem(v('yearFilter')) ? '' : v('yearFilter'),
            genres: v('genres').join(','),
            ratings: v('ratings').join(','),
            includeUnrated: v('includeUnrated'),
            qualities: v('qualities').join(','),
            recentOnly: v('recentlyAddedOnly'),
            recentDays: v('recentlyAddedDays'),
        };
        const some =
            rules.years || rules.genres || rules.ratings || rules.qualities || rules.recentOnly;
        // Films and series apart, because each has its own maximum
        const left = some
            ? Object.fromEntries(
                  await Promise.all(
                      Object.keys(all).map(async key => {
                          if (!picked[key].length) return [key, 0];
                          const chosen = {
                              movies: [],
                              shows: [],
                              [key]: picked[key].map(one => one.name),
                          };
                          const answer = await post('/api/admin/filter-preview', {
                              plex: type === 'plex' ? chosen : { movies: [], shows: [] },
                              jellyfin: type === 'jellyfin' ? chosen : { movies: [], shows: [] },
                              [type === 'plex' ? 'filtersPlex' : 'filtersJellyfin']: rules,
                          }).catch(() => null);
                          return [key, answer?.counts?.[type]];
                      })
                  )
              )
            : all;
        if (mine !== counting) return;
        const numbers = Object.values(left);
        if (!numbers.every(Number.isFinite)) return (match.textContent = '');
        const total = one => one.movies + one.shows;
        const used = {};
        for (const key in left) used[key] = Math.min(left[key], limits[key]);
        told.classList.toggle('warn', !total(left));
        match.textContent = [
            total(left) === total(all)
                ? `${plural(total(all), 'title')} to choose from.`
                : `${plural(total(left), 'title')} of ${total(all).toLocaleString('en-US')} left with these choices.`,
            total(used) < total(left) &&
                `At a time ${howMany(left, used)} are used, picked at random each time your library is read.`,
        ]
            .filter(Boolean)
            .join(' ');
    }
    if (source.enabled)
        get(`/api/admin/${type}-server-status`).then(
            answer => {
                if (answer.configured === false) return (state.textContent = '');
                told.classList.toggle('bad', !answer.connected);
                state.textContent = answer.connected
                    ? `Connected to ${answer.serverName || about.name}.`
                    : answer.error || `${about.name} does not answer. Check the address.`;
            },
            error => (state.textContent = error.message)
        );
    fill(box, told, lost, form.node, form.bar);
    form.section(1).append(h('div', { class: 'group' }, limitsButton(counted)));
    look();
    count();
    /** After reading the library again: the numbers can be different */
    form.counted = async () => {
        limits = limitsOf((await loadSettings()).config);
        libraries = undefined;
        await count();
    };
    return form;
}

/* ---- RomM ---- */

export async function romm(box, { app, changed, counted }) {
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
    // Whether to use it was already asked here
    let decided = false;
    const isNew = () =>
        !decided &&
        (!!form.value('password') ||
            ['url', 'username', 'insecureHttps'].some(key => form.value(key) !== stored[key]));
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
                        gone: gone('RomM'),
                        load: async () => {
                            if (!typed().url || !(has || form?.value('password'))) return [];
                            const { platforms = [] } = await post(
                                '/api/admin/romm-platforms',
                                typed()
                            );
                            return known(
                                platforms.map(one => [one.value, one.label || one.slug, one.count])
                            );
                        },
                    }),
                ],
            },
        ],
        stored,
        secrets: { password: has },
        restarts: ['enabled', 'url', 'username', 'password', 'insecureHttps'],
        save: async (draft, keys) => {
            if (draft.enabled && !draft.url) throw wrong('url', 'Type the address of RomM first');
            if (draft.url && !/^https?:\/\//i.test(draft.url))
                throw wrong('url', 'The address starts with http:// or https://');
            if (draft.enabled && !draft.username)
                throw wrong('username', 'Type the username first');
            if (draft.enabled && !has && !draft.password)
                throw wrong('password', 'Type the password first');
            const complete = draft.url && draft.username && (has || draft.password);
            const first =
                isNew() && !draft.enabled && !keys.includes('enabled') && complete
                    ? await useNow('RomM', () => post('/api/admin/test-romm', typed()))
                    : {};
            if (first.yes) draft.enabled = true;
            decided ||= first.yes !== undefined;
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
            if (answer) {
                answer.restartRequired ||= again;
                answer.mediaRefreshing ||= draft.enabled;
            }
            await finish(
                answer,
                draft.enabled ? 'It continues with RomM.' : 'It continues without RomM.',
                counted
            );
            if (first.problem) warn(first.problem);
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
                    if (form.value('enabled')) return void toast(answer?.message || 'RomM answers');
                    if (!isNew()) return void toast('RomM answers. Turn on “Use RomM” to show it.');
                    decided = true;
                    form.change('enabled', true);
                    toast('RomM answers, and is turned on. Save to use it.', { time: 7000 });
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

export async function tmdb(box, { changed, counted }) {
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
                            'Free, after you make an account: the API Key or the API Read Access Token, both work. Also used for trailers and where to watch. ',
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
                        empty: () =>
                            has ? `${UNREADABLE}. Try the key above.` : 'Save a key first',
                        gone: gone('TMDB'),
                        load: async () => {
                            if (!has) return [];
                            const { genres = [], error } = await get('/api/admin/tmdb-genres');
                            if (error) throw new Error(error);
                            return known(
                                genres.map(one =>
                                    typeof one === 'string' ? [one, one] : [one.name, one.name]
                                )
                            );
                        },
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
                region: source.watchRegion || streaming.region || 'US',
                minRating: Number(streaming.minRating) || 0,
                newReleases: !!streaming.newReleases,
                services: SERVICES.map(([id]) => id).filter(id => streaming[id]),
            },
        },
        secrets: { secret: has },
        save: async draft => {
            const on = draft.enabled || draft.streaming.enabled;
            if (on && !has && !draft.secret) throw wrong('secret', 'Type the key of TMDB first');
            if (
                draft.streaming.enabled &&
                !draft.streaming.services.length &&
                !draft.streaming.newReleases
            )
                throw wrong('streaming.services', 'Choose at least one streaming service');
            let problem;
            if (!on && !has && draft.secret) {
                // A first key: it can be only for trailers, or also for posters
                const answer = await post('/api/admin/test-tmdb', {
                    apiKey: draft.secret,
                    category: draft.category,
                }).catch(error => ({ error: error.message }));
                if (answer?.success)
                    draft.enabled = await confirm({
                        title: 'The key works. Show posters from TMDB?',
                        text: 'Also of films and series you do not have yourself. Without this the key is only used for trailers and where to watch.',
                        yes: 'Show them',
                        no: 'Only use the key',
                    });
                else problem = `Saved, but TMDB does not work yet. ${answer?.error || ''}`.trim();
            }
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
                    // Also without a streaming service, for “Where to watch”
                    watchRegion: rest.region,
                    // null keeps the stored key
                    apiKey: draft.secret?.trim() || null,
                },
                streamingSources: {
                    ...rest,
                    ...Object.fromEntries(SERVICES.map(([id]) => [id, services.includes(id)])),
                },
            });
            has ||= !!draft.secret;
            await finish(answer, 'It continues with the new choices.', counted);
            if (problem) warn(problem);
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

/* What was on when TMDB was turned off as a whole, so that the same comes back */
const TMDB_PARTS = 'posterrama-tmdb-parts';
const rememberParts = parts => {
    try {
        localStorage.setItem(TMDB_PARTS, JSON.stringify(parts));
    } catch (_) {
        /* without it the posters of TMDB itself come back */
    }
};
const storedParts = () => {
    try {
        const parts = JSON.parse(localStorage.getItem(TMDB_PARTS)) || {};
        if (parts.tmdb || parts.streaming) return parts;
    } catch (_) {
        /* as if there was nothing */
    }
    return { tmdb: true };
};

/** The switch in the list of sources: on only works when it is set up */
export async function turn(type, on, app, counted) {
    const { config, env } = await loadSettings(true);
    if (type === 'tmdb') {
        if (on && !(config.tmdbSource?.apiKey || env.TMDB_API_KEY)) {
            app.go('library/tmdb');
            warn('TMDB needs a key first');
            return false;
        }
        const was = {
            tmdb: !!config.tmdbSource?.enabled,
            streaming: !!config.streamingSources?.enabled,
        };
        if (!on) rememberParts(was);
        const parts = on ? storedParts() : {};
        const answer = await saveSettings({
            tmdbSource: { ...config.tmdbSource, enabled: !!parts.tmdb, apiKey: null },
            ...((was.streaming || parts.streaming) && {
                streamingSources: { enabled: !!parts.streaming },
            }),
        });
        await finish(answer, undefined, counted);
        return true;
    }
    if (type === 'coming') {
        const comingSoon = turnedComing(config.comingSoon, on);
        if (!comingSoon) {
            app.go('library/coming');
            warn('Fill in the connection first');
            return false;
        }
        await finish(await saveSettings({ comingSoon }), undefined, counted);
        return true;
    }
    const servers = [...(config.mediaServers || [])];
    const at = servers.findIndex(one => one.type === type);
    const one = servers[at] || {};
    const set =
        type === 'local'
            ? true
            : type === 'romm'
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
    if (type === 'local') await saveSettings({ localDirectory: { enabled: on } });
    else {
        servers[at] = { ...one, enabled: on };
        const change = { mediaServers: servers };
        if (type === 'romm' && !on && config.wallartMode?.gamesOnly)
            change.wallartMode = { gamesOnly: false };
        await saveSettings(change);
    }
    await restart();
    return true;
}
