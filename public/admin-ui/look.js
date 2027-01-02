// Look: how the screens look, with a live preview of every change.
import {
    h,
    fill,
    icon,
    button,
    seg,
    toast,
    warn,
    menu,
    dialog,
    confirm,
    note,
    debounce,
    busy,
    plural,
    poster,
} from './ui.js';
import { get, post, patch, del, loadSettings, saveSettings, changeProfile, on } from './api.js';
import { fields, multi, getPath, setPath, describe, select, askText } from './fields.js';
import { nameOf, clearOwn, overrideOf } from './screen-tools.js';
import { askPlayers, playerChips } from './player-choice.js';
import {
    MODES,
    TOPICS,
    GROUPS,
    LOOKS,
    TEXTS,
    MOMENTS,
    modeOf,
    allLookFields,
    LOOK_PARTS,
    settingsOf,
    shownIn,
    keptFor,
    isOn,
} from './look-settings.js';
// >>> Front Row: the online demo leaves this out, see scripts/build-demo.js
import { setLiving } from './look-settings.js';
import { livingPosters } from './front-row.js';
// <<< Front Row

const clone = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const FIELDS = allLookFields();
const LISTS = [
    'cinema.presets.headerTexts',
    'cinema.presets.footerTexts',
    'cinema.presets.customStyles',
];
const MODE_KEYS = ['cinemaMode', 'wallartMode.enabled'];
const MOMENT_KEYS = MOMENTS.map(one => `cinema.header.contextHeaders.${one.id}`);
/** Everything this page can change; the rest of the settings stays untouched */
export const KEYS = [
    ...new Set([
        'cinemaMode',
        'wallartMode.enabled',
        ...FIELDS.map(one => one.field.key), // Some belong to every mode
        ...MOMENT_KEYS,
        ...LISTS,
    ]),
];
const ONE = 'screen:';
const isOne = target => target.startsWith(ONE);
const DISPLAY = [...new Set(KEYS.map(key => key.split('.')[0]))];

/* The draft outlives the page, so looking something up elsewhere does not lose it */
const state = {
    target: '', // '' for every screen, else the id of a profile, or ONE and the id of a screen
    base: null,
    draft: null,
    config: null, // all settings of the server
    env: {},
    profiles: [],
    screens: [],
    history: [],
    topic: '',
    direction: '',
};

/** The settings as shown: what is stored, with the usual value where nothing is stored yet */
function complete(stored) {
    const config = clone(stored) || {};
    for (const { field } of FIELDS)
        if (getPath(config, field.key) === undefined) setPath(config, field.key, clone(field.def));
    MOMENTS.forEach((one, i) => {
        const text = getPath(config, MOMENT_KEYS[i]);
        if (text === undefined || (one.was && text === one.was))
            setPath(config, MOMENT_KEYS[i], one.def);
    });
    const order = 'cinema.header.contextHeaders.priorityOrder';
    if (getPath(config, order)?.length !== MOMENTS.length)
        setPath(
            config,
            order,
            MOMENTS.map(one => one.id)
        );
    for (const key of LISTS) if (!Array.isArray(getPath(config, key))) setPath(config, key, []);
    const mode = modeOf(config);
    setPath(config, 'cinemaMode', mode === 'cinema');
    setPath(config, 'wallartMode.enabled', mode === 'wallart');
    return config;
}

/** What a screen with this profile shows: the look of all screens, and over it what the profile has */
function over(config, own) {
    const all = clone(config) || {};
    for (const key of KEYS) {
        const value = getPath(own, key);
        if (value !== undefined) setPath(all, key, clone(value));
    }
    return all;
}

const differing = (one, other) => KEYS.filter(key => !same(getPath(one, key), getPath(other, key)));
const changedKeys = () => (state.draft ? differing(state.base, state.draft) : []);

/** What one screen shows: the look of all screens, over it its profile, and over that its own */
function ofScreen(config, profiles, screen) {
    const own = clone(screen.settingsOverride) || {};
    // Somebody can have asked for a mode with this word alone
    if (MODES.some(([mode]) => mode === own.mode)) {
        setPath(own, 'cinemaMode', own.mode === 'cinema');
        setPath(own, 'wallartMode.enabled', own.mode === 'wallart');
    }
    const profile = profiles.find(one => one.id === screen.profileId);
    const all = over(over(config, profile?.settings || {}), own);
    // The texts and looks that were kept are there for every screen
    for (const key of LISTS) setPath(all, key, clone(getPath(config, key)));
    return all;
}

/** What the server has now, for every screen, for one profile or for one screen */
async function read(target) {
    const listOf = address =>
        get(address)
            .then(list => (Array.isArray(list) ? list : []))
            .catch(() => []);
    const [{ config, env }, profiles, screens] = await Promise.all([
        loadSettings(true),
        listOf('/api/profiles'),
        listOf('/api/devices'),
    ]);
    const profile = profiles.find(one => one.id === target);
    const screen = isOne(target) && screens.find(one => ONE + one.id === target);
    return {
        about: { config, env: env || {}, profiles, screens },
        target: profile || screen ? target : '',
        base: complete(
            screen
                ? ofScreen(config, profiles, screen)
                : profile
                  ? over(config, profile.settings || {})
                  : config
        ),
    };
}

