/**
 * The settings for the app on the phone: the same lists as the admin draws, with what is chosen now
 * and what has to be kept for every choice. The app only has to show them, so a setting that is
 * added to the admin is in the app as well.
 */

const MODE_KEYS = ['cinemaMode', 'wallartMode.enabled'];
const ORDER = 'cinema.header.contextHeaders.priorityOrder';
const TIMES = 'displaySchedule';
/** These need a computer: a phone that changes the port loses its own connection */
const NOT_HERE = ['serverPort'];
/** More steps than this do not get their names sent along */
const MOST_STEPS = 400;

const clone = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const getPath = (object, path) => path.split('.').reduce((at, key) => at?.[key], object);
function setPath(object, path, value) {
    const keys = path.split('.');
    const last = keys.pop();
    let at = object;
    for (const key of keys) {
        if (!at[key] || typeof at[key] !== 'object' || Array.isArray(at[key])) at[key] = {};
        at = at[key];
    }
    at[last] = value;
}
function dropPath(object, path) {
    const [key, ...rest] = path.split('.');
    if (!object || typeof object !== 'object' || !Object.hasOwn(object, key)) return;
    if (rest.length) dropPath(object[key], rest.join('.'));
    if (!rest.length || (isObject(object[key]) && !Object.keys(object[key]).length))
        delete object[key];
}
const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);

/** @returns {any} */
const listOf = name => require(`../public/admin-ui/${name}.js`);
let lists;
/** The lists of the admin. They are modules for a browser, that ask nothing of it. */
function load() {
    if (lists) return lists;
    const look = listOf('look-settings');
    const system = listOf('system-settings');
    const looks = look.allLookFields().map(one => one.field);
    const systems = system
        .allSystemFields()
        .map(one => one.field)
        .filter(field => !NOT_HERE.includes(field.key));
    const moments = look.MOMENTS.map(one => `cinema.header.contextHeaders.${one.id}`);
    lists = {
        look,
        system,
        describe: listOf('fields').describe,
        together: listOf('together').TOGETHER,
        lookKeys: [...new Set([...MODE_KEYS, ...looks.map(one => one.key), ...moments])],
        systemKeys: systems.map(one => one.key),
        byKey: new Map([...systems, ...looks].map(field => [field.key, field])),
    };
    return lists;
}

/** What the library can give */
const has = config => {
    const isThere = (type, more = (/** @type {any} */ _one) => true) =>
        (config.mediaServers || []).some(one => one.type === type && one.enabled && more(one));
    return {
        romm: isThere('romm', one => one.url),
        music: isThere('plex', one => one.musicLibraryNames?.length),
        youtube: !!config.comingSoon?.enabled || isThere('jellyfin'),
    };
};

/**
 * @param {Object} about
 * @param {any} about.config - The settings for every screen
 * @param {any} [about.device] - Only for this screen
 * @param {any} [about.profile] - The profile of that screen
 * @param {Record<string, any>} [about.set] - What was changed and is not kept yet, by path
 * @param {boolean} [about.hasLiving] - Whether this server can make posters live
 */
