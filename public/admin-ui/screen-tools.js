// Everything one or more screens can be told to do, and the dialogs that belong to it.
import {
    h,
    fill,
    button,
    toast,
    warn,
    dialog,
    confirm,
    formDialog,
    field,
    loading,
    note,
    copy,
    plural,
    debounce,
    icon,
    ago,
    poster,
} from './ui.js';
import { get, post, patch, del, on, loadSettings, changeProfile } from './api.js';
import { select } from './fields.js';
import { playerChips } from './player-choice.js';
import { TURNS, TURN_HELP } from './look-settings.js';
import { timesInput } from './times.js';
import { togetherInput } from './together.js';

const api = id => `/api/devices/${encodeURIComponent(id)}`;
export const nameOf = screen => screen.name || 'Screen without a name';
export const MODE_NAMES = { screensaver: 'Screensaver', wallart: 'Wallart', cinema: 'Cinema' };

export function stateOf(screen) {
    if (screen.wsConnected) return 'live';
    const seen = Date.parse(screen.lastSeenAt);
    if (!seen) return 'new';
    return screen.status === 'offline' ? 'offline' : 'online';
}
export const isOn = screen => ['live', 'online'].includes(stateOf(screen));
export const isDark = screen => !!screen.currentState?.poweredOff;
export const modeOf = screen =>
    // A screen that is away cannot report yet what was chosen for it
    (!isOn(screen) && screen.settingsOverride?.mode) ||
    screen.currentState?.mode ||
    screen.clientInfo?.mode ||
    screen.settingsOverride?.mode ||
    'screensaver';

const COUNT = 'No One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve'.split(' ');
const say = n => COUNT[n] || String(n);

/** All screens in one line: "Two screens on, one off, one offline" */
export function summary(screens) {
    if (!screens.length) return 'Screens';
    const is = state => screens.filter(one => stateOf(one) === state).length;
    const reach = screens.filter(isOn);
    const off = reach.filter(isDark).length;
    const lit = reach.length - off;
    if (lit === screens.length) return lit === 1 ? 'Your screen is on' : 'All screens are on';
    const others = [
        [off, 'off'],
        [is('offline'), 'offline'],
        [is('new'), 'to connect'],
    ]
        .filter(([n]) => n)
        .map(([n, text]) => `${say(n).toLowerCase()} ${text}`);
    return `${say(lit)} ${lit === 1 ? 'screen' : 'screens'} on, ${others.join(', ')}`;
}

/**
 * The same browser on the same screen that registered twice. Two TVs of one model look alike as well,
 * so that only counts at the same address, and not when both are connected.
 */
export function twins(screen, all) {
    const print = one =>
        one.clientInfo?.userAgent && one.clientInfo?.screen?.w
            ? `${one.clientInfo.userAgent}|${one.clientInfo.screen.w}x${one.clientInfo.screen.h}|${one.name}`
            : null;
    const mayBe = one =>
        !(screen.wsConnected && one.wsConnected) &&
        (!screen.lastAddress || !one.lastAddress || one.lastAddress === screen.lastAddress);
    return all.filter(
        one =>
            one.id !== screen.id &&
            ((screen.installId && one.installId === screen.installId) ||
                (mayBe(one) &&
                    ((screen.hardwareId && one.hardwareId === screen.hardwareId) ||
                        (print(screen) && print(screen) === print(one)))))
    );
}

/* ---- Commands ---- */

/**
 * A screen that was on a moment ago can be loading another page. So it gets a few seconds before
 * this says that it is not there.
 */
async function sayLater(screens) {
    let away = screens;
    if (screens.some(isOn)) {
        await new Promise(resolve => setTimeout(resolve, 4000));
        const now = await Promise.all(
            screens.map(one => get(api(one.id), { keepLogin: true }).catch(() => one))
        );
        away = screens.filter((_, i) => !now[i].wsConnected);
    }
    if (!away.length) return;
    const who = away.length > 1 ? `${plural(away.length, 'screen')} are` : `${nameOf(away[0])} is`;
    toast(`${who} not connected now and will do this later`);
}

