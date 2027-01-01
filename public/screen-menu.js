// The menu on a screen itself, for a remote control, a keyboard or a finger: how this screen looks.
// What is chosen shows at once, and the server keeps it for this screen only (lib/own-look.js).
// core.js loads this when somebody opens the menu.
import {
    MODES,
    TOPICS,
    GROUPS,
    LOOKS,
    TEXTS,
    modeOf,
    allLookFields,
    settingsOf,
    shownIn,
    keptFor,
    isOn,
    TURNS,
} from './admin-ui/look-settings.js';

const OWN_LOOKS = 'cinema.presets.customStyles';
const EFFECT_TIME = 'cinema.poster.transitionDuration';
const TURN = 'displayRotation';
const ANSWER_IN = 15 * 1000; // Without an answer a picture that was just turned goes back
const PLACE = 'posterrama.menu'; // Where somebody was, for after another mode or a turned picture
const IDLE = 90 * 1000;
const SAVE_AFTER = 450;
const KINDS = ['switch', 'choice', 'select', 'range', 'color', 'text-choice', 'multi'];
const COLORS = [
    ['#ffffff', 'White'],
    ['#f5eee1', 'Ivory'],
    ['#ffd700', 'Gold'],
    ['#d4af37', 'Old gold'],
    ['#ff8a5c', 'Coral'],
    ['#ff5a1f', 'Orange'],
    ['#b40f0f', 'Red'],
    ['#7a1424', 'Velvet'],
    ['#e0457b', 'Pink'],
    ['#8b5cf6', 'Violet'],
    ['#143c8c', 'Blue'],
    ['#38bdf8', 'Sky'],
    ['#14b8a6', 'Teal'],
    ['#22a35a', 'Green'],
    ['#8a8f98', 'Grey'],
    ['#2b2d31', 'Graphite'],
    ['#000000', 'Black'],
];

const clone = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const read = (from, key) => key.split('.').reduce((at, part) => at?.[part], from);
const write = (to, key, value) => {
    const parts = key.split('.');
    const last = parts.pop();
    let at = to;
    for (const part of parts) {
        if (!at[part] || typeof at[part] !== 'object') at[part] = {};
        at = at[part];
    }
    at[last] = value;
    return to;
};
const el = (tag, name, ...inside) => {
    const node = document.createElement(tag);
    if (name) node.className = `tvm-${name}`;
    node.append(...inside.filter(one => one !== null && one !== undefined && one !== false));
    return node;
};
const drawing = body => {
    const box = el('span', 'icon');
    box.setAttribute('aria-hidden', 'true');
    box.innerHTML = `<svg viewBox="0 0 48 32">${body}</svg>`;
    return box;
};
const ICONS = {
    screensaver:
        '<rect x="1" y="1" width="46" height="30" rx="3"/><path d="M1 25 15 13l9 8 8-6 15 11v2a3 3 0 0 1-3 3H4a3 3 0 0 1-3-3z" class="full"/><path d="M6 7h7" class="line"/>',
    wallart: [0, 1, 2, 3, 4]
        .flatMap(x => [0, 1].map(y => [x, y]))
        .map(
            ([x, y]) =>
                `<rect x="${1 + x * 9.4}" y="${1 + y * 15.6}" width="7.8" height="14" rx="1.4"${(x * 2 + y * 3) % 5 === 1 ? ' class="full"' : ''}/>`
        )
        .join(''),
    cinema: '<path d="M14 3h20" class="line"/><rect x="14" y="7" width="20" height="24" rx="2"/><rect x="17" y="10" width="14" height="13" rx="1" class="full"/><path d="M18 27h12" class="line"/>',
};

/**
 * This TV as it hangs now, with the picture turned in it: the right one is the one that somebody in
 * front of the TV sees the right way up, however it hangs.
 */