async function load(target = state.target) {
    const next = await read(target);
    Object.assign(state, next.about, {
        target: next.target,
        base: next.base,
        draft: clone(next.base),
        history: [],
    });
}

const targetIn = ([what, id]) =>
    !id ? '' : what === 'profile' ? id : what === 'only' ? ONE + id : '';

export async function show(root, app, path) {
    if (!changedKeys().length) await load();
    // >>> Front Row: the online demo leaves this out, see scripts/build-demo.js
    setLiving(!!(await livingPosters(app)));
    // <<< Front Row
    // A profile or a screen can be opened from elsewhere: #look/profile/<id>, #look/only/<id>
    const asked = targetIn(path);
    if (asked) {
        if (asked !== state.target && (await mayLeave())) await load(asked);
        history.replaceState(null, '', '#look');
        path = [];
    }
    state.topic = path[0] || '';

    // Functions, because the question about what is not saved comes before all of this
    function theScreen() {
        return state.screens.find(one => ONE + one.id === state.target);
    }
    function isProfile() {
        return state.target && !isOne(state.target);
    }

    const v = key => {
        const known = FIELDS.find(one => one.field.key === key)?.field;
        const stored = getPath(state.draft, key);
        return known?.read ? known.read(stored, v) : stored;
    };

    /* ---- Head ---- */
    const status = h('span', { class: 'soft', role: 'status' });
    const undo = button('Undo', { icon: 'undo', onClick: () => back() });
    const save = button('Save', { go: true, onClick: () => store() });
    const target = button('', { onClick: () => chooseTarget(), 'aria-haspopup': 'menu' });
    const head = h(
        'header',
        { class: 'head' },
        h('div', { class: 'look-title' }, h('h1', {}, 'Look'), target),
        h('div', { class: 'actions' }, status, undo, save)
    );

    /* ---- Preview ---- */
    const frame = h('iframe', { title: 'Live preview', tabindex: '-1', scrolling: 'no' });
    const screen = h('div', { class: 'preview-screen' }, frame);
    const stage = h('div', { class: 'preview-stage' }, screen);
    const direction = seg(
        [
            ['landscape', 'Lying down'],
            ['portrait', 'Upright'],
        ],
        'landscape',
        next => {
            state.direction = next;
            place();
            send();
        },
        { 'aria-label': 'Try the preview' }
    );
    const caption = h('span', { class: 'soft small' });
    const films = h('div', { class: 'strip' });
    const strip = h(
        'div',
        { class: 'preview-films', hidden: true },
        h('span', {}, 'Try it with another poster'),
        films
    );
    const drawFilms = () => {
        strip.hidden = !state.films?.length || modeOf(state.draft) === 'wallart';
        if (films.children.length || !state.films) return;
        fill(
            films,
            state.films.map(film =>
                h(
                    'button',
                    {
                        type: 'button',
                        title: film.title,
                        'aria-label': film.title,
                        onClick: () => play('show', '', film),
                    },
                    poster(film, 160, { alt: '' })
                )
            )
        );
    };
    const preview = h(
        'section',
        { class: 'look-preview wall', 'aria-label': 'Live preview' },
        stage,
        strip,
        h(
            'div',
            { class: 'preview-tools' },
            h(
                'div',
                { class: 'group' },
                button('Another film', { icon: 'skip', onClick: () => play('next') }),
                button('Large', { icon: 'full', onClick: () => screen.requestFullscreen?.() })
            ),
            caption,
            direction
        )
    );
    // The preview is drawn the way people see the screen: upright after a quarter turn
    const quarter = () => v('displayRotation') % 180 !== 0;
    const portrait = () => {
        const mode = modeOf(state.draft);
        if (mode === 'cinema' || quarter()) return true;
        // These two follow the shape of the screen, so here both shapes can be tried
        if (state.direction) return state.direction === 'portrait';
        const { w, h: high } = theScreen()?.clientInfo?.screen || {};
        if (w > 0 && high > 0) return high > w;
        const key = mode === 'wallart' ? 'wallartMode.orientation' : 'screensaverMode.orientation';
        return String(getPath(state.draft, key)).includes('portrait');
    };
    const place = () => {
        const mode = modeOf(state.draft);
        const upright = portrait();
        const base = upright ? [1080, 1920] : [1920, 1080];
        const box = stage.getBoundingClientRect();
        if (!box.width) return;
        const scale = document.fullscreenElement
            ? Math.min(window.innerWidth / base[0], window.innerHeight / base[1])
            : Math.min((box.width - 14) / base[0], (box.height - 14) / base[1]);
        // Full screen the browser stretches the box itself, so the picture goes to the middle of it
        const middle = (room, size) =>
            document.fullscreenElement ? `${(room - size * scale) / 2}px` : '';
        frame.style.left = middle(window.innerWidth, base[0]);
        frame.style.top = middle(window.innerHeight, base[1]);
        screen.style.width = `${base[0] * scale}px`;
        screen.style.height = `${base[1] * scale}px`;
        frame.style.width = `${base[0]}px`;
        frame.style.height = `${base[1]}px`;
        const key = { cinema: 'cinema', wallart: 'wallartMode', screensaver: 'screensaverMode' }[
            mode
        ];
        const turned = String(v(`${key}.orientation`)).endsWith('-flipped');
        frame.style.transform = `scale(${scale})${turned ? ` translate(${base[0]}px, ${base[1]}px) rotate(180deg)` : ''}`;
        direction.hidden = mode === 'cinema' || quarter();
        direction.set(upright ? 'portrait' : 'landscape');
        caption.textContent = v('displayRotation')
            ? 'Shown as the screen hangs'
            : turned
              ? 'Shown turned around, as the screen hangs'
              : '';
    };
    const send = debounce(() => {
        if (!frame.isConnected) return; // Another page by now
        const mode = modeOf(state.draft);
        if (frame.dataset.mode !== mode) return openPreview();
        const payload = Object.fromEntries(DISPLAY.map(key => [key, state.draft[key]]));
        payload.previewOrientation = portrait() ? 'portrait' : 'landscape';
        if (mode === 'cinema') payload.cinemaOrientation = 'portrait';
        frame.contentWindow?.postMessage(
            { type: 'posterrama.preview.update', payload: clone(payload) },
            location.origin
        );
    }, 120);
    const openPreview = () => {
        const mode = modeOf(state.draft);
        frame.dataset.mode = mode;
        frame.src = `/${mode}?preview=1&cb=${Date.now()}`;
        place();
    };
    frame.addEventListener('load', () => {
        send();
        // The page inside starts listening a moment after it has loaded
        setTimeout(send, 900);
        setTimeout(send, 2500);
    });
    const play = (what, effect, film) => {
        if (effect)
            return frame.contentWindow?.postMessage(
                { type: 'CINEMA_PREVIEW_TRANSITION', transition: effect },
                location.origin
            );
        const player = frame.contentWindow?.__posterramaPlayback;
        if (player?.[what]) player[what](film);
        else warn('The preview is still starting');
    };

    /* ---- Settings ---- */
    const panel = h('section', { class: 'look-panel', 'aria-label': 'Settings' });
    const invalid = new Map();
    let drawn = null; // the fields on screen
    // What is wrong in a field that does not matter now is not in the way
    const wrong = () =>
        [...invalid.keys()]
            .map(key => FIELDS.find(one => one.field.key === key)?.field)
            .filter(field => field && (!field.when || field.when(v)));

    const change = (key, value, field) => {
        const before = clone(state.draft);
        if (field?.answers) for (const one in value) setPath(state.draft, one, value[one]);
        else setPath(state.draft, key, value);
        for (const to of field?.copies || [])
            setPath(state.draft, to, field.copyAs ? field.copyAs(value, to) : value);
        if (field?.clears && value) setPath(state.draft, field.clears, false);
        for (const [to, start] of Object.entries((value && field?.starts?.(v)) || {}))
            setPath(state.draft, to, start);
        if (same(before, state.draft)) return;
        const last = state.history.at(-1);
        // Dragging a slider or typing is one step
        if (last?.key === key && Date.now() - last.at < 1200) last.at = Date.now();
        else state.history.push({ key, at: Date.now(), draft: before });
        if (state.history.length > 100) state.history.shift();
        changed();
    };
    const changeAll = (set, exact) => {
        const before = clone(state.draft);
        for (const [key, value] of Object.entries(set)) {
            setPath(state.draft, key, clone(value));
            const field = !exact && FIELDS.find(one => one.field.key === key)?.field;
            if (!field) continue;
            for (const to of field.copies || [])
                setPath(state.draft, to, field.copyAs ? field.copyAs(value, to) : value);
        }
        // The same again is not a step
        if (!same(before, state.draft)) state.history.push({ key: null, at: 0, draft: before });
        changed();
        draw();
    };
    /** Another mode takes two settings, and is one step */
    const setMode = mode => {
        if (mode === modeOf(state.draft)) return false;
        state.history.push({ key: 'mode', at: 0, draft: clone(state.draft) });
        setPath(state.draft, 'cinemaMode', mode === 'cinema');
        setPath(state.draft, 'wallartMode.enabled', mode === 'wallart');
        return true;
    };
    const back = () => {
        // What was typed wrong was never a step
        if (!wrong().length) {
            const step = state.history.pop();
            if (!step) return;
            state.draft = step.draft;
        }
        invalid.clear();
        changed();
        draw();
        catchUp();
    };
    // Another mode is a big step: say what saving does, also when search opened that mode
    const going = () => {
        const mode = modeOf(state.draft);
        return mode === modeOf(state.base)
            ? ''
            : `. Saving turns on ${MODES.find(one => one[0] === mode)[1]}`;
    };
    const changed = () => {
        const keys = changedKeys();
        // Which mode it is takes two settings, but is one choice
        const count =
            keys.length -
            (keys.includes('cinemaMode') && keys.includes('wallartMode.enabled') ? 1 : 0);
        const [problem] = wrong();
        status.textContent = problem
            ? `“${problem.label}” is not right yet`
            : count
              ? `${plural(count, 'change')} not saved${going()}`
              : 'Everything is saved';
        undo.disabled = !state.history.length && !problem;
        save.disabled = !count && !problem;
        app.badge('look', count, `${plural(count, 'change')} not saved`);
        drawn?.refresh();
        place();
        send();
        drawFilms();
    };

    const ctx = {
        value: v,
        get: field => shownIn(field, v) ?? field.def,
        set: (field, value) => {
            if (field.atLeast && !value.length) {
                warn('At least one stays chosen');
                value = [field.atLeast];
                setTimeout(() => drawn?.refresh());
            }
            const before = getPath(state.draft, field.key);
            const kept = keptFor(field, value);
            change(field.key, field.answers ? kept : kept[field.key], field);
            // An effect that is chosen is shown at once
            if (field.key.endsWith('singleTransition')) play('', value);
            if (field.key.endsWith('enabledTransitions')) {
                const added = value.find(one => !before?.includes(one));
                if (added) play('', added);
            }
            if (field.needs || field.comesFrom) checkNeeds();
        },
        invalid: (field, message) => {
            if (message) invalid.set(field.key, message);
            else invalid.delete(field.key);
            changed();
        },
    };

    /* Kinds of settings that only exist here */
    const ownTexts = () =>
        getPath(state.draft, LISTS[0]).filter(
            text => typeof text === 'string' && !TEXTS.includes(text)
        );
    const textInput = (value, set, label) => {
        const input = h('input', {
            class: 'input',
            value: value ?? '',
            maxlength: 80,
            'aria-label': label,
            onInput: () => set(input.value),
        });
        const pick = button('Choose a text', {
            square: true,
            icon: 'down',
            onClick: () =>
                menu(pick, [
                    ...ownTexts().map(text => ({ label: text, run: () => apply(text) })),
                    ownTexts().length && 'line',
                    ...TEXTS.map(text => ({ label: text, run: () => apply(text) })),
                    ownTexts().length && 'line',
                    ownTexts().length && {
                        label: 'Clean up my own texts',
                        icon: 'trash',
                        run: cleanTexts,
                    },
                ]),
        });
        const apply = text => {
            input.value = text;
            set(text);
        };
        const node = h('div', { class: 'with-button' }, input, pick);
        node.set = next => {
            if (document.activeElement !== input) input.value = next ?? '';
        };
        return node;
    };
    const cleanTexts = () =>
        dialog({
            title: 'My own texts',
            body: () => {
                const list = h('div');
                const drawList = () =>
                    fill(
                        list,
                        ownTexts().map(text =>
                            h(
                                'div',
                                { class: 'row' },
                                h('div', { class: 'what' }, text),
                                button('Remove', {
                                    onClick: () => {
                                        const rest = getPath(state.draft, LISTS[0]).filter(
                                            one => one !== text
                                        );
                                        change(LISTS[0], rest);
                                        change(LISTS[1], rest);
                                        drawList();
                                    },
                                })
                            )
                        ),
                        !ownTexts().length &&
                            h('p', { class: 'soft' }, 'There are no own texts left.')
                    );
                drawList();
                return list;
            },
            foot: close => button('Done', { go: true, autofocus: true, onClick: () => close() }),
        });
    // Players and libraries come in one answer
    let playersAsked;
    let hasLibraries = false;
    const players = () => (playersAsked ||= askPlayers());
    const special = field => {
        if (field.type === 'text-choice')
            return {
                ...field,
                type: 'custom',
                draw: (value, set) => textInput(value, set, field.label),
            };
        if (field.type === 'moments')
            return {
                ...field,
                type: 'order',
                items: MOMENTS.map((one, i) => ({
                    ...one,
                    control: () => {
                        const input = textInput(
                            v(MOMENT_KEYS[i]),
                            text => change(MOMENT_KEYS[i], text.trim() ? text : null),
                            `Text when: ${one.label}`
                        );
                        input.firstChild.placeholder = 'Not used';
                        input.style.gridColumn = '1 / -1';
                        return input;
                    },
                })),
            };
        if (field.type === 'players')
            return {
                ...field,
                type: 'custom',
                draw: (value, set) =>
                    playerChips(value, set, { label: field.label, asked: players() }),
            };
        if (field.type === 'libraries')
            return {
                ...field,
                type: 'custom',
                // With one library there is nothing to choose
                when: value => field.when(value) && (hasLibraries || value(field.key)?.length > 0),
                draw: (value, set) => {
                    const box = h('div');
                    let shown = value;
                    let list;
                    box.set = next => {
                        shown = next;
                        list?.set(next);
                    };
                    players().then(({ libraries }) => {
                        hasLibraries = libraries.length > 1;
                        list = multi(
                            libraries.map(name => [name, name]),
                            shown,
                            set,
                            field
                        );
                        fill(box, list);
                        if (box.isConnected) drawn?.refresh();
                    });
                    return box;
                },
            };
        if (field.type === 'viewer')
            return {
                ...field,
                type: 'custom',
                draw: (value, set) => {
                    const box = h('div', {}, h('span', { class: 'soft' }, 'Loading'));
                    let shown = value;
                    let list;
                    box.set = next => {
                        shown = next;
                        list?.set(next);
                    };
                    get('/api/plex/users').then(
                        answer => {
                            const names = (answer?.users || [])
                                .map(one => one.username || one.title)
                                .filter(Boolean);
                            list = select(
                                [['', 'Choose a person'], ...names.map(name => [name, name])],
                                shown,
                                set,
                                {
                                    'aria-label': field.label,
                                }
                            );
                            fill(
                                box,
                                list,
                                !names.length &&
                                    h(
                                        'p',
                                        { class: 'soft small' },
                                        answer?.error || 'No users found'
                                    )
                            );
                        },
                        error => fill(box, h('p', { class: 'error small' }, error.message))
                    );
                    return box;
                },
            };
        return field;
    };

    /* What some settings need from the library */
    const has = {
        romm: () =>
            (state.config.mediaServers || []).some(
                one => one.type === 'romm' && one.enabled && one.url
            ),
        music: () =>
            (state.config.mediaServers || []).some(
                one => one.type === 'plex' && one.enabled && one.musicLibraryNames?.length
            ),
        // Plex has trailers too, but not at an address that a phone can open
        youtube: () =>
            !!state.config.comingSoon?.enabled ||
            (state.config.mediaServers || []).some(one => one.type === 'jellyfin' && one.enabled),
    };
    const NEEDS = {
        romm: ['Games come from RomM, which is not set up yet.', 'library/romm', 'Set up RomM'],
        music: [
            'Music comes from a music library in Plex, and none is chosen yet.',
            'library/plex',
            'Set up Plex',
        ],
        youtube: [
            'Only Jellyfin, Emby and Radarr tell where a trailer is on YouTube. For other titles there is no code: with Plex, let it open IMDb.',
        ],
    };
    const needs = h('div', { style: { display: 'grid', gap: '10px' } });
    const needOf = field => {
        if (field.comesFrom) return field.comesFrom[shownIn(field, v)];
        const isAsked = field.needs && (field.needsWhen ? field.needsWhen(v) : v(field.key));
        return isAsked ? field.needs : null;
    };
    const checkNeeds = () => {
        const topic = topics().find(one => one.id === state.topic);
        const missing = new Set(
            (topic?.fields || []).map(needOf).filter(need => need && !has[need]())
        );
        fill(
            needs,
            [...missing].map(id =>
                note(NEEDS[id][0], {
                    kind: 'warn',
                    action:
                        NEEDS[id][1] &&
                        button(NEEDS[id][2], {
                            small: true,
                            onClick: () => app.go(NEEDS[id][1]),
                        }),
                })
            )
        );
    };

    const topics = () => TOPICS[modeOf(state.draft)].filter(topic => !topic.when || topic.when(v));
    /** The groups that have something in this mode, each with its topics */
    const groups = () =>
        GROUPS.map(([id, title]) => ({
            // What is chosen here can be for more than one screen
            title: id === 'screen' && !theScreen() ? 'The screens' : title,
            topics: topics().filter(one => one.group === id),
        })).filter(group => group.topics.length);
    const summary = topic => {
        if (topic.summary) return topic.summary(v);
        const on = isOn(topic, v);
        if (on === false) return 'Off';
        const parts = [];
        for (const field of topic.fields) {
            if (parts.length === 3) break;
            if (field.key === topic.gate || (field.when && !field.when(v))) continue;
            const value = shownIn(field, v);
            // Some values say nothing without what they are about, and some not enough to name
            if (field.brief) parts.push(...[field.brief(value)].filter(Boolean));
            else if (field.type === 'switch') {
                if (value) parts.push(field.label);
            } else if (['select', 'choice', 'range'].includes(field.type)) {
                if (value !== field.def || parts.length < 2) parts.push(describe(field, value));
            } else if (field.type === 'text-choice' && value) parts.push(`“${value}”`);
        }
        return parts.filter(Boolean).join(', ') || (on ? 'On' : 'Nothing chosen');
    };
    const active = look =>
        Object.entries(look.set).every(([key, value]) => same(getPath(state.draft, key), value));

    /** One topic in the list */
    const line = topic => {
        const isChanged = ({ key }) => !same(getPath(state.base, key), getPath(state.draft, key));
        return h(
            'a',
            { href: `#look/${topic.id}` },
            h(
                'span',
                {},
                h('b', {}, topic.title),
                h('span', { class: 'soft small' }, summary(topic))
            ),
            topic.fields.some(isChanged) &&
                h('span', { class: 'dot', title: 'Changed, not saved' }),
            icon('next')
        );
    };

    let drawnTopic = null;
    let listAt = 0; // How far the list was scrolled when a topic was opened
    /** A topic begins at its top, and on the way back the list is where it was */
    function keepPlace(before) {
        const now = state.topic || null;
        if (now === drawnTopic) return;
        if (drawnTopic === null) listAt = before;
        drawnTopic = now;
        if (!now) return window.scrollTo(0, listAt);
        // On a phone the example stays above it
        const preview = panel.parentElement?.querySelector('.look-preview');
        const { top } = panel.getBoundingClientRect();
        const isBelow =
            preview && preview.getBoundingClientRect().left === panel.getBoundingClientRect().left;
        const most = isBelow ? top + window.scrollY - preview.offsetHeight : 0;
        if (before > most) window.scrollTo(0, Math.max(0, most));
    }

    function draw(focus) {
        const before = window.scrollY;
        const mode = modeOf(state.draft);
        const topic = topics().find(one => one.id === state.topic);
        app.title('look', topic?.title);
        drawn = null;
        // Everything is drawn from the settings, so nothing that was typed wrong is left
        if (invalid.size) {
            invalid.clear();
            changed();
        }
        if (topic) {
            playersAsked = undefined; // One that was turned on just now is there too
            drawn = fields(topic.fields.map(special), ctx);
            const lead = h(
                'div',
                { class: 'topic-head' },
                button('All settings', {
                    square: true,
                    plain: true,
                    icon: 'back',
                    onClick: () => app.go('look'),
                }),
                h('h2', { tabindex: '-1' }, topic.title)
            );
            fill(
                panel,
                lead,
                topic.help && h('p', { class: 'soft' }, topic.help),
                topic.presets &&
                    h(
                        'div',
                        { class: 'chips' },
                        topic.presets.map(one =>
                            h(
                                'button',
                                {
                                    type: 'button',
                                    class: 'chip',
                                    onClick: () => changeAll(one.set),
                                },
                                one.label
                            )
                        )
                    ),
                needs,
                drawn
            );
            checkNeeds();
            if (focus) lead.querySelector('h2').focus({ preventScroll: true });
        } else {
            const looks =
                LOOKS[mode === 'wallart' && v('wallartMode.musicMode.enabled') ? 'music' : mode];
            const mine = getPath(state.draft, LISTS[2]);
            fill(
                panel,
                seg(
                    MODES.map(([id, label]) => [id, label]),
                    mode,
                    next => {
                        if (!setMode(next)) return;
                        changed();
                        draw();
                        panel.querySelector('.seg [aria-pressed=true]').focus();
                    },
                    { 'aria-label': 'What the screens show' }
                ),
                h('p', { class: 'soft' }, MODES.find(one => one[0] === mode)[2]),
                h(
                    'section',
                    { class: 'block' },
                    h('h3', { style: { 'margin-bottom': '10px' } }, 'Ready-made looks'),
                    h(
                        'div',
                        { class: 'chips' },
                        looks.map(look =>
                            h(
                                'button',
                                {
                                    type: 'button',
                                    class: 'chip',
                                    'aria-pressed': String(active(look)),
                                    onClick: () => changeAll(look.set),
                                },
                                look.label
                            )
                        )
                    )
                ),
                mode === 'cinema' &&
                    h(
                        'section',
                        { class: 'block' },
                        h('h3', { style: { 'margin-bottom': '10px' } }, 'My own looks'),
                        h(
                            'div',
                            { class: 'chips' },
                            mine.map(look => {
                                const chip = h(
                                    'button',
                                    {
                                        type: 'button',
                                        class: 'chip',
                                        onClick: () => menu(chip, lookMenu(look)),
                                    },
                                    look.name
                                );
                                return chip;
                            }),
                            h(
                                'button',
                                { type: 'button', class: 'chip', onClick: keepLook },
                                icon('plus'),
                                'Keep this look'
                            )
                        )
                    ),
                h(
                    'nav',
                    { class: 'topics', 'aria-label': 'Settings for this look' },
                    groups().map(group =>
                        h(
                            'section',
                            {},
                            // One that is alone there says it already
                            (group.topics.length > 1 || group.topics[0].title !== group.title) &&
                                h('h3', {}, group.title),
                            group.topics.map(line)
                        )
                    )
                )
            );
        }
        keepPlace(before);
    }

    const LETTERS = [
        'fontFamily',
        'textColorMode',
        'textColor',
        'tonSurTonIntensity',
        'textEffect',
    ];
    async function keepLook() {
        const name = await askText({
            title: 'Keep this look',
            label: 'Name',
            yes: 'Keep',
            maxlength: 40,
            help: 'Saved together with the rest when you press Save.',
        });
        if (!name) return;
        const now = clone(state.draft.cinema);
        const look = { id: `custom_${Date.now()}`, name };
        for (const part of LOOK_PARTS) look[part] = now[part];
        look.typography = Object.fromEntries(LETTERS.map(key => [key, now.globalEffects[key]]));
        change(LISTS[2], [...getPath(state.draft, LISTS[2]), look]);
        draw();
    }
    const lookMenu = look => [
        {
            label: 'Use this look',
            icon: 'check',
            run: () => changeAll(settingsOf(look), true),
        },
        {
            label: 'Remove',
            icon: 'trash',
            danger: true,
            run: () => {
                change(
                    LISTS[2],
                    getPath(state.draft, LISTS[2]).filter(one => one.id !== look.id)
                );
                draw();
            },
        },
    ];

    /* ---- Save ---- */
    async function saveForAll(keys, sent) {
        // On top of what the server has now, so a change made elsewhere is not undone
        const { config } = await loadSettings(true);
        const send = {};
        for (const top of new Set(keys.map(key => key.split('.')[0])))
            send[top] = clone(config[top]);
        for (const key of keys) setPath(send, key, clone(getPath(sent, key)));
        // A setting that was never stored gets its usual value along with its neighbours. Not from
        // one screen: that would give its own look to all of them.
        for (const key of KEYS) {
            const top = key.split('.')[0];
            if (!theScreen() && top in send && getPath(send, key) === undefined)
                setPath(send, key, clone(getPath(sent, key)));
        }
        await saveSettings(send);
    }
    async function store() {
        if (wrong().length) return void drawn?.wrong();
        const keys = changedKeys();
        if (!keys.length) return;
        // A text that was typed can be chosen again later
        const texts = getPath(state.draft, LISTS[0]).filter(Boolean);
        for (const key of ['cinema.header.text', 'cinema.footer.marqueeText', ...MOMENT_KEYS]) {
            const text = getPath(state.draft, key);
            if (keys.includes(key) && text && !TEXTS.includes(text) && !texts.includes(text))
                texts.push(text);
        }
        if (!same(texts, getPath(state.draft, LISTS[0]))) {
            setPath(state.draft, LISTS[0], texts);
            setPath(state.draft, LISTS[1], texts);
            keys.push(LISTS[0], LISTS[1]);
        }
        // What is changed while this is on its way is not in it, and stays a change
        const sent = clone(state.draft);
        const was = state.base;
        const where = state.target && name();
        const only = theScreen();
        const done = new Set(state.history);
        if (state.history.length) state.history.at(-1).at = 0;
        if (only) {
            const kept = keys.filter(key => LISTS.includes(key));
            if (kept.length) await saveForAll(kept, sent);
            // On top of what it has now: it can have been changed on the screen itself meanwhile
            const settingsOverride = await overrideOf(only);
            for (const key of keys)
                if (!kept.includes(key)) setPath(settingsOverride, key, clone(getPath(sent, key)));
            if (keys.some(key => MODE_KEYS.includes(key))) {
                settingsOverride.mode = modeOf(sent);
                for (const key of MODE_KEYS) setPath(settingsOverride, key, getPath(sent, key));
            }
            await patch(`/api/devices/${encodeURIComponent(only.id)}`, { settingsOverride });
            only.settingsOverride = settingsOverride;
        } else if (state.target) {
            const profile = state.profiles.find(one => one.id === state.target);
            profile.settings = await changeProfile(profile.id, settings => {
                // Only what was changed here: the rest goes along with the look of all screens
                for (const key of keys) setPath(settings, key, clone(getPath(sent, key)));
            });
            // Somebody changed something else in it meanwhile: show that too
            missed ||= !!differing(complete(over(state.config, profile.settings)), sent).length;
        } else {
            await saveForAll(keys, sent);
        }
        // Unless other settings were opened in the meantime
        if (state.base === was) {
            state.base = sent;
            state.history = state.history.filter(step => !done.has(step));
            changed();
            // Drawing again would take away what somebody is typing
            if (!wrong().length && !(drawn && changedKeys().length)) draw();
        }
        await catchUp();
        // A screen with a mode of its own does not go along with this one
        const own =
            !where && keys.some(key => MODE_KEYS.includes(key))
                ? (await get('/api/devices').catch(() => [])).filter(
                      one => one.settingsOverride?.mode
                  ).length
                : 0;
        toast(
            only
                ? `Saved, only for “${where}”`
                : where
                  ? `Saved in “${where}”`
                  : own
                    ? `Saved. Your screens follow within a few seconds, but ${plural(own, 'screen')} ${own > 1 ? 'keep the mode that they have themselves' : 'keeps the mode that it has itself'}.`
                    : 'Saved. Your screens follow within a few seconds.'
        );
    }

    /* ---- For which screens ---- */
    function name() {
        return theScreen()
            ? nameOf(theScreen())
            : state.profiles.find(one => one.id === state.target)?.name || 'All screens';
    }
    async function chooseTarget() {
        const profiles = state.profiles.map(one => ({
            label: one.name || 'Without a name',
            icon: one.id === state.target ? 'check' : 'screens',
            run: () => open(one.id),
        }));
        menu(target, [
            { label: 'All screens', icon: state.target ? 'screens' : 'check', run: () => open('') },
            state.screens.length && { title: 'Only one screen' },
            ...state.screens.map(one => ({
                label: nameOf(one),
                icon: ONE + one.id === state.target ? 'check' : 'screens',
                run: () => open(ONE + one.id),
            })),
            profiles.length && { title: 'Profiles, for some of your screens' },
            ...profiles,
            'line',
            {
                label: 'New profile',
                icon: 'plus',
                run: () => newProfile().then(id => id && open(id)),
            },
            theScreen() &&
                Object.keys(theScreen().settingsOverride || {}).length && {
                    label: 'Same as the other screens',
                    icon: 'undo',
                    run: async () =>
                        (await mayLeave()) &&
                        (await clearOwn([theScreen()])) &&
                        open(state.target, true),
                },
            isProfile() && { label: `Rename “${name()}”`, icon: 'edit', run: rename },
            isProfile() && {
                label: `Remove “${name()}”`,
                icon: 'trash',
                danger: true,
                run: remove,
            },
            changedKeys().length && 'line',
            changedKeys().length && {
                label: 'Undo all changes',
                icon: 'undo',
                run: () => open(state.target, true),
            },
        ]);
    }
    async function mayLeave() {
        if (!changedKeys().length) return true;
        return confirm({
            title: 'Leave these changes?',
            text: `${plural(changedKeys().length, 'change')} in “${name()}” will be lost.`,
            yes: 'Leave them',
            no: 'Go back',
            danger: true,
        });
    }
    async function open(id, sure) {
        if (!sure && !(await mayLeave())) return;
        await load(id);
        invalid.clear();
        titles();
        openPreview();
        changed();
        draw();
    }
    async function rename() {
        const next = await askText({
            title: 'Rename profile',
            label: 'Name',
            value: name(),
            yes: 'Rename',
            check: isFree(state.target),
        });
        if (!next) return;
        await patch(`/api/profiles/${encodeURIComponent(state.target)}`, { name: next });
        state.profiles.find(one => one.id === state.target).name = next;
        titles();
    }
    async function remove() {
        if (await removeProfile(state.profiles.find(one => one.id === state.target)))
            await open('', true);
    }
    const titles = () => {
        target.setLabel(`For: ${state.target ? name() : 'all screens'}`);
        if (!target.querySelector('.icon')) target.append(icon('down'));
    };

    fill(root, head, h('div', { class: 'look' }, preview, panel));
    titles();
    draw();

    if (!state.films)
        get('/get-media').then(
            list => {
                // Spread over the whole library
                const titles = new Map();
                for (const film of Array.isArray(list) ? list : [])
                    if (film.posterUrl) titles.set(film.title, film);
                const all = [...titles.values()];
                const step = Math.max(1, Math.floor(all.length / 14));
                state.films = all.filter((_, i) => i % step === 0).slice(0, 14);
                drawFilms();
                place();
            },
            () => {}
        );
    const resize = new ResizeObserver(place);
    resize.observe(stage);
    document.addEventListener('fullscreenchange', place);
    // Saved elsewhere: show it, unless there is work here that is not saved
    const busyHere = () => changedKeys().length || wrong().length;
    let missed = false; // something was saved while there was
    const follow = async () => {
        missed = busyHere();
        if (missed) return;
        const { base, target: whose } = state;
        const next = await read(whose);
        missed = busyHere();
        if (missed || state.base !== base || state.target !== whose) return;
        Object.assign(state, next.about);
        if (!differing(next.base, base).length) return;
        Object.assign(state, {
            target: next.target,
            base: next.base,
            draft: clone(next.base),
            history: [],
        });
        titles();
        changed();
        draw();
    };
    // Something else was chosen on the screen itself, with its remote control
    const stopScreen = on(
        'device-updated',
        debounce(async () => {
            const known = theScreen();
            const now =
                known &&
                (await get(`/api/devices/${encodeURIComponent(known.id)}`).catch(() => null));
            if (!now || known !== theScreen()) return;
            if (same(now.settingsOverride || {}, known.settingsOverride || {})) return;
            if (busyHere()) missed = true;
            else await busy(save, follow);
        }, 500)
    );
    const catchUp = async () => missed && follow().catch(() => {});
    const stop = on('config-updated', () => {
        if (busyHere()) missed = true;
        else busy(save, follow);
    });
    /** A search result can be in another mode: #look/<topic>/<mode> */
    const toMode = mode => {
        if (MODES.some(one => one[0] === mode) && setMode(mode)) changed();
    };
    return {
        shown() {
            toMode(path[1]);
            if (path[1]) draw();
            openPreview();
            changed();
        },
        async open(next) {
            const wanted = targetIn(next);
            if (wanted) {
                if (wanted !== state.target) await open(wanted);
                return history.replaceState(null, '', '#look');
            }
            state.topic = next[0] || '';
            toMode(next[1]);
            draw(true);
            changed();
        },
        leave() {
            resize.disconnect();
            document.removeEventListener('fullscreenchange', place);
            send.cancel();
            stop();
            stopScreen();
        },
    };
}

