// Screens: film night. One evening at the cinema on the chosen screens, in order.
import { h, fill, button, seg, toggle, field, note, formDialog, toast, warn } from './ui.js';
import { get, post, put } from './api.js';
import { select, stepper, time } from './controls.js';
import { multi } from './fields.js';
import { filmPicker, nameOf } from './screen-tools.js';

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const two = n => String(n).padStart(2, '0');
/** “20:30”, by the clock of the evening */
const clock = (ms, timeZone) =>
    new Date(ms).toLocaleTimeString('en-GB', {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: timeZone === 'auto' ? undefined : timeZone,
    });
const earlier = (at, minutes) => {
    const [hour, minute] = at.split(':').map(Number);
    const all = (hour * 60 + minute - minutes + 24 * 60) % (24 * 60);
    return `${two(Math.floor(all / 60))}:${two(all % 60)}`;
};

/** What the screens show in a step, for one line about it */
export const STEP_NAMES = {
    own: 'waiting for the evening',
    coming: 'Coming soon',
    before: 'the film of tonight',
    film: 'what is playing',
    paused: 'Intermission',
    after: 'other films',
    night: 'night',
};

/** Nothing to show before the film, and it would have begun by now: only the film itself is next */
const isWaitingForFilm = ({ evening, settings, possible, now }) =>
    evening?.step === 'own' &&
    !evening.steps.some(one => one.over) &&
    !possible?.why?.film &&
    now >= evening.startsAt - settings?.beforeMinutes * 60000;

/** One line for the page with all screens, or nothing without an evening */
export function inWords(all = {}) {
    const { evening } = all;
    if (!evening) return '';
    if (isWaitingForFilm(all)) return 'Film night waits for the film';
    return evening.step === 'own' && !evening.steps.some(one => one.over)
        ? `Film night is planned for ${clock(evening.startsAt, evening.zone)}`
        : `Film night is on: ${evening.playing?.title || STEP_NAMES[evening.step]}`;
}