const hanging = (turn, now) => {
    const isUpright = angle => angle % 180 !== 0;
    const [width, height] = isUpright(turn) ? [32, 56] : [56, 32];
    const [left, top] = [-width / 2, -height / 2];
    const ground = height / 2 - height * 0.24;
    const light = top + height * 0.3;
    const sky = `tvm-sky-${turn}`;
    const box = el('span', 'hangs');
    box.setAttribute('aria-hidden', 'true');
    box.innerHTML = `<svg viewBox="${isUpright(now) ? '-20 -33 40 66' : '-33 -20 66 40'}">
        <defs>
            <linearGradient id="${sky}" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stop-color="#23184f"/><stop offset=".5" stop-color="#a23a6b"/><stop offset="1" stop-color="#ffb35c"/>
            </linearGradient>
            <clipPath id="${sky}-edge"><rect x="-28" y="-16" width="56" height="32" rx="1.2"/></clipPath>
        </defs>
        <g transform="rotate(${-now})">
            <rect x="-30" y="-18" width="60" height="36" rx="2.6" class="edge"/>
            <g clip-path="url(#${sky}-edge)"><g transform="rotate(${turn})">
                <rect x="${left}" y="${top}" width="${width}" height="${height}" fill="url(#${sky})"/>
                <circle cx="${left + width * 0.27}" cy="${ground - 2}" r="6" fill="#ffe2a8"/>
                <path d="M${width * 0.2} ${light}L${left} ${light - 6}V${light + 5}z" fill="#fff3cf" opacity=".42"/>
                <path d="M${left} ${ground + 2}Q${left / 3} ${ground - 5} ${width * 0.1} ${ground + 1}T${-left} ${ground - 2}V${-top}H${left}z" fill="#1b1030"/>
                <path d="M${width * 0.2 - 1.9} ${light + 2}h3.8l1.5 ${ground - light}h-6.8z" fill="#f8ecd8"/>
                <path d="M${width * 0.2 - 2.4} ${light + 2}v-3.4l2.4-2.6 2.4 2.6v3.4z" fill="#ff6a3d"/>
            </g></g>
        </g>
    </svg>`;
    return box;
};

const QUARTER = 15;
const DAY = 24 * 60;
const clockTime = {
    type: 'range',
    min: 0,
    max: DAY - QUARTER,
    step: QUARTER,
    round: true, // After the last one the first again
    read: text => {
        const [hours, minutes] = String(text).split(':').map(Number);
        return (hours * 60 + minutes) % DAY || 0;
    },
    write: at => [at / 60, at % 60].map(one => String(Math.floor(one)).padStart(2, '0')).join(':'),
    when: v => v('displaySchedule.enabled'),
    // Days with other times are for the admin: here every day is the same
    along: { 'displaySchedule.days': {} },
};
clockTime.show = clockTime.write;
/** Not about how it looks, so it is not under Look in the admin but at the screen itself */
const TIMES = {
    id: 'times',
    group: 'screen',
    title: 'On and off times',
    summary: v =>
        v('displaySchedule.enabled')
            ? ['on', 'off'].map(key => clockTime.show(v(`displaySchedule.${key}`))).join(' to ')
            : 'Always on',
    fields: [
        {
            key: 'displaySchedule.enabled',
            label: 'By the clock',
            type: 'switch',
            def: false,
            help: 'Dark at night, and on again by itself. It counts as soon as this menu is closed.',
        },
        {
            ...clockTime,
            key: 'displaySchedule.on',
            label: 'On from',
            def: '08:00',
            help: 'The same every day. Other times on some days are in the admin.',
        },
        {
            ...clockTime,
            key: 'displaySchedule.off',
            label: 'Off at',
            def: '23:00',
            help: 'Earlier than “On from” is the next day. The same time: always on.',
        },
    ],
};

const FIELDS = [...allLookFields().map(one => one.field), ...TIMES.fields];
const optionsOf = field => {
    if (field.type === 'text-choice') return TEXTS.map(text => [text, text]);
    if (field.type === 'color') return COLORS;
    return (field.options || []).flatMap(one => (Array.isArray(one) ? [one] : one.options));
};

/** @type {any} */
let open = null; // What is on the screen while the menu is there

/** What the server says of this screen; stores what is chosen */
async function ask(choice = {}) {
    const me = window.PosterramaDevice?.getState?.();
    // Its address is on the list of screens that need no connection
    if (!me) return { error: 'without_connection' };
    if (!me.deviceId || !me.deviceSecret) return { error: 'not_connected' };
    try {
        const res = await fetch('/api/devices/own-look', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                deviceId: me.deviceId,
                deviceSecret: me.deviceSecret,
                ...choice,
            }),
        });
        const answer = await res.json().catch(() => ({}));
        if (res.ok) return answer;
        if (res.status === 401) return { error: 'not_connected' };
        return { error: res.status === 403 ? 'turned_off' : 'not_stored' };
    } catch (_) {
        return { error: 'no_answer' };
    }
}

const PROBLEMS = {
    not_connected: 'This screen is not in the list of screens yet. Connect it first.',
    without_connection:
        'The address of this screen is on the list “Screens that need no connection”, so it looks like the others.',
    turned_off: 'The owner of this Posterrama chooses how this screen looks.',
    not_stored: 'The server did not keep that. Try it once more.',
    no_answer: 'The server does not answer. Try it again in a moment.',
};