/** Tell screens to do something and say in one message how that went */
export async function command(screens, type, { payload = {}, done } = {}) {
    const wait = !type.startsWith('playback.');
    let isServerGone = null;
    const results = await Promise.all(
        screens.map(async screen => {
            try {
                const answer = await post(`${api(screen.id)}/command?wait=${wait}`, {
                    type,
                    payload,
                });
                if (answer?.queued) return 'later';
                return answer?.ack?.status === 'timeout' ? 'silent' : 'ok';
            } catch (error) {
                console.error(error);
                if (error.status === 0) isServerGone = error;
                return 'failed';
            }
        })
    );
    const count = kind => results.filter(one => one === kind).length;
    const many = screens.length > 1;
    const who = many ? n => plural(n, 'screen') : () => nameOf(screens[0]);
    // Not the fault of the screen
    if (isServerGone) throw isServerGone;
    if (count('failed')) throw new Error(`${who(count('failed'))} could not be reached`);
    if (count('silent')) warn(`${who(count('silent'))} did not answer in time`);
    else if (count('later')) sayLater(screens.filter((_, i) => results[i] === 'later'));
    else if (done) toast(many ? `${done}: ${plural(screens.length, 'screen')}` : done);
    return results;
}

/**
 * What a screen has of its own now: somebody else, or Home Assistant, can have changed something
 * meanwhile, and the server replaces all of it.
 */
export const overrideOf = async screen => {
    const { settingsOverride: now } = await get(api(screen.id)).catch(() => screen);
    return JSON.parse(JSON.stringify(now || screen.settingsOverride || {}));
};

export async function setMode(screens, mode) {
    await Promise.all(
        screens.map(async screen => {
            const now = await overrideOf(screen);
            const settingsOverride = {
                ...now,
                mode,
                cinemaMode: mode === 'cinema',
                wallartMode: { ...now.wallartMode, enabled: mode === 'wallart' },
            };
            await patch(api(screen.id), { settingsOverride });
            screen.settingsOverride = settingsOverride;
        })
    );
    await command(screens, 'mode.navigate', { payload: { mode } });
}

/** What a screen has of its own, in words */
export function ownSettings(screen) {
    const own = screen.settingsOverride || {};
    const list = [];
    if (own.mode) list.push(`always ${MODE_NAMES[own.mode]?.toLowerCase() || own.mode}`);
    if (own.cinema?.pinnedMediaKey) list.push('one fixed film');
    if (screen.plexUsername || own.cinema?.nowPlaying?.filterUser) list.push('one viewer');
    if (own.cinema?.nowPlaying?.players) list.push('its own players');
    if (own.displayRotation !== undefined) list.push('turned its own way');
    if (own.displaySchedule) list.push('own on and off times');
    const known = [
        'displayRotation',
        'displaySchedule',
        'mode',
        'cinemaMode',
        'wallartMode',
        'cinema',
    ];
    const wall = Object.keys(own.wallartMode || {}).filter(key => key !== 'enabled');
    const cinema = Object.keys(own.cinema || {}).filter(
        key => !['pinnedMediaKey', 'nowPlaying'].includes(key)
    );
    if (Object.keys(own).some(key => !known.includes(key)) || wall.length || cinema.length)
        list.push('a look of its own');
    return list;
}

export async function clearOwn(screens) {
    const sure = await confirm({
        title:
            screens.length > 1
                ? `Reset ${plural(screens.length, 'screen')}?`
                : `Reset ${nameOf(screens[0])}?`,
        text: 'Everything set for this screen alone is removed. It looks like the other screens again.',
        yes: 'Reset',
    });
    if (!sure) return false;
    await Promise.all(
        screens.map(one => patch(api(one.id), { settingsOverride: {}, plexUsername: null }))
    );
    await command(screens, 'core.mgmt.reload', { done: 'Looks like the others again' });
    return true;
}

/* ---- On and off times ---- */

async function askTimes({ title, text, value, like, usual, save }) {
    let next = value ?? null;
    return formDialog({
        title,
        content: () => [
            h('p', { class: 'soft' }, text),
            timesInput(next, chosen => (next = chosen), { like, usual }),
        ],
        submit: async () => {
            await save(next);
            toast('Saved');
        },
    });
}

/** For the chosen screens alone */
export async function times(screens, profiles) {
    const { config } = await loadSettings(true);
    const [first] = screens;
    const profile = profiles.find(one => one.id === first.profileId);
    const together = screens.every(one => one.profileId === first.profileId);
    const theirs = together && profile?.settings?.displaySchedule;
    return askTimes({
        title:
            screens.length > 1
                ? `On and off times of ${screens.length} screens`
                : `On and off times of ${nameOf(first)}`,
        text:
            screens.length > 1
                ? 'What you choose here goes to all of these screens.'
                : 'Turning the screen on or off by hand counts until the next time.',
        value: first.settingsOverride?.displaySchedule,
        like: theirs ? `As in “${profile.name}”` : 'As all screens',
        usual: theirs || config.displaySchedule,
        save: async value => {
            await Promise.all(
                screens.map(async screen => {
                    const settingsOverride = await overrideOf(screen);
                    if (value) settingsOverride.displaySchedule = value;
                    else delete settingsOverride.displaySchedule;
                    return patch(api(screen.id), { settingsOverride });
                })
            );
            const reach = screens.filter(isOn);
            if (reach.length) await command(reach, 'core.mgmt.reload');
        },
    });
}