/** Fills the page. Returns what stops it. */
export async function filmNight(box, { app, screens }) {
    let now = await get('/api/film-night');
    let film = null; // Only for tonight, so it is not a setting
    let busyWith = 0;

    const answered = next => {
        now = next;
        draw();
    };
    // Only drawn again when something is different, or a button would be gone under a finger
    const markOf = all => JSON.stringify([{ ...all, now: 0 }, inWords(all)]);
    const again = () =>
        get('/api/film-night').then(
            next => !busyWith && markOf(next) !== markOf(now) && answered(next),
            () => {}
        );
    /** A choice counts at once, also in an evening that is going on */
    const choose = async part => {
        Object.assign(now.settings, part);
        draw();
        busyWith++;
        try {
            now = await put('/api/film-night', part);
        } catch (error) {
            warn(error.message);
            now = await get('/api/film-night').catch(() => now);
        } finally {
            busyWith--;
        }
        if (!busyWith) draw();
    };
    const act = async (what, wish, said) => {
        answered(await post(`/api/film-night/${what}`, wish));
        toast(said);
    };
    const startNow = async chosen => {
        answered(await post('/api/film-night/start', { now: true, zone, film: chosen }));
        toast(now.evening?.step === 'own' ? inWords(now) : 'Film night has started');
    };

    /* ---- Tonight ---- */
    const tonight = h('section', { class: 'block with-title' });
    let shown = now.settings.screens;
    const who = multi(
        screens.map(one => [one.id, nameOf(one)]),
        now.settings.screens,
        chosen => choose({ screens: (shown = chosen) }),
        { label: 'Screens', empty: 'There are no screens yet', gone: 'is not there any more' }
    );
    const startTime = time(now.settings.time, value => choose({ time: value }), 'The film starts');
    const picker = filmPicker(null, picked => {
        film = picked && { key: picked.key, title: picked.title, year: picked.year };
        draw();
    });
    const plan = button('Plan the evening', {
        go: true,
        onClick: () =>
            act('start', { time: now.settings.time, zone, film }, 'The evening is planned'),
    });
    const atOnce = button('Start now', {
        onClick: () => startNow(film),
    });
    const sooner = button('Start now', {
        onClick: () => startNow(now.evening.film),
    });
    const end = button('End film night', {
        onClick: () => act('stop', {}, 'The screens show what they usually show'),
    });
    const wish = h(
        'div',
        { class: 'form' },
        field(
            'The film starts at',
            startTime,
            'Is it later? The screens wait for the film. They follow what is playing.'
        ),
        field(
            'Film of tonight',
            picker,
            'For the trailer or poster just before the start. You can leave it out.'
        ),
        h('div', { class: 'group' }, plan, atOnce)
    );
    const going = h('div', { class: 'going' });
    const message = h('div', { class: 'contents' });
    fill(
        tonight,
        h('div', { class: 'title' }, h('h2', {}, 'Tonight')),
        message,
        h('div', { class: 'form' }, field('Screens that take part', who), going, wish)
    );

    /* ---- The evening in order ---- */
    const steps = h('ol', { class: 'evening' });
    const order = h(
        'section',
        { class: 'block with-title' },
        h(
            'div',
            { class: 'title' },
            h('h2', {}, 'The evening in order'),
            button('Change details', { onClick: () => void details() })
        ),
        steps
    );
    const go = (label, path) =>
        h('button', { type: 'button', class: 'link', onClick: () => app.go(path) }, label);
    const WHY = {
        'no-calendar': () => [
            'Skipped: Radarr, Sonarr and Lidarr are not connected. ',
            go('Connect them', 'library/coming'),
        ],
        'no-titles': () => ['Skipped: nothing is on its way at the moment.'],
        'no-film': () => ['Skipped, because no film is chosen.'],
        'no-playback': () => [
            'Skipped: no Plex, Jellyfin or Emby says what is playing. ',
            go('Connect one', 'library/plex'),
        ],
    };
    const lines = {};
    const line = (id, name, control) => {
        const at = h('span', { class: 'at' });
        const help = h('div', { class: 'help' });
        const node = h(
            'li',
            { class: 'row' },
            at,
            h('div', { class: 'what' }, h('b', {}, name), help),
            control
        );
        steps.append(node);
        lines[id] = { node, at, help, control };
    };
    const onOff = (key, name) =>
        toggle(now.settings[key], value => choose({ [key]: value }), { 'aria-label': name });
    line('day', 'Before the evening');
    line('coming', 'Coming soon', onOff('coming', 'Coming soon'));
    line('before', 'Just before the film', onOff('before', 'Just before the film'));
    line('film', 'Now showing');
    line('paused', 'Intermission', onOff('paused', 'Intermission'));
    line('after', 'Other films', onOff('after', 'Other films'));
    line(
        'night',
        'At night',
        seg(
            [
                ['off', 'Off'],
                ['dim', 'Dimmed'],
                ['own', 'As usual'],
            ],
            now.settings.night,
            value => choose({ night: value }),
            { 'aria-label': 'At night' }
        )
    );

    function draw() {
        const { settings, evening, possible, ended } = now;
        const chosen = evening ? evening.film : film;
        const done = Object.fromEntries((evening?.steps || []).map(one => [one.id, one]));

        /* Tonight */
        if (String(shown) !== String(settings.screens)) who.set((shown = settings.screens));
        startTime.set(settings.time);
        wish.hidden = !!evening;
        going.hidden = !evening;
        const hasScreen = settings.screens.length > 0 || now.hasDoor;
        plan.disabled = atOnce.disabled = !hasScreen;
        plan.title = hasScreen ? '' : 'Choose a screen first';
        const isWaiting = evening?.step === 'own' && !done.film?.over;
        end.setLabel(isWaiting ? 'Cancel the evening' : 'End film night');
        if (evening)
            fill(
                going,
                h(
                    'p',
                    { class: 'now', role: 'status' },
                    h('b', {}, `${inWords(now)}.`),
                    ' ',
                    chosen && !evening.playing && `The film is ${chosen.title}. `,
                    isWaiting && done.coming
                        ? 'Until then the screens show what they usually show.'
                        : 'Another time or film? End it and plan it again.'
                ),
                h('div', { class: 'group' }, end, isWaiting && !isWaitingForFilm(now) && sooner)
            );
        fill(
            message,
            !evening &&
                ended &&
                ended.reason === 'missed' &&
                note('Posterrama was off during the film night that was planned.')
        );

        /* In order */
        const start = settings.time;
        const times = {
            day: '',
            coming: earlier(start, settings.comingMinutes),
            before: earlier(start, settings.beforeMinutes),
            film: start,
            paused: '',
            after: '',
            night: settings.nightAt,
        };
        for (const one of evening?.steps || [])
            times[one.id] = one.at ? clock(one.at, evening.zone) : '';
        const why = {
            coming: settings.coming && possible.why.coming,
            before: settings.before && !chosen && 'no-film',
            film: possible.why.film,
            paused: settings.paused && possible.why.film,
        };
        const about = {
            day: 'The screens show what they usually show.',
            coming: settings.coming
                ? 'Posters of what is on its way'
                : 'The screens show what they usually show.',
            before: !settings.before
                ? 'Not tonight'
                : possible.trailer
                  ? 'The trailer of the film, or its poster when there is none'
                  : 'The poster of the film. There are no trailers in your library.',
            film: 'As soon as the film plays, also when that is earlier or later',
            paused: settings.paused
                ? `“${settings.texts.paused}” for as long as the film is paused`
                : 'The poster stays as it is.',
            after: settings.after
                ? 'From your own library, when the film is over'
                : 'The screens show what they usually show.',
            night: {
                off: `The screens are dark until ${settings.until}, then all is as usual.`,
                dim: `Other films, dimmed, until ${settings.until}. Then all is as usual.`,
                own: 'The evening is over: the screens show what they usually show.',
            }[settings.night],
        };
        for (const [id, { node, at, help, control }] of Object.entries(lines)) {
            at.textContent = times[id] || (id === 'after' ? 'after' : '');
            const isNow = !!done[id]?.now || (id === 'day' && isWaiting);
            const isOver = !!done[id]?.over || (id === 'day' && !!evening && !isWaiting);
            node.classList.toggle('now', isNow);
            node.classList.toggle('over', isOver);
            node.classList.toggle('skipped', !!why[id]);
            if (isNow) node.setAttribute('aria-current', 'step');
            else node.removeAttribute('aria-current');
            fill(help, why[id] ? WHY[why[id]]() : about[id]);
            if (control) control.set(settings[id]);
        }
    }

    /* ---- Details ---- */
    async function details() {
        const { settings } = now;
        const users = await get('/api/plex/users').catch(() => ({}));
        const names = (users.users || []).map(one => one.username || one.title).filter(Boolean);
        if (settings.viewer && !names.includes(settings.viewer)) names.push(settings.viewer);
        const next = { nightAt: settings.nightAt, until: settings.until, viewer: settings.viewer };
        const number = (key, max) =>
            h('input', {
                class: 'input',
                type: 'number',
                name: key,
                min: 1,
                max,
                required: true,
                value: settings[key],
            });
        const coming = number('comingMinutes', 180);
        const before = number('beforeMinutes', 60);
        const word = (key, name) => {
            const input = h('input', {
                class: 'input',
                name: key,
                maxlength: 60,
                value: settings.texts[key],
            });
            return [key, input, field(name, input)];
        };
        const texts = [
            word('before', 'Just before the film'),
            word('film', 'While it plays'),
            word('paused', 'While it is paused'),
            word('after', 'After the film'),
        ];
        const saved = await formDialog({
            title: 'Details of film night',
            content: () => [
                field(
                    'Coming soon, minutes before the start',
                    stepper(coming, 'Minutes for Coming soon')
                ),
                field(
                    'Trailer or poster, minutes before the start',
                    stepper(before, 'Minutes for the trailer or poster')
                ),
                field(
                    'The night begins at',
                    time(next.nightAt, value => (next.nightAt = value), 'The night begins'),
                    'Not while a film is playing, and at least a quarter of an hour after it.'
                ),
                field(
                    'In the morning, back to normal at',
                    time(next.until, value => (next.until = value), 'Back to normal')
                ),
                names.length > 0 &&
                    field(
                        'Whose film it is',
                        select(
                            [['', 'Anybody'], ...names.map(name => [name, name])],
                            next.viewer,
                            value => (next.viewer = value)
                        ),
                        'Useful when others in the house are watching something else.'
                    ),
                h('h3', {}, 'Texts above the poster'),
                texts.map(([, , node]) => node),
            ],
            submit: async () => {
                const isChanged =
                    Number(coming.value) !== settings.comingMinutes ||
                    Number(before.value) !== settings.beforeMinutes;
                if (
                    isChanged &&
                    settings.coming &&
                    settings.before &&
                    Number(coming.value) <= Number(before.value)
                )
                    throw new Error('Coming soon has to begin earlier than the trailer or poster');
                now = await put('/api/film-night', {
                    ...next,
                    comingMinutes: Number(coming.value),
                    beforeMinutes: Number(before.value),
                    texts: Object.fromEntries(
                        texts.map(([key, input]) => [key, input.value.trim()])
                    ),
                });
            },
        });
        if (saved) {
            draw();
            toast('Saved');
        }
    }

    fill(box, h('div', { class: 'columns' }, tonight, order));
    draw();
    const timer = setInterval(() => !document.hidden && again(), 3000);
    return () => clearInterval(timer);
}