class Menu {
    constructor(place) {
        this.settings = clone(window.appConfig || {});
        this.group = place?.group || '';
        this.topic = place?.topic || ''; // The looks are a topic without a group
        this.at = place?.at ?? null;
        this.back = place?.back ?? null; // Where in the list the open part is
        this.many = ''; // The setting of which several can be chosen, while that list is open
        this.waiting = {};
        this.sending = {};
        this.saving = Promise.resolve();
        this.about = null;
        // Just turned: is it right?
        const isTried = window.PosterramaTurn?.chosen?.()?.until;
        this.until = isTried ? window.PosterramaTurn.ask(ANSWER_IN) : 0;
        if (this.until) Object.assign(this, { group: '', topic: 'turn', at: 0 });
        this.v = key => {
            const field = FIELDS.find(one => one.key === key);
            const stored = read(this.settings, key) ?? clone(field?.def);
            return field?.read ? field.read(stored, this.v) : stored;
        };

        this.title = el('h2', 'title');
        this.sub = el('p', 'sub');
        this.list = el('div', 'list');
        this.help = el('p', 'help');
        this.help.setAttribute('aria-live', 'polite');
        this.root = el(
            'section',
            'menu',
            el('header', 'head', this.title, this.sub),
            this.list,
            el('footer', 'foot', this.help)
        );
        this.root.setAttribute('role', 'dialog');
        this.root.setAttribute('aria-label', 'This screen');
        document.body.append(this.root);
        this.onKey = event => this.key(event);
        window.addEventListener('keydown', this.onKey, true);
        // A press beside the menu closes it
        this.onPress = event => {
            if (!this.root.contains(event.target)) this.close();
        };
        setTimeout(() => window.addEventListener('pointerdown', this.onPress, true));
        // The page starts again below an open menu, such as when the picture turns or another mode
        // is on its way: then it is there again on the next page
        this.onLeave = () => {
            this.remember();
            window.posterramaApp?.postMessage('menu:closed');
        };
        window.addEventListener('pagehide', this.onLeave);
        // Changed somewhere else, such as in the admin
        this.onSettings = () => this.follow();
        window.addEventListener('settingsUpdated', this.onSettings);
        // Back where somebody was needs what the server says first
        if (!place || this.until) this.draw();
        if (this.until) this.counting = setInterval(() => this.count(), 250);
        void this.root.offsetWidth; // It comes from there
        this.root.classList.add('is-here');
        this.stay();
        this.start();
    }

    async start() {
        this.about = await ask();
        if (open !== this) return;
        // The server was updated: the page starts again, and this menu is there again after it
        if (window.PosterramaCore?.followVersionNow?.(this.about.version)) return;
        // Turning the picture is between somebody and this screen: it needs no server
        if (this.about.error && this.topic !== 'turn')
            Object.assign(this, { group: '', topic: '', at: 0 });
        this.draw();
    }

    /** The settings of this screen changed while the menu is there: it shows them as they are now */
    async follow() {
        if (window.appConfig?.screenMenu?.enabled === false) return this.close();
        const now = clone(window.appConfig || {});
        // What was chosen here just now is still on its way to the server
        for (const [key, value] of Object.entries({ ...this.sending, ...this.waiting }))
            write(now, key, clone(value));
        if (same(now, this.settings)) return;
        this.settings = now;
        const wasOpen = this.about;
        this.redraw();
        const about = await ask();
        if (open !== this || about.error || this.about !== wasOpen) return;
        this.about = about;
        this.redraw();
    }

    /** What it shows can be another list now: somebody stays on the same row */
    redraw() {
        const nameOf = row => row?.dataset.key || row?.querySelector('.tvm-label')?.textContent;
        const name = nameOf(this.rows()[this.at]);
        const { group, topic } = this;
        this.draw();
        if (this.group !== group || this.topic !== topic) return this.focus(0, true);
        const at = this.rows().findIndex(row => nameOf(row) === name);
        if (at >= 0) this.focus(at, true);
    }

    /** Nobody touches it: the posters again */
    stay() {
        clearTimeout(this.idle);
        this.idle = setTimeout(() => this.close(), IDLE);
    }

    close() {
        if (open !== this) return;
        if (this.until) return this.turnBack();
        open = null;
        clearTimeout(this.idle);
        window.removeEventListener('keydown', this.onKey, true);
        window.removeEventListener('pointerdown', this.onPress, true);
        window.removeEventListener('pagehide', this.onLeave);
        window.removeEventListener('settingsUpdated', this.onSettings);
        this.save();
        if (this.times && !window.appConfig?.filmNight)
            window.applySettings?.({ displaySchedule: clone(this.settings.displaySchedule) });
        window.dispatchEvent(new window.Event('posterrama:menu-closed'));
        this.root.classList.remove('is-here');
        setTimeout(() => this.root.remove(), 400);
        window.posterramaApp?.postMessage('menu:closed');
    }

