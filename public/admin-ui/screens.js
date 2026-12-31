// Screens: every screen as it hangs on the wall, with what it shows now.
import {
    h,
    fill,
    icon,
    button,
    seg,
    menu,
    plural,
    small,
    image,
    poster as posterOf,
    ago,
    note,
    toast,
    warn,
    dialog,
    formDialog,
} from './ui.js';
import { get, on } from './api.js';
import { dismiss, watchNotices } from './notices.js';
import { newProfile, removeProfile } from './look.js';
import * as tools from './screen-tools.js';
import { filmNight, inWords } from './film-night.js';
import { offInWords } from './times.js';
import { createMirror, watchScreens } from './mirror.js';
import { MODE_NAMES, stateOf, isOn, isDark, modeOf, nameOf } from './screen-tools.js';

/* Kept while you visit another page */
const keep = {
    screens: null,
    chosen: [],
    several: false,
    query: '',
    library: null,
    reading: false,
    sizes: new Map(), // Of the pictures that screens sent
};

const sizeOf = screen => {
    const seen = keep.sizes.get(screen.id);
    if (seen && isOn(screen)) return seen;
    const { w, h: high } = screen.clientInfo?.screen || {};
    return w > 0 && high > 0
        ? [w, high]
        : modeOf(screen) === 'cinema'
          ? [1080, 1920]
          : [1920, 1080];
};

/* Whether the screens hang together by place. Without a choice: only when there are many. */
const BY_PLACE = 'posterrama-screens-by-place';
const MANY = 9;
const placeOf = screen => String(screen.location || '').trim();
/** Places that differ only in capitals are the same place */
const keyOf = screen => placeOf(screen).toLowerCase();
const placesOf = screens => new Set(screens.map(keyOf).filter(Boolean));

function isByPlace(screens) {
    if (placesOf(screens).size < 2) return false;
    let chosen = null;
    try {
        chosen = localStorage.getItem(BY_PLACE);
    } catch (_) {
        /* no storage: as without a choice */
    }
    return chosen ? chosen === 'yes' : screens.length >= MANY;
}

/** In the place of a picture: a dark screen that says why there is none */
const empty = (sign, text) =>
    h('div', { class: 'pic off' }, icon(sign), text && h('span', {}, text));

/** What a screen shows, drawn small: its real poster, in the way of its mode */
function picture(screen, library, defaults) {
    const now = screen.currentState || {};
    const state = stateOf(screen);
    if (state === 'new') return empty('link', 'Not connected yet');
    if (isDark(screen)) return empty('power');
    if (now.inFront && isOn(screen)) return empty('film', now.inFront);
    const mode = modeOf(screen);
    const poster = now.posterUrl || now.thumbnailUrl;
    const [w, high] = sizeOf(screen);
    if (mode === 'wallart') {
        const density = screen.settingsOverride?.wallartMode?.density || defaults?.density;
        const across = Math.round(
            ({ low: 4, medium: 6, high: 7, ludicrous: 9 }[density] || 6) *
                Math.max(0.5, Math.min(1, w / high))
        );
        const down = Math.max(2, Math.ceil(((high / w) * across) / 1.5));
        const seed = [...String(screen.id)].reduce(
            (sum, char) => (sum * 31 + char.charCodeAt(0)) % 9973,
            7
        );
        // Steps of 7 come by every title, unless their number can be divided by 7
        const step = library?.length % 7 ? 7 : 1;
        const films = library?.length
            ? Array.from(
                  { length: across * down },
                  (_, i) => library[(seed + i * step) % library.length]
              )
            : [];
        if (films.length)
            return h(
                'div',
                { class: 'pic grid', style: { '--across': across, '--down': down } },
                films.map(film => posterOf(film, 160, { alt: '' }))
            );
    }
    if (!poster && !now.backgroundUrl) return empty('film', 'Nothing to show yet');

    // The last poster of a screen that is away can be gone by now
    const frame = h('div', { class: `pic ${mode === 'cinema' ? 'cinema' : 'saver'}` });
    const gone = () => {
        frame.replaceWith(state === 'offline' ? empty('screens', 'Offline') : empty('film'));
    };
    if (mode === 'cinema') {
        frame.append(image({ src: small(poster || now.backgroundUrl, 400) }, gone));
        return frame;
    }
    const back = (src, otherwise) => image({ class: 'back', src: small(src, 640) }, otherwise);
    const ofPoster = poster && now.backgroundUrl ? () => back(poster, gone) : gone;
    frame.append(back(now.backgroundUrl || poster, ofPoster));
    if (poster) frame.append(image({ class: 'front', src: small(poster, 200) }));
    return frame;
}

/** One screen that tells something strange does not take the others with it */
function pictureOf(screen, library, defaults) {
    try {
        return picture(screen, library, defaults);
    } catch (_) {
        return empty('film');
    }
}