/** For every screen with this profile */
export async function profileTimes(profile) {
    const { config } = await loadSettings(true);
    return askTimes({
        title: `On and off times of “${profile.name}”`,
        text: 'For every screen that uses this profile.',
        value: profile.settings?.displaySchedule,
        like: 'As all screens',
        usual: config.displaySchedule,
        save: value =>
            changeProfile(profile.id, settings => {
                if (value) settings.displaySchedule = value;
                else delete settings.displaySchedule;
            }),
    });
}

/** Whether the screens with this profile show the same poster */
export async function profileTogether(profile) {
    const { config } = await loadSettings(true);
    let next = profile.settings?.syncEnabled;
    return formDialog({
        title: `Posters on screens with “${profile.name}”`,
        content: () =>
            togetherInput(next, chosen => (next = chosen), {
                like: 'As all screens',
                usual: config.syncEnabled,
            }),
        submit: async () => {
            await changeProfile(profile.id, settings => (settings.syncEnabled = next));
            toast('Saved');
        },
    });
}

export const setProfile = async (screens, profileId) => {
    await Promise.all(screens.map(one => patch(api(one.id), { profileId: profileId || null })));
    toast('Saved');
};

/* ---- Name, place and removing ---- */

export const rename = screen =>
    formDialog({
        title: 'Name and place',
        content: () => [
            field(
                'Name',
                h('input', {
                    class: 'input',
                    name: 'name',
                    required: true,
                    maxlength: 60,
                    value: screen.name || '',
                })
            ),
            field(
                'Place',
                h('input', {
                    class: 'input',
                    name: 'place',
                    maxlength: 60,
                    value: screen.location || '',
                    placeholder: 'Living room',
                }),
                'Such as a room or a floor. Screens with the same place can hang together on this page.'
            ),
        ],
        submit: form =>
            patch(api(screen.id), {
                name: form.elements.name.value.trim(),
                location: form.elements.place.value.trim(),
            }),
    });

export async function remove(screens) {
    const one = screens.length === 1;
    const sure = await confirm({
        title: one
            ? `Remove ${nameOf(screens[0])}?`
            : `Remove ${plural(screens.length, 'screen')}?`,
        text: `${one ? 'It disappears' : 'They disappear'} from this list. To use ${one ? 'it' : 'them'} again, add ${one ? 'it' : 'them'} once more.`,
        yes: 'Remove',
        danger: true,
    });
    if (!sure) return false;
    await Promise.all(screens.map(screen => del(api(screen.id))));
    toast(one ? 'Screen removed' : `${plural(screens.length, 'screen')} removed`);
    return true;
}

/** Returns the id the screen has from then on */
export async function merge(target, all) {
    const same = twins(target, all);
    // One that is connected now can be another screen after all, so somebody has to choose it
    const chosen = new Set(same.filter(one => !one.wsConnected).map(one => one.id));
    const isOther = one => target.wsConnected && one.wsConnected;
    const others = [...same, ...all.filter(one => one.id !== target.id && !same.includes(one))];
    return formDialog({
        title: `Merge with ${nameOf(target)}`,
        yes: 'Merge',
        content: () => [
            h(
                'p',
                {},
                `Choose the double ones. They are removed; ${nameOf(target)} stays with its name and settings.`
            ),
            others.map(one => {
                const box = h('input', {
                    type: 'checkbox',
                    checked: chosen.has(one.id),
                    disabled: isOther(one),
                    onChange: () => (box.checked ? chosen.add(one.id) : chosen.delete(one.id)),
                });
                const size = one.clientInfo?.screen;
                return h(
                    'label',
                    { class: 'check' },
                    box,
                    h(
                        'span',
                        {},
                        nameOf(one),
                        h(
                            'span',
                            { class: 'soft small' },
                            ` ${[size?.w && `${size.w} × ${size.h}`, isOther(one) ? 'connected as well, so it is another screen' : `seen: ${ago(one.lastSeenAt).toLowerCase()}`].filter(Boolean).join(', ')}`
                        )
                    )
                );
            }),
        ],
        submit: async () => {
            if (!chosen.size) throw new Error('Choose at least one screen');
            const answer = await post(`${api(target.id)}/merge`, { sourceIds: [...chosen] });
            toast('Merged');
            return answer?.deviceId || target.id;
        },
    });
}