    // ----- What is in it -----

    get mode() {
        return modeOf(this.settings);
    }

    topics() {
        const fields = topic =>
            topic.fields.filter(
                field =>
                    // That has its own place, with drawings
                    !(this.canTurn && field.key === TURN) &&
                    KINDS.includes(field.type) &&
                    this.about?.keys?.includes(field.key) &&
                    (!field.comesFrom || this.optionsNow(field).length > 1) &&
                    (!field.needs || field.needsWhen || this.about.has?.[field.needs]) &&
                    (!field.when || field.when(this.v))
            );
        return [TIMES, ...TOPICS[this.mode]]
            .filter(topic => !topic.when || topic.when(this.v))
            .map(topic => {
                const isTurn = this.canTurn && topic.fields.some(field => field.key === TURN);
                return { ...topic, fields: fields(topic), ...(isTurn && { says: undefined }) };
            })
            .filter(topic => topic.fields.length);
    }

    /** The groups of the first list, each with its topics */
    groups() {
        const topics = this.topics();
        return GROUPS.map(([id, title]) => ({
            id,
            title,
            topics: topics.filter(topic => topic.group === id),
        })).filter(group => group.topics.length);
    }

    /** What can be chosen with these settings, from what the server has something to show for */
    optionsNow(field) {
        return optionsOf(field).filter(([id]) => {
            const needs = field.comesFrom?.[id];
            const isThere = !needs || this.about?.has?.[needs] || id === shownIn(field, this.v);
            return isThere && (!field.offers || field.offers(id, this.v));
        });
    }

    looks() {
        const isMusic = this.mode === 'wallart' && this.v('wallartMode.musicMode.enabled');
        const own = (this.mode === 'cinema' && read(this.settings, OWN_LOOKS)) || [];
        return [
            ...(LOOKS[isMusic ? 'music' : this.mode] || []),
            ...own.map(look => ({ label: look.name, set: settingsOf(look), isOwn: true })),
        ];
    }

    isLook(look) {
        // What this screen may not choose is not put either, so it does not count
        const isKnown = ([key]) => !this.about?.keys || this.about.keys.includes(key);
        return Object.entries(look.set)
            .filter(isKnown)
            .every(([key, value]) => same(this.v(key), value));
    }

    draw() {
        const group = this.groups().find(one => one.id === this.group);
        if (!group) this.group = '';
        const topic = group?.topics.find(one => one.id === this.topic);
        if (!topic && !['looks', 'turn'].includes(this.topic)) this.topic = '';
        const many = topic?.fields.find(field => field.key === this.many);
        if (!many) this.many = '';
        const rows = many
            ? this.drawMany(many)
            : this.topic === 'looks'
              ? this.drawLooks()
              : this.topic === 'turn'
                ? this.drawTurns()
                : topic
                  ? this.drawTopic(topic)
                  : group
                    ? group.topics.map(one =>
                          this.drawLine(one.title, one, () => this.go(group, one))
                      )
                    : this.drawHome();
        const title =
            many?.label ||
            topic?.title ||
            (this.until && 'Is this right?') ||
            { looks: 'Ready-made looks', turn: 'Turn the picture' }[this.topic] ||
            group?.title ||
            'This screen';
        // Which screen this is, or what this is a part of
        const above = many ? topic.title : topic ? group.title : '';
        this.root.classList.toggle('is-turn', this.topic === 'turn');
        this.title.textContent = title;
        this.sub.textContent = this.isIn ? (above === title ? '' : above) : this.about?.name || '';
        this.list.replaceChildren(...rows);
        const all = this.rows();
        const chosen = all.findIndex(row => row.matches('.tvm-turn.is-chosen'));
        this.at ??= this.isIn ? Math.max(0, chosen) : MODES.findIndex(([id]) => id === this.mode);
        this.focus(Math.min(this.at, all.length - 1), true);
    }

    rows() {
        return [...this.list.querySelectorAll('button')];
    }

    row(label, { value, chevron, onOk, onSide, help, name = 'row' }, ...inside) {
        const words = el('span', 'label', label);
        const node = el('button', name, words, value !== undefined && el('span', 'value', value));
        if (chevron) {
            node.append(el('span', 'chevron'));
            node.classList.add('tvm-opens');
        }
        node.append(...inside);
        node.type = 'button';
        node.tvm = { onOk, onSide, help };
        node.addEventListener('click', event => {
            event.stopPropagation();
            this.stay();
            this.focus(this.rows().indexOf(node));
            const { left, width } = node.getBoundingClientRect();
            // A finger on the left half goes back a step
            if (onSide && !onOk) onSide(event.detail && event.clientX < left + width / 2 ? -1 : 1);
            else onOk?.();
        });
        return node;
    }