/** Another picture in a frame: the one before stays until the new one can be seen, not a black hole */
function swap(frame, next) {
    const mine = (frame.turn = {});
    const isWaiting = () => !!next.querySelector('.wait');
    // Not the last: that one can be waiting itself
    const before = frame.firstElementChild;
    if (!before || before.matches('.off') || !isWaiting()) return fill(frame, next);
    fill(frame, before, next);
    next.classList.add('next');
    const done = () => {
        if (frame.turn !== mine) return;
        clearTimeout(late);
        before.remove();
        next.classList.remove('next');
    };
    // One that never comes does not keep the old one there
    const late = setTimeout(done, 3000);
    // With the time it takes to come up
    const check = () => setTimeout(() => !isWaiting() && done(), 350);
    for (const kind of ['load', 'error']) next.addEventListener(kind, check, true);
}

const words = screen => {
    const state = stateOf(screen);
    if (state === 'new') return ['Not connected yet', 'warn'];
    if (state === 'offline')
        return [`Offline, last seen ${ago(screen.lastSeenAt).toLowerCase()}`, 'bad'];
    if (isDark(screen)) return [offInWords(screen), ''];
    if (screen.currentState?.paused) return ['Paused', 'warn'];
    return ['On', 'on'];
};

/**
 * What was just asked of a screen. It takes a screen a few seconds to do that and to report it, and
 * until then the server still tells the old thing: buttons would jump back.
 */
const asked = new Map();
/** The last mode that was chosen for a screen, as long as that is not sent yet */
const picked = new Map();
const AT_LEAST = 4000;
const AT_MOST = 15000;
const ask = (screen, change) => {
    const before = asked.get(screen.id);
    asked.set(screen.id, {
        change: { ...before?.change, ...change },
        since: Date.now(),
        was: before?.was || screen.currentState,
    });
    screen.currentState = { ...screen.currentState, ...change };
};
const withAsked = screen => {
    const one = asked.get(screen.id);
    if (!one) return screen;
    const now = screen.currentState || {};
    const took = Date.now() - one.since;
    const isDone = Object.entries(one.change).every(([key, value]) => now[key] === value);
    if (!picked.has(screen.id) && (took > AT_MOST || (isDone && took > AT_LEAST)))
        asked.delete(screen.id);
    else screen.currentState = { ...now, ...one.change };
    return screen;
};