/* ---- Connecting ---- */

const random = () =>
    crypto.randomUUID
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;

/** Adds a screen. With the id of a screen whose code was scanned, that screen carries on by itself. */
export async function add(scanned) {
    let made;
    await formDialog({
        title: scanned ? 'Add this screen' : 'Add a screen',
        yes: scanned ? 'Add' : 'Continue',
        content: () => [
            h(
                'p',
                {},
                scanned
                    ? 'You scanned the code of a new screen. Give it a name, and it connects by itself.'
                    : 'Any device with a browser can be a screen: a TV, a tablet or a small computer behind a monitor.'
            ),
            field(
                'Name',
                h('input', {
                    class: 'input',
                    name: 'name',
                    required: true,
                    maxlength: 60,
                    placeholder: 'TV in the living room',
                })
            ),
            field(
                'Place',
                h('input', {
                    class: 'input',
                    name: 'place',
                    maxlength: 60,
                    placeholder: 'Living room',
                }),
                'Such as a room or a floor. You can leave it empty.'
            ),
        ],
        submit: async form => {
            const install = scanned || random();
            // The screen fills in its hardware id itself, as only that id at its own address counts
            const hardware = scanned ? undefined : random();
            // Without the login of this browser, or the server would take this browser for the screen
            made = await post(
                '/api/devices/register',
                {
                    name: form.elements.name.value.trim(),
                    location: form.elements.place.value.trim(),
                    installId: install,
                    hardwareId: hardware,
                },
                {
                    credentials: 'omit',
                    headers: {
                        'x-install-id': install,
                        ...(hardware && { 'x-hardware-id': hardware }),
                    },
                }
            );
        },
    });
    const id = made?.deviceId || made?.id || made?.device?.id;
    if (!id) return;
    if (scanned) {
        toast('Added. The screen connects within a few seconds.');
        return id;
    }
    const screen = await get(api(id)).catch(() => ({ id }));
    await connect(screen, true);
    return id;
}

export async function connect(screen, fresh) {
    let timer;
    let connected = false;
    const box = h('div', { class: 'form' }, loading());
    const start = Date.now();
    const make = async () => {
        const answer = await post(`${api(screen.id)}/pairing-code`, {
            ttlMs: 600000,
            requireToken: false,
        });
        const address = `${location.origin}/?pair=${answer.code}`;
        const local = /^(localhost|127\.|\[::1\])/.test(location.host);
        const left = h('span', { class: 'soft' });
        const ends = Date.now() + (answer.expiresInMs || 600000);
        fill(
            box,
            local &&
                note(
                    'You opened Posterrama as “localhost”. Other devices cannot use that address: open this page at the address of this computer in your network first.',
                    { kind: 'warn' }
                ),
            h(
                'p',
                {},
                'On the new screen, open this address in the browser. On a phone or tablet, scan the code.'
            ),
            h(
                'div',
                { class: 'with-button' },
                h('input', {
                    class: 'input mono',
                    readonly: true,
                    value: address,
                    'aria-label': 'Address',
                    onFocus: e => e.target.select(),
                }),
                button('Copy', { onClick: () => copy(address, 'Address copied') })
            ),
            h('img', {
                class: 'qr',
                width: 200,
                height: 200,
                alt: 'QR code with the address',
                src: `/api/qr?format=svg&text=${encodeURIComponent(address)}`,
            }),
            h(
                'p',
                { class: 'code' },
                h('span', { class: 'soft' }, 'Or type this code there: '),
                h('b', { class: 'mono' }, `${answer.code.slice(0, 3)} ${answer.code.slice(3)}`)
            ),
            left
        );
        clearInterval(timer);
        timer = setInterval(async () => {
            const rest = Math.round((ends - Date.now()) / 1000);
            if (rest <= 0) {
                clearInterval(timer);
                fill(
                    box,
                    h('p', {}, 'This code is no longer valid.'),
                    button('Make a new code', { go: true, onClick: make })
                );
                return;
            }
            left.textContent = `Waiting for the screen. Valid for ${Math.floor(rest / 60)}:${String(rest % 60).padStart(2, '0')}.`;
            if (rest % 3) return;
            const now = await get(api(screen.id)).catch(() => null);
            if (
                now &&
                (now.wsConnected || Date.parse(now.lastSeenAt) > start) &&
                Date.parse(now.lastSeenAt) > start
            ) {
                connected = true;
                clearInterval(timer);
                box.close?.();
            }
        }, 1000);
    };
    await dialog({
        title: fresh ? 'Connect the screen' : `Connect ${nameOf(screen)} again`,
        body: close => {
            box.close = close;
            make().catch(error =>
                fill(
                    box,
                    h('p', { class: 'error' }, error.message),
                    button('Try again', { onClick: make })
                )
            );
            return box;
        },
        foot: close => button(fresh ? 'Later' : 'Close', { onClick: () => close() }),
        onClose: () => clearInterval(timer),
    });
    if (connected) toast(`${nameOf(screen)} is connected`);
}