    drawHome() {
        const problem = PROBLEMS[this.about?.error];
        if (problem) {
            const connect = window.PosterramaDevice?.showSetup;
            return [
                el('p', 'note', problem),
                this.about.error === 'not_connected' &&
                    connect &&
                    this.row('Connect this screen', {
                        chevron: true,
                        onOk: () => {
                            this.close();
                            connect();
                        },
                    }),
                this.about.error !== 'turned_off' && this.drawTurnLine(),
                this.drawApp(),
                this.row('Back to the posters', { onOk: () => this.close() }),
            ].filter(Boolean);
        }
        const modes = el(
            'div',
            'modes',
            ...MODES.map(([id, name, help]) => {
                const node = this.row(name, { name: 'mode', help, onOk: () => this.choose(id) });
                node.prepend(drawing(ICONS[id]));
                node.classList.toggle('is-chosen', id === this.mode);
                node.setAttribute('aria-pressed', String(id === this.mode));
                return node;
            })
        );
        if (!this.about) return [modes];
        const chosen = this.looks().find(look => this.isLook(look));
        return [
            window.appConfig?.filmNight &&
                el('p', 'note', 'Film night is on. What you choose here shows when it is over.'),
            modes,
            this.drawTurnLine(),
            this.row('Ready-made looks', {
                value: chosen?.label || '',
                chevron: true,
                help: 'Everything at once, as a start',
                onOk: () => this.go(null, { id: 'looks' }),
            }),
            ...this.groups().map(group =>
                // With one topic in it there is nothing to choose in between
                group.topics.length > 1
                    ? this.drawLine(group.title, group, () => this.go(group))
                    : this.drawLine(group.title, group.topics[0], () =>
                          this.go(group, group.topics[0])
                      )
            ),
            this.about.own && this.drawReset(),
            this.drawApp(),
            this.row('Back to the posters', { onOk: () => this.close() }),
        ].filter(Boolean);
    }

    /** Below the first list: where this is */
    get isIn() {
        return !!(this.group || this.topic);
    }

    go(group, topic, at = 0) {
        if (!this.isIn) this.back = this.at;
        this.group = group?.id || '';
        this.topic = topic?.id || '';
        this.at = at;
        this.draw();
    }

    /** A line that opens a group or a topic */
    drawLine(title, what, onOk) {
        const help = what.topics
            ? what.topics.map(topic => topic.title).join(', ')
            : what.help || '';
        return this.row(title, { value: this.summary(what), chevron: true, help, onOk });
    }

    /** In a long topic there are names between the settings */
    drawTopic(topic) {
        let part;
        return topic.fields.flatMap(field => {
            const isNew = field.part && field.part !== part;
            part = field.part || part;
            return [isNew && el('h3', 'part', field.part), this.drawField(field)].filter(Boolean);
        });
    }

    /** In the TV app: the choices of the app itself */
    drawApp() {
        const app = window.posterramaApp;
        return (
            app &&
            this.row('Server and TV app', {
                chevron: true,
                help: 'Another server, stay on, start with the TV, use as screensaver',
                onOk: () => app.postMessage('app:menu'),
            })
        );
    }

    // ----- A TV that hangs upright, or upside down (turn.js) -----

    get canTurn() {
        return !!window.PosterramaTurn?.tryOut;
    }

    drawTurnLine() {
        if (!this.canTurn) return null;
        const now = TURNS.find(([turn]) => turn === window.PosterramaTurn.now);
        return this.row('Turn the picture', {
            value: now[1],
            chevron: true,
            help: 'For a TV that hangs upright, like a film poster',
            onOk: () => this.go(null, { id: 'turn' }, null),
        });
    }

    drawTurns() {
        if (this.until) return this.drawQuestion();
        const { now } = window.PosterramaTurn;
        const turns = TURNS.map(([turn, name]) => {
            const node = this.row(name, {
                name: 'turn',
                onOk: () => this.turnTo(turn),
            });
            node.prepend(hanging(turn, now));
            node.classList.toggle('is-chosen', turn === now);
            node.setAttribute('aria-pressed', String(turn === now));
            return node;
        });
        return [
            el('p', 'note', 'Which one do you see the right way up?'),
            el('div', 'turns', ...turns),
        ];
    }

    async turnTo(turn) {
        if (turn === window.PosterramaTurn.now) return this.goBack();
        await this.save();
        if (window.PosterramaTurn.tryOut(turn)) return;
        this.tell('This screen cannot remember that. Turn it in the admin, at Screens.');
    }

    drawQuestion() {
        this.left = el('p', 'note');
        this.count();
        return [
            this.left,
            this.row('Yes, keep it like this', { onOk: () => this.keepTurn() }),
            this.row('No, turn it back', { onOk: () => this.turnBack() }),
        ];
    }