export async function show(root, app, path) {
    const profiles = { list: [] };
    let defaults = {};
    const load = async () => {
        // Without an answer it would wait for minutes
        const list = await get('/api/devices', { signal: AbortSignal.timeout?.(15000) });
        keep.screens = Array.isArray(list) ? list.map(withAsked) : [];
        const ids = new Set(keep.screens.map(one => one.id));
        keep.chosen = keep.chosen.filter(id => ids.has(id));
    };
    const loadProfiles = async () => {
        const list = await get('/api/profiles').catch(() => []);
        profiles.list = Array.isArray(list) ? list : [];
    };
    const evening = h('div', { class: 'evening-now', hidden: true });
    let eveningText = '';
    const loadEvening = async () => {
        const text = inWords(await get('/api/film-night').catch(() => ({})));
        if (text === eveningText) return;
        eveningText = text;
        evening.hidden = !text;
        fill(
            evening,
            text &&
                note(`${text}.`, {
                    action: button('Show', { onClick: () => app.go('screens/film-night') }),
                })
        );
    };
    await Promise.all([
        load(),
        loadProfiles(),
        // With the screens, so that nothing moves down under the mouse a moment later
        loadEvening(),
        get('/get-config').then(
            config => (defaults = config?.wallartMode || {}),
            () => {}
        ),
    ]);

    const chosen = () => keep.screens.filter(one => keep.chosen.includes(one.id));
    const gone = h('div', { class: 'no-answer', role: 'status', hidden: true });
    let missed = 0;
    /** Once without an answer can be a restart */
    const count = next => {
        missed = next;
        if (gone.hidden === missed < 2) return;
        gone.hidden = missed < 2;
        fill(
            gone,
            !gone.hidden && note('Posterrama does not answer. Trying again.', { kind: 'warn' })
        );
    };
    const refresh = async () => {
        try {
            await Promise.all([load(), loadEvening()]);
        } catch (error) {
            count(missed + 1);
            throw error;
        }
        // Pictures that could not be read while it was away
        if (missed) for (const node of tiles.values()) node.mark = null;
        count(0);
        draw();
    };
    /**
     * Do something with the chosen screens and show the result soon after. They stay the same ones
     * when somebody chooses another screen in the meantime.
     */
    const run = (what, then) => async () => {
        const list = chosen();
        await what(list);
        then?.(list);
        draw();
        setTimeout(() => refresh().catch(() => {}), 700);
    };
    const expect = change => list => {
        const ids = list.map(one => one.id);
        // The list can have been read again since
        for (const one of keep.screens) if (ids.includes(one.id)) ask(one, change);
    };

    // One after the other, or with a slow server the first choice could be stored last
    let picking = Promise.resolve();
    const pickMode = (list, mode) => {
        // A double click does not load the page of the screen twice
        if (list.every(one => asked.get(one.id)?.change.mode === mode)) return;
        for (const one of list) picked.set(one.id, mode);
        expect({ mode })(list);
        draw();
        picking = picking.then(async () => {
            // Those for which something else was chosen in the meantime do not need this one
            const isLast = one => picked.get(one.id) === mode;
            const some = list.filter(isLast);
            if (!some.length) return;
            try {
                await tools.setMode(some, mode);
                // It counts from now, as the answer can have taken long
                const done = some.filter(isLast);
                for (const one of done) picked.delete(one.id);
                expect({ mode })(done);
                draw();
                setTimeout(() => refresh().catch(() => {}), 700);
            } catch (error) {
                for (const one of some.filter(isLast)) {
                    const now = keep.screens.find(screen => screen.id === one.id);
                    // Nothing came of it, and a server that is away cannot tell what it shows
                    if (now) now.currentState = asked.get(one.id)?.was || now.currentState;
                    picked.delete(one.id);
                    asked.delete(one.id);
                }
                draw();
                warn(error.message);
                await refresh().catch(() => {});
            }
        });
        return picking;
    };

    /* ---- Head ---- */
    const title = h('h1');
    const search = h('input', {
        class: 'input find',
        type: 'search',
        placeholder: 'Search a screen',
        'aria-label': 'Search a screen',
        value: keep.query,
        onInput: () => {
            keep.query = search.value;
            draw();
        },
    });
    const several = button('Choose several', {
        class: 'not-phone',
        onClick: () => {
            keep.several = !keep.several;
            if (!keep.several) keep.chosen = keep.chosen.slice(0, 1);
            draw();
        },
    });
    const more = button('More', {
        square: true,
        icon: 'more',
        onClick: () => menu(more, headMenu()),
    });
    const addOne = async () => {
        const id = await tools.add();
        if (!id) return;
        keep.chosen = [id];
        keep.several = false;
        await refresh();
    };
    const head = h(
        'header',
        { class: 'head' },
        title,
        h(
            'div',
            { class: 'actions' },
            search,
            several,
            more,
            button('Add a screen', { go: true, icon: 'plus', onClick: addOne })
        )
    );
    const pick = (test, none) => {
        const found = keep.screens.filter(test).map(one => one.id);
        // Nothing to choose: say so, and leave what is chosen
        if (!found.length) return void toast(none);
        keep.several = true;
        keep.chosen = found;
        draw();
    };
    const headMenu = () => [
        { title: 'Choose' },
        {
            label: keep.several ? 'One screen' : 'Several screens',
            icon: 'copy',
            run: () => several.click(),
        },
        {
            label: 'All screens',
            icon: 'check',
            run: () => pick(() => true, 'There are no screens yet'),
        },
        {
            label: 'All that are on',
            icon: 'play',
            run: () => pick(one => isOn(one) && !isDark(one), 'No screen is on'),
        },
        {
            label: 'All that are offline',
            icon: 'power',
            run: () => pick(one => stateOf(one) === 'offline', 'No screen is offline'),
        },
        ...Object.entries(MODE_NAMES).map(([mode, label]) => ({
            label: `All with ${label.toLowerCase()}`,
            icon: 'film',
            run: () =>
                pick(
                    one => isOn(one) && modeOf(one) === mode,
                    `No screen shows ${label.toLowerCase()} now`
                ),
        })),
        'line',
        placesOf(keep.screens).size > 1 && {
            label: isByPlace(keep.screens) ? 'Not by place' : 'Group by place',
            icon: 'screens',
            run: () => {
                const next = isByPlace(keep.screens) ? 'no' : 'yes';
                try {
                    localStorage.setItem(BY_PLACE, next);
                } catch (cause) {
                    throw new Error('This browser does not remember choices', { cause });
                }
                draw();
            },
        },
        { label: 'Film night', icon: 'film', run: () => app.go('screens/film-night') },
        { label: 'Profiles', icon: 'look', run: () => app.go('screens/profiles') },
        {
            label: 'Load all screens again',
            icon: 'reload',
            run: () =>
                tools.command(keep.screens.filter(isOn), 'core.mgmt.reload', {
                    done: 'Loaded again',
                }),
        },
    ];

    /* ---- The wall ---- */
    const wall = h('section', { class: 'wall screens', 'aria-label': 'Your screens' });
    const tiles = new Map();
    const choose = (id, event) => {
        if (keep.several || event?.metaKey || event?.ctrlKey || event?.shiftKey) {
            keep.several = true;
            keep.chosen = keep.chosen.includes(id)
                ? keep.chosen.filter(one => one !== id)
                : [...keep.chosen, id];
        } else keep.chosen = [id];
        draw();
        // With many screens the buttons are out of sight. Not while choosing several, or the screens
        // would move away.
        if (!keep.several) {
            const isCalm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            panel.scrollIntoView({ block: 'nearest', behavior: isCalm ? 'auto' : 'smooth' });
        }
    };
    const tile = screen => {
        let node = tiles.get(screen.id);
        if (!node) {
            const frame = h('div', { class: 'frame' });
            const name = h('b');
            const status = h('span', { class: 'state' });
            node = h(
                'button',
                {
                    type: 'button',
                    class: 'screen',
                    onClick: event => choose(screen.id, event),
                    onDblclick: () => !keep.several && app.go(`look/screen/${screen.id}`),
                },
                frame,
                h('span', { class: 'tag' }, name, status)
            );
            node.parts = { frame, name, status };
            tiles.set(screen.id, node);
        }
        const [w, high] = sizeOf(screen);
        node.style.setProperty('--ratio', String(w / high));
        node.classList.toggle('tall', high > w);
        node.classList.toggle('away', stateOf(screen) === 'offline');
        node.setAttribute('aria-pressed', String(keep.chosen.includes(screen.id)));
        node.parts.name.textContent = nameOf(screen);
        const [text, kind] = words(screen);
        node.setAttribute('aria-label', `${nameOf(screen)}, ${text}`);
        node.parts.status.textContent = text;
        node.parts.status.className = `state ${kind}`;
        // Only drawn again when something else is on it, or it would blink
        const now = screen.currentState || {};
        const mark = JSON.stringify([
            stateOf(screen) === 'new',
            stateOf(screen) === 'offline',
            isDark(screen),
            now.inFront,
            modeOf(screen),
            now.posterUrl,
            modeOf(screen) === 'screensaver' && now.backgroundUrl,
            w / high,
            !!keep.library,
            screen.settingsOverride?.wallartMode?.density,
        ]);
        // Drawn after what it tells, until the screen has sent how it really looks
        const { mirror } = node;
        if (mirror && isOn(screen) && !isDark(screen)) {
            node.mark = '';
            for (const old of [...node.parts.frame.children]) if (old !== mirror.node) old.remove();
        } else if (node.mark !== mark) {
            mirror?.stop();
            node.mirror = null;
            node.mark = mark;
            swap(node.parts.frame, pictureOf(screen, keep.library, defaults));
        }
        return node;
    };
    /** Only what is in view: a house can have many screens */
    const isSeen = ({ id }) => {
        const { top, bottom, width } = tiles.get(id)?.getBoundingClientRect() || {};
        return width > 0 && bottom > 0 && top < window.innerHeight;
    };
    const showReal = async (screen, picture) => {
        const node = tiles.get(screen.id);
        if (!node) return;
        const mirror = node.mirror || createMirror();
        // It has to be on the page to load
        if (!node.mirror) {
            mirror.node.classList.add('next');
            node.parts.frame.append(mirror.node);
        }
        await mirror.show(picture);
        mirror.node.classList.remove('next');
        node.mirror = mirror;
        keep.sizes.set(screen.id, [picture.w, picture.h]);
        const now = keep.screens?.find(one => one.id === screen.id);
        if (now) tile(now);
    };

    /** Put these in it, and leave everything alone when they are there already */
    const hang = (parent, nodes) => {
        if (
            nodes.length !== parent.children.length ||
            nodes.some((node, i) => node !== parent.children[i])
        )
            fill(parent, nodes);
    };

    /* ---- Places: a heading, and the screens that hang there ---- */
    const places = new Map();
    const place = (key, screens) => {
        let node = places.get(key);
        if (!node) {
            const name = h('h2');
            const state = h('span', { class: 'soft' });
            const all = button('Choose all', { plain: true, onClick: () => node.choose() });
            const row = h('div', { class: 'row' });
            node = h('section', { class: 'place' }, h('header', {}, name, state, all), row);
            node.parts = { name, state, all, row };
            places.set(key, node);
        }
        const { name, state, all, row } = node.parts;
        const text = placeOf(screens[0]) || 'Without a place';
        name.textContent = text;
        node.setAttribute('aria-label', text);
        state.textContent = tools.summary(screens);
        all.hidden = screens.length < 2;
        all.setAttribute('aria-label', `Choose all screens: ${text}`);
        node.choose = () => {
            keep.several = true;
            keep.chosen = screens.map(one => one.id);
            draw();
        };
        hang(row, screens.map(tile));
        return node;
    };

    /** The screens by place, in the order of the alphabet; those without one come last */
    const byPlace = shown => {
        const groups = new Map();
        for (const screen of shown) {
            const key = keyOf(screen);
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(screen);
        }
        return [...groups]
            .sort(([a], [b]) => !a - !b || a.localeCompare(b, 'en', { numeric: true }))
            .map(([key, screens]) => place(key, screens));
    };

    /* ---- Operating the chosen ones ---- */
    const panel = h('section', { class: 'band control', 'aria-label': 'Chosen screen' });
    const about = h('p', { class: 'soft' });
    let panelMark = '';
    /** What is said about the chosen ones; it changes with every poster */
    const aboutOf = (list, one) => {
        if (!one) return list.map(nameOf).join(', ');
        const profile = profiles.list.find(p => p.id === one.profileId);
        const { title, inFront } = one.currentState || {};
        const mode = modeOf(one);
        const state = stateOf(one);
        return [
            state === 'new'
                ? 'Not connected yet'
                : state === 'offline'
                  ? `Offline. Last seen ${ago(one.lastSeenAt).toLowerCase()}`
                  : isDark(one)
                    ? offInWords(one)
                    : inFront
                      ? `Shows ${inFront}, in front of ${MODE_NAMES[mode].toLowerCase()}`
                      : title && mode !== 'wallart'
                        ? `Shows ${title}`
                        : `Shows ${MODE_NAMES[mode]?.toLowerCase() || 'posters'}`,
            profile ? `Look: ${profile.name}` : '',
            tools.ownSettings(one).length ? `Only here: ${tools.ownSettings(one).join(', ')}` : '',
        ]
            .filter(Boolean)
            .join('. ');
    };
    const drawPanel = () => {
        const list = chosen();
        panel.hidden = !list.length;
        if (!list.length) return (panelMark = '');
        const one = list.length === 1 ? list[0] : null;
        const reach = list.filter(isOn);
        const dark = list.length && list.every(isDark);
        const paused = reach.length && reach.every(screen => screen.currentState?.paused);
        const modes = new Set(list.map(modeOf));
        const mode = modes.size === 1 ? [...modes][0] : '';
        const text = aboutOf(list, one);
        if (about.textContent !== text) about.textContent = text;
        // The buttons are made again only when they change: a press on one that is replaced in the
        // meantime is lost
        const mark = JSON.stringify([
            list.map(screen => [screen.id, nameOf(screen), stateOf(screen) === 'new']),
            reach.length,
            dark,
            paused,
            mode,
        ]);
        if (mark === panelMark) return;
        panelMark = mark;
        const focus = panel.contains(document.activeElement)
            ? document.activeElement.dataset.key || document.activeElement.value
            : null;
        const act = (key, label, glyph, type, then, extra) =>
            button(label, {
                icon: glyph,
                'data-key': key,
                onClick: run(some => tools.command(some, type), then),
                ...extra,
            });
        const off = !reach.length;
        const moreOf = button('More', {
            square: true,
            icon: 'more',
            'data-key': 'more',
            onClick: () => menu(moreOf, itemMenu()),
        });
        fill(
            panel,
            h(
                'div',
                { class: 'who' },
                h('h2', {}, one ? nameOf(one) : plural(list.length, 'screen')),
                about
            ),
            seg(Object.entries(MODE_NAMES), mode, next => pickMode(chosen(), next), {
                'aria-label': 'What it shows',
            }),
            h(
                'div',
                { class: 'group' },
                act('prev', 'Previous poster', 'prev', 'playback.prev', null, {
                    square: true,
                    disabled: off || dark,
                }),
                paused
                    ? act(
                          'pause',
                          'Continue',
                          'play',
                          'playback.resume',
                          expect({ paused: false }),
                          { square: true, disabled: off || dark }
                      )
                    : act('pause', 'Pause', 'pause', 'playback.pause', expect({ paused: true }), {
                          square: true,
                          disabled: off || dark,
                      }),
                act('next', 'Next poster', 'skip', 'playback.next', null, {
                    square: true,
                    disabled: off || dark,
                }),
                dark
                    ? act('power', 'Turn on', 'power', 'power.on', expect({ poweredOff: false }), {
                          disabled: off,
                          go: true,
                      })
                    : act('power', 'Turn off', 'power', 'power.off', expect({ poweredOff: true }), {
                          disabled: off,
                      }),
                one &&
                    button('Settings', {
                        icon: 'look',
                        'data-key': 'settings',
                        onClick: () => app.go(`look/screen/${one.id}`),
                    }),
                moreOf
            )
        );
        for (const item of panel.querySelectorAll('.seg button'))
            item.disabled = list.every(screen => stateOf(screen) === 'new');
        if (focus) panel.querySelector(`[data-key="${focus}"], .seg [value="${focus}"]`)?.focus();
    };
    const itemMenu = () => {
        // As they are now, not as they were when the button was made
        const list = chosen();
        const one = list.length === 1 ? list[0] : null;
        const off = !list.some(isOn);
        const same = one && tools.twins(one, keep.screens).length;
        const has = list.some(
            screen => Object.keys(screen.settingsOverride || {}).length || screen.plexUsername
        );
        return [
            one && {
                label: 'Name and place',
                icon: 'edit',
                run: async () => (await tools.rename(one)) && refresh(),
            },
            one && {
                label: 'About this screen',
                icon: 'help',
                run: () => tools.details(one, profiles.list),
            },
            { label: 'Profile', icon: 'look', run: () => chooseProfile(list) },
            {
                label: one ? 'Only for this screen' : 'Only for these screens',
                icon: 'pin',
                run: async () => {
                    const saved = await tools.own(list);
                    if (!saved) return;
                    // It goes before what was asked with the buttons a moment ago
                    for (const screen of list) asked.delete(screen.id);
                    if (saved.mode) expect({ mode: saved.mode })(list);
                    await refresh();
                },
            },
            {
                label: 'On and off times',
                icon: 'power',
                run: async () => (await tools.times(list, profiles.list)) && refresh(),
            },
            has && {
                label: 'Same as the other screens',
                icon: 'undo',
                run: run(async some => {
                    if (await tools.clearOwn(some)) for (const { id } of some) asked.delete(id);
                }),
            },
            'line',
            one && {
                label: 'Remote control',
                icon: 'remote',
                disabled: off,
                run: () => tools.remote(one).then(refresh),
            },
            {
                label: 'Load the page again',
                icon: 'reload',
                disabled: off,
                run: run(some => tools.command(some, 'core.mgmt.reload', { done: 'Loaded again' })),
            },
            {
                label: 'Clear its memory',
                icon: 'trash',
                disabled: off,
                run: run(some =>
                    tools.command(some, 'core.mgmt.clearCache', { done: 'Memory cleared' })
                ),
            },
            one && {
                label: 'Live log',
                icon: 'list',
                disabled: off,
                run: () => tools.liveLog(one),
            },
            { label: 'Other command', icon: 'edit', disabled: off, run: run(tools.other) },
            'line',
            one && {
                label: 'Connect again',
                icon: 'link',
                run: () => tools.connect(one).then(refresh),
            },
            one &&
                keep.screens.length > 1 && {
                    label: same ? 'Merge with its double' : 'Merge with another',
                    icon: 'copy',
                    run: async () => {
                        const id = await tools.merge(one, keep.screens);
                        if (!id) return;
                        keep.chosen = [id];
                        await refresh();
                    },
                },
            {
                label: one ? 'Remove screen' : `Remove ${list.length} screens`,
                icon: 'trash',
                danger: true,
                run: async () => {
                    if (!(await tools.remove(list))) return;
                    keep.chosen = [];
                    await refresh();
                },
            },
        ];
    };
    const chooseProfile = async list => {
        await loadProfiles();
        const now = list.every(one => one.profileId === list[0].profileId)
            ? list[0].profileId || ''
            : null;
        await dialog({
            title:
                list.length > 1
                    ? `Look for ${plural(list.length, 'screen')}`
                    : `Look for ${nameOf(list[0])}`,
            body: close => {
                const line = (id, label, help) =>
                    h(
                        'button',
                        {
                            type: 'button',
                            class: 'option',
                            'aria-pressed': String(now === id),
                            onClick: async () => {
                                await tools.setProfile(list, id);
                                close();
                                await refresh();
                            },
                        },
                        h(
                            'span',
                            { class: 'what' },
                            h('b', {}, label),
                            help && h('span', { class: 'soft small' }, help)
                        ),
                        now === id && icon('check')
                    );
                return h(
                    'div',
                    { class: 'options' },
                    line('', 'The same as all screens'),
                    profiles.list.map(one =>
                        line(one.id, one.name || 'Without a name', one.description)
                    )
                );
            },
            foot: close => [
                button('Manage profiles', { onClick: () => (close(), app.go('screens/profiles')) }),
                button('New profile', {
                    icon: 'plus',
                    onClick: async () => {
                        close();
                        const id = await newProfile();
                        if (!id) return;
                        await tools.setProfile(list, id);
                        app.go(`look/profile/${id}`);
                    },
                }),
            ],
        });
    };

    /* ---- Below ---- */
    const good = h('div', { class: 'rows' });
    let notices = [];
    // Whether the server told what is in the library, or that it could not
    let isAsked = !!keep.library;
    const isEmpty = () => isAsked && !keep.library?.length && !keep.reading;
    const drawNotices = (list = notices) => {
        notices = list;
        fill(
            good,
            list.map(one =>
                h(
                    'div',
                    { class: `row notice ${one.kind}` },
                    h(
                        'div',
                        { class: 'what' },
                        h('b', {}, one.title),
                        one.text && h('div', { class: 'help' }, one.text)
                    ),
                    one.href
                        ? h('a', { class: 'btn', href: one.href }, one.label)
                        : button(one.label, {
                              onClick: () => {
                                  const id = /^screens\/(.+)$/.exec(one.open)?.[1];
                                  if (!id) return app.go(one.open);
                                  keep.chosen = [decodeURIComponent(id)];
                                  draw();
                                  panel.scrollIntoView({ block: 'center' });
                              },
                          }),
                    button('Do not show this again', {
                        square: true,
                        plain: true,
                        icon: 'close',
                        onClick: () => dismiss(one.id),
                    })
                )
            ),
            !list.length &&
                h(
                    'p',
                    { class: 'soft' },
                    isEmpty()
                        ? 'There are no posters to show yet.'
                        : 'Everything is fine. There is nothing you have to do.'
                )
        );
    };
    const fresh = h('div', { class: 'posters' });
    const library = h(
        'section',
        { class: 'block' },
        h(
            'div',
            { class: 'title' },
            h('h2', {}, 'New in your library'),
            h('a', { href: '#library' }, 'See all')
        ),
        fresh
    );
    const drawLibrary = () => {
        const films = keep.library || [];
        const added = film => Date.parse(film.addedAt) || Number(film.addedAtMs) || 0;
        const newest = [...films]
            .filter(film => film.posterUrl)
            .sort((a, b) => added(b) - added(a))
            .slice(0, 10);
        fill(
            fresh,
            newest.map(film =>
                posterOf(film, 200, {
                    title: `${film.title}${film.year ? ` (${film.year})` : ''}`,
                })
            )
        );
        if (keep.reading)
            fill(
                fresh,
                h(
                    'p',
                    { class: 'soft', role: 'status', style: { 'grid-column': '1 / -1' } },
                    'Reading your library. The posters come here by themselves.'
                )
            );
        else if (!newest.length)
            fill(
                fresh,
                h(
                    'div',
                    { class: 'empty', style: { 'grid-column': '1 / -1' } },
                    h('p', {}, 'Your library is still empty.'),
                    button('Choose where posters come from', {
                        go: true,
                        onClick: () => app.go('library'),
                    })
                )
            );
    };

    function draw() {
        const all = [...keep.screens].sort((a, b) =>
            nameOf(a).localeCompare(nameOf(b), 'en', { numeric: true })
        );
        const query = keep.query.trim().toLowerCase();
        const shown = all.filter(
            one =>
                !query ||
                `${nameOf(one)} ${one.location || ''} ${words(one)[0]} ${MODE_NAMES[modeOf(one)]}`
                    .toLowerCase()
                    .includes(query)
        );
        title.textContent = tools.summary(all);
        search.hidden = all.length < MANY && !keep.query;
        several.hidden = all.length < 2;
        several.setLabel(keep.several ? 'Choose one' : 'Choose several');
        more.hidden = !all.length;
        // With one screen there is nothing to choose
        if (!keep.chosen.length && all.length && !keep.several)
            keep.chosen = [(all.find(isOn) || all[0]).id];
        for (const [id, node] of tiles)
            if (!all.some(one => one.id === id)) {
                node.remove();
                tiles.delete(id);
            }
        wall.classList.toggle('few', shown.length <= 3);
        wall.classList.toggle('lots', shown.length > 12);
        const isGrouped = !!shown.length && isByPlace(all);
        wall.classList.toggle('by-place', isGrouped);
        // A new installation: first posters, then a screen to show them on
        const start = all.length ? '' : !isAsked ? 'wait' : isEmpty() ? 'library' : 'screen';
        body.hidden = !all.length && (start === 'wait' || (isEmpty() && !notices.length));
        // Drawn once, or a button would lose the focus while somebody is about to press it
        const isDrawn = !!start && wall.start === start;
        wall.start = start;
        if (isDrawn) {
            /* it is there already */
        } else if (start === 'wait') fill(wall);
        else if (start === 'library')
            fill(
                wall,
                h(
                    'div',
                    { class: 'empty' },
                    h('h2', {}, 'First, your posters'),
                    h(
                        'p',
                        {},
                        'Choose where they come from: Plex, Jellyfin, Emby or RomM, or files of your own. After that you hang up your first screen.'
                    ),
                    button('Choose where posters come from', {
                        go: true,
                        icon: 'library',
                        onClick: () => app.go('library'),
                    })
                )
            );
        else if (start === 'screen')
            fill(
                wall,
                h(
                    'div',
                    { class: 'empty' },
                    h('h2', {}, 'Hang up your first screen'),
                    h(
                        'p',
                        {},
                        'Any device with a browser can show your posters: a TV, an old tablet, a small computer behind a monitor.'
                    ),
                    h(
                        'div',
                        { class: 'group' },
                        button('Add a screen', { go: true, icon: 'plus', onClick: addOne }),
                        h(
                            'a',
                            { class: 'btn', href: '/', target: '_blank', rel: 'noopener' },
                            icon('open'),
                            'Show posters in this browser'
                        )
                    )
                )
            );
        else if (!shown.length)
            fill(wall, h('p', { class: 'soft' }, `No screen matches “${keep.query}”.`));
        else hang(wall, isGrouped ? byPlace(shown) : shown.map(tile));
        drawPanel();
    }

    const body = h(
        'div',
        { class: 'body' },
        h(
            'div',
            { class: 'columns' },
            h('section', { class: 'block' }, h('h2', {}, 'Good to know'), good),
            library
        )
    );
    const main = h('div', { class: 'contents' }, head, gone, evening, wall, panel, body);
    const other = h('div', { class: 'contents' });
    fill(root, main, other);

    /** The head of a page about something of all screens */
    const headOf = (text, ...actions) =>
        h(
            'header',
            { class: 'head' },
            h(
                'div',
                { class: 'group' },
                button('All screens', {
                    square: true,
                    plain: true,
                    icon: 'back',
                    onClick: () => app.go('screens'),
                }),
                h('h1', {}, text)
            ),
            h('div', { class: 'actions' }, actions)
        );

    /* ---- Film night ---- */
    let stopFilmNight;
    async function drawFilmNight() {
        await load();
        const page = h('div');
        fill(
            other,
            headOf('Film night'),
            h(
                'div',
                { class: 'body' },
                h(
                    'p',
                    { class: 'soft lead' },
                    'An evening at the cinema on your screens. What you choose under Look stays as it is, and comes back by itself.'
                ),
                page
            )
        );
        const stop = await filmNight(page, { app, screens: keep.screens });
        // Somebody can have gone on to another page while this one was loading
        if (page.isConnected) stopFilmNight = stop;
        else stop();
    }

    /* ---- Profiles ---- */
    async function drawProfiles() {
        await Promise.all([load(), loadProfiles()]);
        fill(
            other,
            headOf(
                'Profiles',
                button('New profile', {
                    go: true,
                    icon: 'plus',
                    onClick: async () => {
                        const id = await newProfile();
                        if (id) app.go(`look/profile/${id}`);
                    },
                })
            ),
            h(
                'div',
                { class: 'body' },
                h(
                    'p',
                    { class: 'soft lead' },
                    'A profile is a look for some of your screens. The kids’ room can show something else than the living room.'
                ),
                h(
                    'div',
                    { class: 'rows' },
                    profiles.list.map(one => {
                        const used = keep.screens.filter(screen => screen.profileId === one.id);
                        return h(
                            'div',
                            { class: 'row' },
                            h(
                                'div',
                                { class: 'what' },
                                h('b', {}, one.name || 'Without a name'),
                                h(
                                    'div',
                                    { class: 'help' },
                                    used.length
                                        ? `Used by ${used.map(nameOf).join(', ')}`
                                        : 'Not used yet'
                                )
                            ),
                            button('Change look', {
                                onClick: () => app.go(`look/profile/${one.id}`),
                            }),
                            button('On and off times', {
                                onClick: async () =>
                                    (await tools.profileTimes(one)) && drawProfiles(),
                            }),
                            // Only means something for more than one screen
                            (used.length > 1 || one.settings?.syncEnabled !== undefined) &&
                                button('Same or different posters', {
                                    onClick: async () =>
                                        (await tools.profileTogether(one)) && drawProfiles(),
                                }),
                            button('Choose screens', { onClick: () => whoUses(one) }),
                            button(`Remove ${one.name}`, {
                                square: true,
                                plain: true,
                                icon: 'trash',
                                onClick: async () => (await removeProfile(one)) && drawProfiles(),
                            })
                        );
                    }),
                    !profiles.list.length &&
                        h(
                            'div',
                            { class: 'empty' },
                            h(
                                'p',
                                {},
                                'There are no profiles yet. All screens have the look you choose under Look.'
                            )
                        )
                )
            )
        );
    }
    const whoUses = async profile => {
        const now = new Set(
            keep.screens.filter(one => one.profileId === profile.id).map(one => one.id)
        );
        const done = await formDialog({
            title: `Screens with “${profile.name}”`,
            content: () =>
                keep.screens.length
                    ? keep.screens.map(one => {
                          const box = h('input', {
                              type: 'checkbox',
                              checked: now.has(one.id),
                              onChange: () => (box.checked ? now.add(one.id) : now.delete(one.id)),
                          });
                          return h('label', { class: 'check' }, box, h('span', {}, nameOf(one)));
                      })
                    : h('p', {}, 'There are no screens yet.'),
            submit: async () => {
                const add = keep.screens.filter(
                    one => now.has(one.id) && one.profileId !== profile.id
                );
                const gone = keep.screens.filter(
                    one => !now.has(one.id) && one.profileId === profile.id
                );
                if (add.length) await tools.setProfile(add, profile.id);
                if (gone.length) await tools.setProfile(gone, null);
            },
        });
        if (done) await drawProfiles();
    };

    async function open(next) {
        const page = { profiles: 'Profiles', 'film-night': 'Film night' }[next[0]];
        main.hidden = !!page;
        app.title('screens', page);
        other.hidden = !page;
        stopFilmNight?.();
        stopFilmNight = null;
        // Not still there for a moment the next time
        fill(other);
        if (page) window.scrollTo(0, 0);
        if (page) return next[0] === 'profiles' ? drawProfiles() : drawFilmNight();
        if (next[0] === 'add') {
            history.replaceState(null, '', '#screens');
            draw();
            return addOne();
        }
        if (next[0]) {
            keep.chosen = [next[0]];
            history.replaceState(null, '', '#screens');
            // It can have been added a moment ago
            await refresh().catch(() => {});
        }
        await loadProfiles();
        draw();
    }

    draw();
    let again;
    const loadLibrary = async () => {
        const films = await get('/get-media').catch(() => null);
        keep.reading = films?.status === 'building';
        if (films) keep.library = Array.isArray(films) ? films : [];
        isAsked = true;
        drawLibrary();
        drawNotices();
        draw();
        if (keep.reading) again = setTimeout(() => root.isConnected && loadLibrary(), 2500);
    };
    loadLibrary();
    const stopNotices = watchNotices(drawNotices);
    let waiting = false;
    const soon = () => {
        if (waiting) return;
        waiting = true;
        setTimeout(() => {
            waiting = false;
            if (!main.hidden) refresh().catch(() => {});
        }, 400);
    };
    const stops = [
        on('device-updated', soon),
        on('device-ws', soon),
        watchScreens(
            () =>
                main.hidden
                    ? []
                    : (keep.screens || []).filter(one => isOn(one) && !isDark(one) && isSeen(one)),
            (screen, picture) => void showReal(screen, picture).catch(() => {}),
            screen => tiles.get(screen.id)?.getAttribute('aria-pressed') === 'true'
        ),
        () => tiles.forEach(({ mirror }) => mirror?.stop()),
    ];
    const timer = setInterval(
        () => !document.hidden && !main.hidden && refresh().catch(() => {}),
        4000
    );
    if (path.length) open(path);
    else other.hidden = true;
    return {
        open,
        leave() {
            clearInterval(timer);
            clearTimeout(again);
            stopFilmNight?.();
            stopNotices();
            for (const stop of stops) stop();
        },
    };
}