/* ---- Remote control ---- */

export const remote = screen =>
    dialog({
        title: `Remote for ${nameOf(screen)}`,
        body: () => {
            const send = (type, payload) => () => command([screen], type, { payload });
            const key = (label, glyph, run, area) =>
                button(label, {
                    square: true,
                    icon: glyph,
                    onClick: run,
                    style: `grid-area: ${area}`,
                });
            return h(
                'div',
                { class: 'pad' },
                key('Previous poster', 'left', send('remote.key', { key: 'left' }), 'left'),
                key('Pause or continue', 'pause', send('playback.toggle'), 'mid'),
                key('Next poster', 'right', send('remote.key', { key: 'right' }), 'right'),
                key('Screen on or off', 'power', send('power.toggle'), 'top'),
                key('Load the page again', 'reload', send('core.mgmt.reload'), 'bottom')
            );
        },
        foot: close => button('Done', { onClick: () => close() }),
    });

/* ---- Settings of one screen ---- */

/** Search for a film; calls back with { key, title } */
export function filmPicker(chosen, onPick) {
    const now = h('div');
    const results = h('div', { class: 'posters pick' });
    let turn = 0;
    const search = debounce(async () => {
        const query = input.value.trim();
        const mine = ++turn;
        if (query.length < 2) return fill(results);
        const answer = await get(
            `/api/admin/media/search?q=${encodeURIComponent(query)}&type=all&source=any&limit=24`
        ).catch(error => ({ error }));
        if (mine !== turn) return;
        const found = answer.results || [];
        fill(
            results,
            found.map(film =>
                h(
                    'button',
                    {
                        type: 'button',
                        title: `${film.title}${film.year ? ` (${film.year})` : ''}`,
                        onClick: () => {
                            draw(film);
                            onPick(film);
                            input.value = '';
                            fill(results);
                        },
                    },
                    poster(film)
                )
            ),
            !found.length &&
                h('p', { class: 'soft' }, answer.error ? answer.error.message : 'Nothing found')
        );
    }, 250);
    const input = h('input', {
        class: 'input',
        type: 'search',
        placeholder: 'Search a title',
        'aria-label': 'Search a title',
        onInput: search,
    });
    const draw = film =>
        fill(
            now,
            film &&
                h(
                    'button',
                    {
                        type: 'button',
                        class: 'chip',
                        'aria-label': `Remove ${film.title}`,
                        onClick: () => {
                            draw();
                            onPick(null);
                        },
                    },
                    film.title,
                    icon('close')
                )
        );
    draw(chosen);
    if (chosen?.key && chosen.title === chosen.key)
        get(`/api/admin/media/details?key=${encodeURIComponent(chosen.key)}`).then(
            answer => {
                // Gone, or its server does not answer: that cannot be told apart here
                const title = answer?.details?.title || 'A title that is not found now';
                if (now.firstChild) draw({ ...chosen, title });
            },
            () => {}
        );
    return h('div', { class: 'film-picker' }, now, input, results);
}