    count() {
        const left = Math.max(0, Math.ceil((this.until - Date.now()) / 1000));
        const text = `Without an answer it turns back in ${left} ${left === 1 ? 'second' : 'seconds'}.`;
        if (this.left && this.left.textContent !== text) this.left.textContent = text;
    }

    keepTurn() {
        clearInterval(this.counting);
        this.until = 0;
        window.PosterramaTurn.confirm();
        window.PosterramaCore?.handOverTurn?.();
        this.close();
    }

    /** The page starts again, and then the drawings are there again (see onLeave) */
    turnBack() {
        clearInterval(this.counting);
        this.until = 0;
        window.PosterramaTurn.undo();
    }

    drawReset() {
        const node = this.row('Look like the other screens', {
            help: 'Forgets everything that was chosen for this screen only',
            onOk: async () => {
                if (!node.classList.contains('is-asking')) {
                    node.classList.add('is-asking');
                    node.firstElementChild.textContent = 'Press OK again to forget it';
                    return;
                }
                const answer = await this.send({ reset: true });
                if (answer.error) return;
                this.remember();
                // Which mode the others have, the server knows. Not by way of the start page, which
                // is for a computer and stays on a TV for a while.
                const { PosterramaCore: core } = window;
                const config = await core.fetchConfig().catch(() => null);
                core.navigateToMode(core.getActiveMode(config || this.settings));
            },
        });
        return node;
    }

    drawLooks() {
        return this.looks().map(look => {
            const node = this.row(look.label, {
                name: 'row',
                onOk: () => {
                    this.put(look.set);
                    this.draw();
                },
            });
            node.classList.toggle('is-chosen', this.isLook(look));
            return node;
        });
    }

    /** What a topic or a group is now, in a few words */
    summary(what) {
        if (what.id === 'extras') {
            const on = what.topics.filter(topic => isOn(topic, this.v));
            return on.map(topic => topic.title).join(', ') || 'Off';
        }
        const topic = what.topics?.[0] || what;
        if (topic.summary) return topic.summary(this.v);
        const on = isOn(topic, this.v);
        if (on === false) return 'Off';
        if (topic.says) return topic.says(this.v);
        return on ? 'On' : this.words(topic.fields[0]);
    }

    words(field, value = shownIn(field, this.v)) {
        if (field.type === 'switch') return value ? 'On' : 'Off';
        if (field.type === 'range') return field.show ? field.show(value) : String(value);
        if (field.type === 'multi') return `${value.length} of ${optionsOf(field).length}`;
        const known = optionsOf(field).find(([id]) => same(id, value));
        return known?.[1] ?? (field.type === 'color' ? 'My own' : String(value ?? ''));
    }

    /** Several can be chosen: each has a switch */
    drawMany(field) {
        return optionsOf(field).map(([id, label]) => {
            const chosen = this.v(field.key);
            const isOn = chosen.includes(id);
            const turn = () => {
                const next = isOn ? chosen.filter(one => one !== id) : [...chosen, id];
                if (!next.length) return this.tell('One of them stays chosen.');
                this.put({ [field.key]: next });
                if (!isOn) this.demo(field, id);
                this.draw();
            };
            const node = this.row(label, { value: '', onOk: turn, onSide: turn });
            node.dataset.kind = 'switch';
            node.setAttribute('role', 'switch');
            node.setAttribute('aria-checked', String(isOn));
            node.querySelector('.tvm-value').replaceWith(el('span', 'switch', el('i')));
            return node;
        });
    }

    /** How the next poster comes is not to be seen yet, so an example of it */
    demo(field, value) {
        const effects = 'cinema.poster.cinematicTransitions.';
        const isEffect = field.key.startsWith(effects) || field.key === EFFECT_TIME;
        if (!isEffect) return;
        const one = this.v(`${effects}selectionMode`) === 'single';
        const list = this.v(`${effects}enabledTransitions`) || [];
        const known = optionsOf(FIELDS.find(({ key }) => key === `${effects}singleTransition`));
        const effect = known.some(([id]) => id === value)
            ? value
            : one
              ? this.v(`${effects}singleTransition`)
              : list[0];
        if (effect)
            window.postMessage(
                { type: 'CINEMA_PREVIEW_TRANSITION', transition: effect },
                location.origin
            );
    }