function describeSettings({ config, device, profile, set = {}, hasLiving = false }) {
    const { look, system, describe, together, lookKeys, systemKeys, byKey } = load();
    look.setLiving(hasLiving);
    const allowed = device ? [...lookKeys, TIMES] : [...lookKeys, ...systemKeys];

    /* ---- What it is now ---- */
    const base = clone(config) || {};
    if (device) {
        const own = clone(device.settingsOverride) || {};
        // Somebody can have asked for a mode with this word alone
        if (look.MODES.some(([mode]) => mode === own.mode)) {
            setPath(own, 'cinemaMode', own.mode === 'cinema');
            setPath(own, 'wallartMode.enabled', own.mode === 'wallart');
        }
        for (const layer of [profile?.settings, own])
            for (const key of allowed) {
                const value = getPath(layer, key);
                if (value !== undefined) setPath(base, key, clone(value));
            }
    }
    for (const key of allowed)
        if (getPath(base, key) === undefined && byKey.has(key))
            setPath(base, key, clone(byKey.get(key).def));
    for (const one of look.MOMENTS) {
        const key = `cinema.header.contextHeaders.${one.id}`;
        const text = getPath(base, key);
        if (text === undefined || (one.was && text === one.was)) setPath(base, key, one.def);
    }
    if (getPath(base, ORDER)?.length !== look.MOMENTS.length)
        setPath(
            base,
            ORDER,
            look.MOMENTS.map(one => one.id)
        );
    const setMode = (to, mode) => {
        setPath(to, 'cinemaMode', mode === 'cinema');
        setPath(to, 'wallartMode.enabled', mode === 'wallart');
    };
    setMode(base, look.modeOf(base));

    const draft = clone(base);
    for (const [key, value] of Object.entries(set))
        if (allowed.includes(key)) setPath(draft, key, clone(value));
    const v = key => {
        const stored = getPath(draft, key);
        return byKey.get(key)?.read ? byKey.get(key).read(stored, v) : stored;
    };
    const mode = look.modeOf(draft);
    const there = has(config);

    /* ---- One setting ---- */
    /** Everything that has to be kept when this is chosen */
    const kept = (field, value) => {
        const all = look.keptFor(field, value);
        for (const to of field.copies || [])
            all[to] = field.copyAs ? field.copyAs(value, to) : all[field.key];
        if (field.clears && value) all[field.clears] = false;
        return Object.assign(all, (value && field.starts?.(v)) || {});
    };
    const problemOf = (field, value) => {
        if (field.check && typeof value === 'string') return field.check(value);
        if (field.validate && Array.isArray(value))
            return value.map(one => field.validate(one)).find(Boolean) || '';
        if (field.type === 'number' && !(value >= field.min && value <= field.max))
            return `From ${field.min} to ${field.max}`;
        return '';
    };
    const drawn = field => {
        const shown = look.shownIn(field, v);
        const about = {
            key: field.key,
            label: field.label,
            help: !field.help || (field.helpWhen && !field.helpWhen(v)) ? '' : field.help,
            part: field.part || '',
            kind: field.type,
            value: field.type === 'secret' ? '' : (shown ?? null),
            text: field.type === 'secret' ? '' : describe(field, shown),
            problem: problemOf(field, shown),
        };
        const choices = (options, isNow) =>
            options.map(([id, title]) => ({
                title,
                isOn: isNow(id),
                set: kept(field, id),
            }));
        // The explanation of the dashboard tells where things are there
        if (field.key === TIMES)
            return {
                ...about,
                kind: 'times',
                help: 'A screen that is off is black and loads nothing. The TV itself stays on.',
            };
        if (field.key === 'syncEnabled')
            return { ...about, kind: 'choice', options: choices(together, id => id === shown) };
        if (field.type === 'switch')
            return { ...about, on: kept(field, true), off: kept(field, false) };
        if (field.options) {
            const fits = field.options
                .flatMap(one => (one.group ? one.options : [one]))
                .filter(([id]) => {
                    if (id === shown) return true;
                    const from = field.comesFrom?.[id];
                    return (!from || there[from]) && (!field.offers || field.offers(id, v));
                });
            if (field.type === 'multi')
                return {
                    ...about,
                    options: fits.map(([id, title]) => {
                        const isOn = !!shown?.includes(id);
                        const next = isOn
                            ? shown.filter(one => one !== id)
                            : [...(shown || []), id];
                        const value = next.length || !field.atLeast ? next : [field.atLeast];
                        return { title, isOn, set: kept(field, value) };
                    }),
                };
            const options = choices(fits, id => id === shown);
            if (!options.some(one => one.isOn) && ![undefined, null, ''].includes(shown))
                options.unshift({
                    title: field.other?.(shown) || String(shown),
                    isOn: true,
                    set: kept(field, shown),
                });
            return { ...about, options };
        }
        if (field.type === 'moments')
            return {
                ...about,
                moments: shown.map(id => {
                    const one = look.MOMENTS.find(moment => moment.id === id);
                    const key = `cinema.header.contextHeaders.${id}`;
                    return {
                        id,
                        key,
                        label: one?.label || id,
                        help: one?.help || '',
                        text: v(key) || '',
                    };
                }),
                texts: look.TEXTS,
            };
        const { min, max, step = 1, unit = '' } = field;
        const steps = (max - min) / step;
        return {
            ...about,
            ...(min !== undefined && { min, max, step }),
            unit,
            placeholder: field.placeholder || '',
            ...(field.maxlength && { most: field.maxlength }),
            ...(field.input && { input: field.input }),
            // For the number under a finger that is still moving
            ...(field.type === 'range' &&
                steps <= MOST_STEPS && {
                    names: Array.from({ length: Math.floor(steps + 1e-6) + 1 }, (_, i) =>
                        describe(field, Number((min + i * step).toFixed(6)))
                    ),
                }),
            // What goes along with it, and how what is shown becomes what is kept
            also: field.copies || [],
            ...(field.write && field.type === 'range' && { factor: field.write(1) }),
            ...(field.type === 'text-choice' && { kind: 'text', texts: look.TEXTS }),
        };
    };
    const fieldsOf = list =>
        list
            .filter(field => !NOT_HERE.includes(field.key))
            .filter(field => !field.when || field.when(v))
            // What needs something that is not there is not offered, unless it is on
            .filter(
                field =>
                    !field.needs || field.needsWhen || there[field.needs] || look.shownIn(field, v)
            )
            .map(drawn);
    const topicOf = topic => ({
        id: topic.id,
        title: topic.title,
        help: topic.help || '',
        text: topic.summary?.(v) || topic.says?.(v) || '',
        ...(look.isOn(topic, v) !== undefined && { isOn: look.isOn(topic, v) }),
        fields: fieldsOf(topic.fields),
    });

    /* ---- The pages ---- */
    const topics = look.TOPICS[mode].filter(topic => !topic.when || topic.when(v));
    const groups = look.GROUPS.map(([id, title]) => ({
        id,
        title: id === 'screen' && !device ? 'The screens' : title,
        topics: topics.filter(topic => topic.group === id).map(topicOf),
    }));
    if (device)
        groups
            .find(one => one.id === 'screen')
            .topics.push(
                topicOf({
                    id: 'times',
                    title: 'On and off times',
                    summary: () => describe(byKey.get(TIMES), v(TIMES)),
                    fields: [byKey.get(TIMES)],
                })
            );
    const isMusic = mode === 'wallart' && v('wallartMode.musicMode.enabled');
    const ready = look.LOOKS[isMusic ? 'music' : mode].map(one => {
        const all = Object.entries(one.set).reduce(
            (sum, [key, value]) => Object.assign(sum, kept(byKey.get(key) || { key }, value)),
            {}
        );
        return {
            title: one.label,
            isOn: Object.entries(one.set).every(([key, value]) => same(v(key), value)),
            set: all,
        };
    });

    /* ---- What to send to keep it ---- */
    const changed = allowed.filter(key => !same(getPath(base, key), getPath(draft, key)));
    // What is typed as a secret has nothing to be compared with
    const save = changed.length ? requests() : [];
    function requests() {
        if (device) {
            const settingsOverride = clone(device.settingsOverride) || {};
            for (const key of changed) setPath(settingsOverride, key, clone(getPath(draft, key)));
            if (changed.some(key => MODE_KEYS.includes(key))) {
                settingsOverride.mode = mode;
                setMode(settingsOverride, mode);
            }
            return [patchOf(device, settingsOverride)];
        }
        const out = [];
        const change = {};
        const own = changed.filter(key => !key.startsWith('backups.'));
        for (const key of own) {
            setPath(change, key, clone(getPath(draft, key)));
        }
        if (own.length)
            out.push({
                method: 'POST',
                path: '/api/admin/config',
                body: { config: change, env: {} },
            });
        if (own.length < changed.length)
            out.push({
                method: 'POST',
                path: '/api/admin/config-backups/schedule',
                body: Object.fromEntries(
                    ['enabled', 'time', 'retention', 'retentionDays'].map(key => [
                        key,
                        v(`backups.${key}`),
                    ])
                ),
            });
        if (changed.some(key => key.startsWith('mqtt.')))
            out.push({ method: 'POST', path: '/api/admin/mqtt/reconnect', body: {} });
        if (changed.some(key => byKey.get(key)?.restart))
            out.push({ method: 'POST', path: '/api/admin/restart-app', body: {} });
        return out;
    }

    /** Back to what the other screens show */
    const reset = () => {
        const settingsOverride = clone(device?.settingsOverride) || {};
        const before = clone(settingsOverride);
        for (const key of ['mode', ...allowed]) dropPath(settingsOverride, key);
        return same(before, settingsOverride) ? null : patchOf(device, settingsOverride);
    };

    return {
        mode,
        modes: look.MODES.map(([id, title, help]) => {
            const to = {};
            setMode(to, id);
            return {
                id,
                title,
                help,
                isOn: id === mode,
                set: Object.fromEntries(MODE_KEYS.map(key => [key, getPath(to, key)])),
            };
        }),
        looks: ready,
        groups: groups.filter(one => one.topics.some(topic => topic.fields.length)),
        system: device
            ? []
            : system.TOPICS.filter(topic => topic.fields?.length && topic.id !== 'front-row').map(
                  topic => ({ ...topicOf(topic), glyph: topic.glyph })
              ),
        /** For the example of a screen, that is not kept */
        preview: Object.fromEntries(
            [...new Set(lookKeys.map(key => key.split('.')[0]))].map(key => [key, draft[key]])
        ),
        changed,
        save,
        reset: reset(),
        restarts: save.some(one => one.path.endsWith('/restart-app')),
    };
}

const patchOf = (device, settingsOverride) => ({
    method: 'PATCH',
    path: `/api/devices/${encodeURIComponent(device.id)}`,
    body: { settingsOverride },
});

module.exports = { describeSettings };