export async function own(screens) {
    const [users, { config }] = await Promise.all([
        get('/api/plex/users').catch(() => ({})),
        loadSettings(),
    ]);
    const first = screens[0];
    const now = first.settingsOverride?.cinema || {};
    const several = screens.length > 1;
    /** What they all have, or that it differs: then it stays so until somebody chooses. The space
     *  is there because no name begins with one. */
    const MIXED = ' mixed';
    const mixed = [[MIXED, 'Different now']];
    const shared = of => (screens.every(one => of(one) === of(first)) ? of(first) : MIXED);
    const playingOf = one => one.settingsOverride?.cinema?.nowPlaying || {};
    const priorityOf = one => playingOf(one).priority || '';
    const personOf = one => one.plexUsername || playingOf(one).filterUser || '';
    const sourceOf = one => playingOf(one).sourcePreference || 'auto';
    const names = (users.users || []).map(one => one.username || one.title).filter(Boolean);
    let mode = shared(one => one.settingsOverride?.mode || '');
    const isFilmMixed = shared(one => one.settingsOverride?.cinema?.pinnedMediaKey || '') === MIXED;
    let film =
        !isFilmMixed && now.pinnedMediaKey
            ? { key: now.pinnedMediaKey, title: now.pinnedMediaKey }
            : null;
    let filmTouched = false;
    const viewer = shared(personOf);
    let person = viewer;
    let priority = shared(priorityOf);
    let source = shared(sourceOf);
    const playersOf = one => playingOf(one).players;
    const countOf = one => (!playersOf(one) ? '' : playersOf(one).length ? 'some' : 'all');
    const turnsOf = one => playingOf(one).takeTurns ?? '';
    const arePlayersMixed = shared(one => JSON.stringify(playersOf(one) || '')) === MIXED;
    let count = arePlayersMixed ? MIXED : shared(countOf);
    let players = (!arePlayersMixed && playersOf(first)) || [];
    let turns = shared(turnsOf);
    const playersBox = h('div', { hidden: count !== 'some' });
    let turn = shared(one => one.settingsOverride?.displayRotation ?? '');
    const same = [['', 'As under Look']];
    let howBox;
    return formDialog({
        title:
            screens.length > 1
                ? `Only for these ${screens.length} screens`
                : `Only for ${nameOf(first)}`,
        content: () => [
            h(
                'p',
                { class: 'soft' },
                several
                    ? 'What you choose here goes before the settings under Look. For a whole look of their own, make a profile there.'
                    : 'What you choose here goes before the settings under Look. For everything else, press Settings at the screen.'
            ),
            several && note('What you change below goes to all of these screens.'),
            field(
                'Shows',
                select(
                    [...(mode === MIXED ? mixed : []), ...same, ...Object.entries(MODE_NAMES)],
                    mode,
                    value => (mode = value)
                )
            ),
            field(
                'Turn the picture',
                select(
                    [...(turn === MIXED ? mixed : []), ...same, ...TURNS],
                    turn,
                    value => (turn = value)
                ),
                TURN_HELP
            ),
            h('h3', {}, 'In cinema'),
            field(
                'Always this film',
                filmPicker(film, picked => {
                    film = picked;
                    filmTouched = true;
                }),
                isFilmMixed
                    ? 'Different now. A film you choose goes to all of these screens.'
                    : 'Leave it empty to change posters as usual.'
            ),
            field(
                'With more than one viewer',
                (howBox = select(
                    [
                        ...(priority === MIXED ? mixed : []),
                        ...same,
                        ['first', 'Who started first'],
                        ['random', 'One at random'],
                        ['user', 'One particular person'],
                    ],
                    priority,
                    value => {
                        priority = value;
                    }
                )),
                'When they take turns, this is the one that comes first.'
            ),
            field(
                'Person',
                names.length
                    ? select(
                          [
                              ...(viewer === MIXED ? mixed : []),
                              ['', 'Everyone'],
                              ...names.map(name => [name, name]),
                              // Somebody who is not there now stays chosen, but not in silence
                              ...(viewer && viewer !== MIXED && !names.includes(viewer)
                                  ? [[viewer, `${viewer} (not found any more)`]]
                                  : []),
                          ],
                          viewer,
                          value => {
                              person = value;
                              // Choosing somebody only works with that way of choosing
                              if (value) howBox.set((priority = 'user'));
                          }
                      )
                    : h('input', {
                          class: 'input',
                          value: viewer === MIXED ? '' : viewer,
                          placeholder: viewer === MIXED ? 'Different now' : 'Name of the user',
                          onInput: event =>
                              (person =
                                  event.target.value.trim() || (viewer === MIXED ? MIXED : '')),
                      }),
                'Shows what this person is watching. Needs “Now playing” under Look.'
            ),
            field(
                'Players that count',
                select(
                    [
                        ...(count === MIXED ? mixed : []),
                        ...same,
                        ['some', 'Only these'],
                        ['all', 'All players'],
                    ],
                    count,
                    value => {
                        count = value;
                        playersBox.hidden = value !== 'some';
                    }
                ),
                'For example only the one in the same room. Needs “Now playing” under Look.'
            ),
            fill(
                playersBox,
                playerChips(players, next => (players = next), { label: 'Players that count' })
            ),
            field(
                'Take turns',
                select(
                    [
                        ...(turns === MIXED ? mixed : []),
                        ...same,
                        [true, 'Yes, all that count come by'],
                        [false, 'No, only one'],
                    ],
                    turns,
                    value => (turns = value)
                ),
                'When more than one film is playing.'
            ),
            (config.mediaServers || []).filter(
                one => one.enabled && ['plex', 'jellyfin'].includes(one.type)
            ).length > 1 &&
                field(
                    'Look first at',
                    select(
                        [
                            ...(source === MIXED ? mixed : []),
                            ['auto', 'Both'],
                            ['plex', 'Plex'],
                            ['jellyfin', 'Jellyfin'],
                        ],
                        source,
                        value => (source = value)
                    )
                ),
        ],
        submit: async () => {
            // For several screens only what somebody changed, as they can differ in the rest
            const isNew = {
                priority: !several || priority !== shared(priorityOf),
                person: !several || person !== viewer,
                source: !several || source !== shared(sourceOf),
            };
            if (count === 'some' && !players.length) throw new Error('Choose a player first');
            const isWithoutPerson = one =>
                (isNew.priority ? priority : priorityOf(one)) === 'user' &&
                !(isNew.person ? person : personOf(one));
            if ((isNew.priority || isNew.person) && screens.some(isWithoutPerson))
                throw new Error('Choose a person, or another way with more than one viewer');
            await Promise.all(
                screens.map(async screen => {
                    const next = await overrideOf(screen);
                    if (mode === '') {
                        delete next.mode;
                        delete next.cinemaMode;
                        if (next.wallartMode) delete next.wallartMode.enabled;
                    } else if (mode !== MIXED) {
                        next.mode = mode;
                        next.cinemaMode = mode === 'cinema';
                        next.wallartMode = { ...next.wallartMode, enabled: mode === 'wallart' };
                    }
                    if (turn === '') delete next.displayRotation;
                    else if (turn !== MIXED) next.displayRotation = turn;
                    const cinema = (next.cinema ||= {});
                    const playing = (cinema.nowPlaying ||= {});
                    const put = (object, key, value) =>
                        value ? (object[key] = value) : delete object[key];
                    if (filmTouched || !several) put(cinema, 'pinnedMediaKey', film?.key);
                    if (isNew.priority) put(playing, 'priority', priority);
                    if (isNew.person) put(playing, 'filterUser', person);
                    if (isNew.source)
                        put(playing, 'sourcePreference', source === 'auto' ? '' : source);
                    // An empty list is a choice too: all of them, whatever is chosen under Look
                    if (count === '') delete playing.players;
                    else if (count !== MIXED) playing.players = count === 'some' ? players : [];
                    if (turns === '') delete playing.takeTurns;
                    else if (turns !== MIXED) playing.takeTurns = turns;
                    if (!Object.keys(playing).length) delete cinema.nowPlaying;
                    if (!Object.keys(cinema).length) delete next.cinema;
                    if (next.wallartMode && !Object.keys(next.wallartMode).length)
                        delete next.wallartMode;
                    return patch(api(screen.id), {
                        settingsOverride: next,
                        ...(isNew.person && { plexUsername: person || null }),
                    });
                })
            );
            const moved = mode && mode !== MIXED && screens.filter(one => modeOf(one) !== mode);
            if (moved?.length) await command(moved, 'mode.navigate', { payload: { mode } });
            else await command(screens, 'core.mgmt.reload');
            toast('Saved');
            return { mode: mode === MIXED ? '' : mode };
        },
    });
}