    drawField(field) {
        const value = shownIn(field, this.v);
        if (field.type === 'multi') {
            const row = this.row(field.label, {
                value: this.words(field, value),
                chevron: true,
                help: field.help,
                onOk: () => {
                    this.many = field.key;
                    this.manyAt = this.at;
                    this.at = 0;
                    this.draw();
                },
            });
            row.dataset.key = field.key;
            return row;
        }
        const node = this.row(field.label, {
            value: this.words(field, value),
            help: field.help,
            onOk: field.type === 'switch' ? () => this.step(field, 1) : null,
            onSide: (way, held) => this.step(field, way, held),
        });
        node.dataset.kind = field.type;
        node.dataset.key = field.key;
        const last = node.querySelector('.tvm-value');
        if (field.type === 'switch') {
            node.setAttribute('role', 'switch');
            node.setAttribute('aria-checked', String(!!value));
            last.replaceWith(el('span', 'switch', el('i')));
        }
        if (field.type === 'color') {
            const dot = el('i', 'dot');
            dot.style.background = value;
            last.prepend(dot);
        }
        if (field.type === 'range') {
            const bar = el('span', 'bar', el('i'));
            const part = (value - field.min) / (field.max - field.min);
            bar.style.setProperty('--part', Math.min(1, Math.max(0, part)).toFixed(3));
            node.append(bar);
        }
        return node;
    }

    /** One step to the left or the right; longer steps while the button is held down */
    step(field, way, held = 0) {
        const now = shownIn(field, this.v);
        let next;
        if (field.type === 'switch') next = !now;
        else if (field.type === 'range') {
            const size = field.step || 1;
            const far = held > 24 ? 10 : held > 8 ? 4 : 1;
            const most = Math.max(size, (field.max - field.min) / 20);
            const by = Math.min(far * size, Math.ceil(most / size) * size);
            const exact = Math.min(field.max, Math.max(field.min, Number(now) + way * by));
            next = Number(exact.toFixed(3));
            if (field.round && next === now) next = way > 0 ? field.min : field.max;
        } else {
            const options = this.optionsNow(field);
            const at = options.findIndex(([id]) => same(id, now));
            next = options.at(at < 0 && way < 0 ? -1 : (at + way) % options.length)[0];
        }
        if (same(next, now)) return;
        const set = keptFor(field, next);
        const put = set[field.key];
        for (const to of field.copies || []) set[to] = field.copyAs ? field.copyAs(put, to) : put;
        if (field.clears && next) set[field.clears] = false;
        Object.assign(set, (next && field.starts?.(this.v)) || {}, field.along);
        this.put(set);
        this.demo(field, next);
        this.draw();
    }

    // ----- What is chosen -----

    /** Shows it, and has the server keep it */
    put(set) {
        const allowed = Object.entries(set).filter(([key]) => this.about?.keys?.includes(key));
        const patch = {};
        for (const [key, value] of allowed) {
            write(this.settings, key, clone(value));
            write(patch, key, clone(value));
            this.waiting[key] = value;
        }
        // Dark would be the end of choosing: the times count when the menu is closed
        this.times = patch.displaySchedule || this.times;
        delete patch.displaySchedule;
        // The turned picture is another page: that comes when the server knows it
        if (!('displayRotation' in patch) && !window.appConfig?.filmNight)
            window.applySettings?.(patch);
        clearTimeout(this.saveTimer);
        this.saveTimer = setTimeout(() => this.save(), SAVE_AFTER);
    }

    save() {
        clearTimeout(this.saveTimer);
        const set = this.waiting;
        this.waiting = {};
        return Object.keys(set).length ? this.send({ set }) : this.saving;
    }

    send(choice) {
        this.saving = this.saving.then(async () => {
            this.sending = choice.set || {};
            const answer = await ask(choice);
            this.sending = {};
            if (answer.error) this.tell(PROBLEMS[answer.error]);
            else {
                this.about = answer;
                // Pressed on already: the last one is what counts, and it is on its way
                const isLast = !('displayRotation' in this.waiting);
                if (choice.set && 'displayRotation' in choice.set && isLast) {
                    this.remember();
                    window.PosterramaTurn?.follow(this.settings);
                }
            }
            return answer;
        });
        return this.saving;
    }

    async choose(mode) {
        if (mode === this.mode) return this.close();
        await this.save();
        const answer = await this.send({ mode });
        if (answer.error) return;
        this.settings.cinemaMode = mode === 'cinema';
        write(this.settings, 'wallartMode.enabled', mode === 'wallart');
        this.at = MODES.findIndex(([id]) => id === mode);
        this.remember();
        if (window.appConfig?.filmNight) return this.draw();
        window.PosterramaCore?.navigateToMode?.(mode);
    }

    remember() {
        try {
            const { group, topic, at, back } = this;
            const place = { group, topic, at, back, time: Date.now() };
            sessionStorage.setItem(PLACE, JSON.stringify(place));
        } catch (_) {
            /* Then the menu does not come back by itself */
        }
    }