/** Make a profile that starts as the look of all screens. Resolves with its id. */
/** Two profiles with the same name cannot be told apart when a screen gets one */
const isFree = own => async name => {
    const list = await get('/api/profiles').catch(() => []);
    const plain = text =>
        String(text || '')
            .trim()
            .toLowerCase();
    if (list.some(one => one.id !== own && plain(one.name) === plain(name)))
        throw new Error(`There is a profile “${name}” already. Choose another name.`);
};

export async function newProfile() {
    const name = await askText({
        title: 'New profile',
        label: 'Name',
        yes: 'Create',
        help: 'A look for some of your screens, for example “Kids room”. It starts as the look of all screens.',
        check: isFree(),
    });
    if (!name) return;
    const { config } = await loadSettings(true);
    const settings = {};
    for (const key of KEYS) {
        const value = getPath(config, key);
        if (value !== undefined) setPath(settings, key, clone(value));
    }
    const made = await post('/api/profiles', { name, description: '', settings });
    toast(`“${name}” is made. Give it to a screen under Screens.`);
    return made?.id || made?.profile?.id;
}

export async function removeProfile(profile) {
    const screens = await get('/api/devices').catch(() => []);
    const used = screens.filter(one => one.profileId === profile.id).length;
    const sure = await confirm({
        title: `Remove “${profile.name}”?`,
        text: used
            ? `${plural(used, 'screen')} will go back to the look of all screens.`
            : 'No screen uses this profile.',
        yes: 'Remove',
        danger: true,
    });
    if (!sure) return false;
    await del(`/api/profiles/${encodeURIComponent(profile.id)}`);
    toast('Profile removed');
    return true;
}