/* ---- For solving a problem ---- */

export async function liveLog(screen) {
    let paused = false;
    let last = Date.now();
    const lines = h('div', {
        class: 'log mono',
        role: 'log',
        tabindex: '0',
        'aria-label': 'Live log',
    });
    const wait = h('p', { class: 'soft' }, 'Waiting for the screen');
    lines.append(wait);
    const ask = enabled =>
        post(`${api(screen.id)}/command?wait=false`, {
            type: 'core.mgmt.enableRemoteLogs',
            payload: { enabled },
        }).catch(() => {});
    const filter = h('input', {
        class: 'input',
        type: 'search',
        placeholder: 'Show only lines with',
        'aria-label': 'Filter',
        onInput: () => apply(),
    });
    const apply = () => {
        const word = filter.value.trim().toLowerCase();
        for (const line of lines.children)
            line.hidden = !!word && !line.textContent.toLowerCase().includes(word);
    };
    const stop = on('device-log', data => {
        if (data?.deviceId !== screen.id || paused) return;
        last = Date.now();
        wait.remove();
        const bottom = lines.scrollTop + lines.clientHeight >= lines.scrollHeight - 40;
        const level = String(data.level || 'log').toLowerCase();
        const extra =
            data.data === undefined ||
            data.data === null ||
            (Array.isArray(data.data) && !data.data.length)
                ? ''
                : ` ${typeof data.data === 'string' ? data.data : JSON.stringify(data.data)}`;
        lines.append(
            h(
                'div',
                { class: level },
                h('time', {}, new Date(data.t || Date.now()).toLocaleTimeString('en-GB')),
                ` ${data.message || ''}${extra}`
            )
        );
        while (lines.children.length > 1000) lines.firstChild.remove();
        apply();
        if (bottom) lines.scrollTop = lines.scrollHeight;
    });
    ask(true);
    const timer = setInterval(() => Date.now() - last > 15000 && ask(true), 15000);
    await dialog({
        title: `Live log of ${nameOf(screen)}`,
        wide: true,
        body: () => [filter, lines],
        foot: close => {
            const hold = button('Pause', {
                icon: 'pause',
                onClick: () => {
                    paused = !paused;
                    hold.setLabel(paused ? 'Continue' : 'Pause');
                },
            });
            return [
                hold,
                button('Copy', {
                    icon: 'copy',
                    onClick: () => copy([...lines.children].map(one => one.textContent).join('\n')),
                }),
                button('Done', { onClick: () => close() }),
            ];
        },
        onClose: () => {
            stop();
            clearInterval(timer);
            ask(false);
        },
    });
}