    // ----- The remote control -----

    focus(at, isNew) {
        const rows = this.rows();
        const node = rows[at];
        if (!node) return;
        if (!isNew && at !== this.at) this.unask();
        this.at = at;
        rows.forEach(one => one.classList.toggle('is-on', one === node));
        node.focus({ preventScroll: true });
        // Always with something of the list above and below it
        const { offsetTop: top, offsetHeight: height } = node;
        const middle = top - this.list.offsetTop + height / 2 - this.list.clientHeight / 2;
        this.list.scrollTo({ top: middle, behavior: isNew ? 'instant' : 'smooth' });
        this.tell(node.tvm.help || '');
    }

    unask() {
        const asking = this.list.querySelector('.is-asking');
        if (!asking) return;
        asking.classList.remove('is-asking');
        asking.firstElementChild.textContent = 'Look like the other screens';
    }

    tell(text) {
        this.help.textContent = text;
    }

    key(event) {
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        const rows = this.rows();
        const node = rows[this.at];
        const modes = rows.filter(one => one.classList.contains('tvm-mode')).length;
        const isMode = this.at < modes;
        // Two by two
        const isTurn = node?.classList.contains('tvm-turn');
        const side = way => {
            if (isTurn) this.focus(way > 0 ? this.at | 1 : this.at & ~1);
            else if (isMode) this.focus(Math.min(modes - 1, Math.max(0, this.at + way)));
            else if (node?.tvm.onSide) node.tvm.onSide(way, (this.held = (this.held || 0) + 1));
            else if (way > 0 && !event.repeat && node?.classList.contains('tvm-opens'))
                node.tvm.onOk();
            else if (way < 0 && this.isIn) this.goBack();
        };
        const actions = {
            ArrowUp: () => {
                if (isMode) return;
                if (isTurn) return this.focus(this.at > 1 ? this.at - 2 : this.at);
                // From the first row to the mode that is on
                const chosen = rows.findIndex(one => one.classList.contains('is-chosen'));
                this.focus(
                    this.at === modes && modes ? Math.max(0, chosen) : Math.max(0, this.at - 1)
                );
            },
            ArrowDown: () =>
                isTurn
                    ? this.focus(this.at < 2 ? this.at + 2 : this.at)
                    : this.focus(isMode ? modes : Math.min(rows.length - 1, this.at + 1)),
            ArrowLeft: () => side(-1),
            ArrowRight: () => side(1),
            Enter: () => {
                if (event.repeat) return;
                if (node?.tvm.onOk) node.tvm.onOk();
                else node?.tvm.onSide?.(1);
            },
            Escape: () => this.goBack(),
        };
        actions[' '] = actions.Enter;
        actions.Backspace = actions.BrowserBack = actions.GoBack = actions.Escape;
        actions.m = actions.M = actions.ContextMenu = () => event.repeat || this.close();
        const action = actions[event.key];
        if (!event.repeat) this.held = 0;
        if (event.key === 'Tab') event.preventDefault();
        // Nothing for the page underneath, where these keys pause and skip
        event.stopImmediatePropagation();
        if (!action) return;
        event.preventDefault();
        this.stay();
        action();
    }

    /** One level up. False when that closed the menu. */
    goBack() {
        this.stay();
        if (this.until) {
            this.turnBack();
            return true;
        }
        if (!this.isIn) {
            this.close();
            return false;
        }
        if (this.many) {
            this.many = '';
            this.at = this.manyAt;
            this.draw();
            return true;
        }
        const topics = this.groups().find(one => one.id === this.group)?.topics || [];
        const at = topics.findIndex(one => one.id === this.topic);
        // Not to a group with only this in it
        if (at >= 0 && topics.length > 1) this.at = at;
        else {
            this.group = '';
            this.at = this.back;
        }
        this.topic = '';
        this.draw();
        return true;
    }
}

/** Another mode or a turned picture loads another page: then the menu is there again */
export function placeToReturn() {
    try {
        const place = JSON.parse(sessionStorage.getItem(PLACE) || 'null');
        sessionStorage.removeItem(PLACE);
        return place && Date.now() - place.time < 60 * 1000 ? place : null;
    } catch (_) {
        return null;
    }
}

const style = () =>
    new Promise(resolve => {
        if (document.querySelector('link[href^="/screen-menu.css"]')) return resolve();
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = '/screen-menu.css';
        link.onload = link.onerror = () => resolve();
        document.head.append(link);
    });

export async function show(place = null) {
    if (open) return;
    await style();
    if (open) return;
    open = new Menu(place);
    window.posterramaApp?.postMessage('menu:open');
}
export const isOpen = () => !!open;
export const back = () => !!open?.goBack();
export const hide = () => open?.close();
