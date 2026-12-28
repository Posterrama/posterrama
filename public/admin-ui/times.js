// On and off times of screens: the same choices for all screens, a profile and one screen.
import { h, seg, toggle } from './ui.js';
import { select, time } from './controls.js';

const DAYS = [
    ['mon', 'Monday'],
    ['tue', 'Tuesday'],
    ['wed', 'Wednesday'],
    ['thu', 'Thursday'],
    ['fri', 'Friday'],
    ['sat', 'Saturday'],
    ['sun', 'Sunday'],
];
const USUAL = { enabled: false, on: '08:00', off: '23:00', days: {} };

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const list = names =>
    names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

/** On and off times in one line, such as “On from 08:00 to 23:00, other times on Friday” */
export function timesInWords(value) {
    if (!value?.enabled) return 'Always on';
    const { on, off, days } = { ...USUAL, ...value };
    const others = DAYS.filter(([id]) => days?.[id]).map(([, name]) => name);
    return (
        (on === off ? 'On day and night' : `On from ${on} to ${off}`) +
        (others.length ? `, other times on ${list(others)}` : '')
    );
}

/** “Off until 08:00”, by the clock of the screen; without a time when nothing turns it on */
export function offInWords(screen, now = new Date()) {
    const until = screen.currentState?.offUntil;
    const at = /^\d{4}-\d\d-\d\dT(\d\d:\d\d)/.exec(until || '');
    if (!at) return 'Off';
    // The same time tomorrow or later needs the day
    const day = new Date(until) - now < 24 * 60 * 60 * 1000;
    return `Off until ${day ? '' : `${new Date(until).toLocaleDateString('en-US', { weekday: 'long' })} `}${at[1]}`;
}

/** From [08:00] to [23:00] */
function period(value, onChange, name = '') {
    const now = { ...value };
    const part = (key, label, what) => {
        const input = time(
            now[key],
            next => {
                now[key] = next;
                tell();
                onChange({ ...now });
            },
            name ? `${name}, ${what}` : what[0].toUpperCase() + what.slice(1)
        );
        return h('div', { class: 'time' }, h('span', { class: 'soft' }, label), input);
    };
    const hint = h('p', { class: 'help soft', role: 'status' });
    const tell = () => {
        hint.textContent =
            now.on === now.off
                ? 'The same time: on day and night.'
                : now.off < now.on
                  ? `Off at ${now.off} the next day.`
                  : '';
        hint.hidden = !hint.textContent;
    };
    tell();
    return h(
        'div',
        { class: 'period' },
        part('on', 'From', 'on from'),
        part('off', 'to', 'off at'),
        hint
    );
}

/** One day of the week: like the others, with its own times, or off */
function dayRow([id, name], days, usual, onChange) {
    const kind = () => (!days[id] ? '' : days[id].allDayOff ? 'off' : 'own');
    const own = h('div');
    const draw = () => {
        own.replaceChildren();
        if (kind() === 'own')
            own.append(
                period({ ...usual(), ...days[id] }, next => onChange((days[id] = next)), name)
            );
    };
    draw();
    return h(
        'div',
        {},
        h(
            'div',
            { class: 'row' },
            h('div', { class: 'what' }, name),
            select(
                [
                    ['', 'As usual'],
                    ['own', 'Other times'],
                    ['off', 'Off all day'],
                ],
                kind(),
                next => {
                    if (next === 'own') days[id] = usual();
                    else if (next === 'off') days[id] = { allDayOff: true };
                    else delete days[id];
                    draw();
                    onChange();
                },
                { 'aria-label': name }
            )
        ),
        own
    );
}

/**
 * The input for displaySchedule.
 * @param {object|null} value - What is stored; null for a screen or profile without times of its own
 * @param {(value: object|null) => void} onChange
 * @param {{like?: string, usual?: object}} [options] - like: name of what else counts, such as
 *   “As all screens”, with those times in `usual`
 */
export function timesInput(value, onChange, { like, usual } = {}) {
    let now = value;
    const node = h('div', { class: 'schedule' });
    const tell = () => onChange(now && JSON.parse(JSON.stringify(now)));
    const draw = () => {
        const own = {
            ...USUAL,
            ...(now || usual),
            days: { ...((now || usual)?.days || {}) },
        };
        const change = patch => {
            now = { ...own, ...now, ...patch };
            tell();
        };
        const kind = seg(
            [
                ...(like ? [['like', like]] : []),
                ['always', 'Always on'],
                ['times', like ? 'Own times' : 'On and off by the clock'],
            ],
            like && !now ? 'like' : now?.enabled ? 'times' : 'always',
            next => {
                if (next === 'like') now = null;
                else now = { ...own, ...now, enabled: next === 'times' };
                tell();
                draw();
                // Everything is drawn again: stay where the choice was made
                node.querySelector('.seg [aria-pressed="true"]').focus();
            },
            { 'aria-label': 'On and off times' }
        );
        kind.classList.add('wrap');
        const week = h('div', { hidden: true });
        const drawWeek = show => {
            week.hidden = !show;
            week.replaceChildren(
                ...(show
                    ? DAYS.map(day =>
                          dayRow(
                              day,
                              own.days,
                              () => ({ on: now.on, off: now.off }),
                              () => change({ days: { ...own.days } })
                          )
                      )
                    : [])
            );
        };
        const special = Object.keys(own.days).length > 0;
        node.replaceChildren(kind);
        if (like && !now)
            return void node.append(h('p', { class: 'help soft' }, timesInWords(usual)));
        if (!now?.enabled) return;
        const label = 'Other times on some days';
        node.append(
            period({ on: own.on, off: own.off }, change),
            h(
                'div',
                { class: 'row' },
                h('div', { class: 'what' }, label),
                toggle(
                    special,
                    on => {
                        if (!on) for (const id of Object.keys(own.days)) delete own.days[id];
                        change({ days: { ...own.days } });
                        drawWeek(on);
                    },
                    { 'aria-label': label }
                )
            ),
            week
        );
        drawWeek(special);
    };
    draw();
    node.set = next => {
        if (same(next, now)) return;
        now = next;
        draw();
    };
    return node;
}