export const other = screens =>
    formDialog({
        title: 'Send another command',
        yes: 'Send',
        content: () => [
            h('p', { class: 'soft' }, 'For developers. The commands are in the API documentation.'),
            field(
                'Command',
                h('input', {
                    class: 'input mono',
                    name: 'type',
                    required: true,
                    placeholder: 'core.mgmt.reload',
                    maxlength: 80,
                })
            ),
            field(
                'With (JSON)',
                h('textarea', { class: 'input mono', name: 'payload', rows: 4, placeholder: '{}' })
            ),
        ],
        submit: async form => {
            let payload = {};
            const text = form.elements.payload.value.trim();
            try {
                if (text) payload = JSON.parse(text);
            } catch (cause) {
                throw new Error('This is not valid JSON', { cause });
            }
            await command(screens, form.elements.type.value.trim(), { payload, done: 'Sent' });
        },
    });

export function details(screen, profiles) {
    const info = screen.clientInfo || {};
    const size = info.screen;
    const now = screen.currentState || {};
    const browser = (agent => {
        const name = [
            [/Edg\//, 'Edge'],
            [/SamsungBrowser/, 'Samsung browser'],
            [/Firefox\//, 'Firefox'],
            [/OPR\//, 'Opera'],
            [/Chrome\//, 'Chrome'],
            [/Safari\//, 'Safari'],
        ].find(([test]) => test.test(agent))?.[1];
        const system = [
            [/Web0S|webOS/i, 'an LG TV'],
            [/Tizen/, 'a Samsung TV'],
            [/CrKey/, 'a Chromecast'],
            [/AFT|Silk/, 'a Fire TV'],
            [/Android/, 'Android'],
            [/iPad/, 'an iPad'],
            [/iPhone/, 'an iPhone'],
            [/Windows/, 'Windows'],
            [/Mac OS/, 'a Mac'],
            [/Linux/, 'Linux'],
        ].find(([test]) => test.test(agent))?.[1];
        return [name || 'Browser', system && `on ${system}`].filter(Boolean).join(' ');
    })(info.userAgent || '');
    const list = [
        ['Place', screen.location],
        ['Shows now', now.title && `${now.title}${now.year ? ` (${now.year})` : ''}`],
        [
            'Look',
            profiles.find(one => one.id === screen.profileId)?.name || 'The same as all screens',
        ],
        ['Of its own', ownSettings(screen).join(', ')],
        [
            'Size',
            size?.w &&
                `${size.w} × ${size.h}${size.dpr > 1 ? `, sharpness ${Number(size.dpr).toFixed(1)}×` : ''}`,
        ],
        ['Runs in', info.userAgent && browser],
        [
            'Connection',
            {
                live: 'Live',
                online: 'Reports once in a while',
                offline: 'None',
                new: 'Not connected yet',
            }[stateOf(screen)],
        ],
        ['Last seen', ago(screen.lastSeenAt)],
        ['Added', screen.createdAt && ago(screen.createdAt)],
        ['Id', screen.id],
    ].filter(([, value]) => value);
    return dialog({
        title: nameOf(screen),
        body: () =>
            h(
                'dl',
                { class: 'facts' },
                list.map(([name, value]) => [
                    h('dt', {}, name),
                    h('dd', { class: name === 'Id' ? 'mono' : '' }, value),
                ])
            ),
        foot: close => button('Done', { onClick: () => close() }),
    });
}
