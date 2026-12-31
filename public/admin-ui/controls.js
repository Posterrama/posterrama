// The controls that a browser would draw in a style of its own: lists, colours, sliders, numbers, times.
import { h, icon, button, uid, place, debounce } from './ui.js';

/* ---- A panel that opens at a control ---- */

/** Opens and closes `panel` at `anchor`; draw() fills it each time, so nothing is made for nothing */
function opener(anchor, panel, { draw, wide } = {}) {
    let closedAt = 0;
    const isOpen = () => panel.isConnected && panel.matches(':popover-open');
    panel.setAttribute('popover', 'auto');
    panel.addEventListener('beforetoggle', event => {
        const open = event.newState === 'open';
        anchor.setAttribute('aria-expanded', String(open));
        if (!open) closedAt = Date.now();
    });
    panel.addEventListener('toggle', event => {
        if (event.newState === 'closed') panel.remove();
    });
    anchor.setAttribute('aria-expanded', 'false');
    const open = () => {
        if (isOpen()) return;
        draw?.();
        // Inside the dialog, or the rest of the page would keep it from being used
        (anchor.closest('dialog') || document.body).append(panel);
        if (wide) panel.style.minWidth = `${anchor.getBoundingClientRect().width}px`;
        panel.showPopover();
        place(panel, anchor, { start: true });
    };
    return {
        isOpen,
        open,
        close: () => isOpen() && panel.hidePopover(),
        // A press on the control itself closes the panel before the click arrives
        press: () => (isOpen() ? panel.hidePopover() : Date.now() - closedAt > 250 && open()),
        place: () => place(panel, anchor, { start: true }),
    };
}

/* ---- Lists ---- */

const LONG = 25;

/** select([[value, text], {group, options}], value, onChange) */
export function select(options, value, onChange, props = {}) {
    const all = options.flatMap(option =>
        option.group
            ? option.options.map(([id, text]) => ({ id, text: String(text), group: option.group }))
            : { id: option[0], text: String(option[1]) }
    );
    const same = (a, b) => String(a ?? '') === String(b ?? '');
    const long = all.length > LONG;
    let isOffered = () => true;
    let now;
    let shown = [];
    let at = -1;
    const panel = h('div', { class: 'menu list' });
    const box = h('div', { role: 'listbox', id: uid('list'), 'aria-label': props['aria-label'] });
    const text = h('span');
    const node = h(
        'button',
        {
            type: 'button',
            class: 'select',
            role: 'combobox',
            'aria-haspopup': 'listbox',
            'aria-controls': box.id,
            ...props,
        },
        text
    );
    const search = !long
        ? null
        : h('input', {
              class: 'input',
              type: 'search',
              placeholder: 'Search',
              'aria-label': 'Search in this list',
              'aria-controls': box.id,
              autocomplete: 'off',
              onInput: () => {
                  draw(search.value.trim().toLowerCase());
                  panelAt.place();
                  mark(shown.length ? 0 : -1);
              },
          });
    if (search) panel.append(search);
    panel.append(box);
    const chosen = () => all.find(one => same(one.id, now));

    function draw(query = '') {
        // Someone types "new york", the list says "America/New_York"
        const plain = value => value.toLowerCase().replace(/[_/]/g, ' ');
        shown = all.filter(
            one =>
                (isOffered(one.id) || same(one.id, now)) && plain(one.text).includes(plain(query))
        );
        let group;
        box.replaceChildren(
            ...shown.flatMap((one, i) => {
                const line = h(
                    'div',
                    {
                        role: 'option',
                        id: `${box.id}-${i}`,
                        'aria-selected': String(same(one.id, now)),
                        onClick: () => pick(i),
                        onPointermove: () => at !== i && mark(i, false),
                    },
                    h('span', {}, one.text),
                    same(one.id, now) && icon('check')
                );
                if (one.group === group) return [line];
                group = one.group;
                return group ? [h('div', { class: 'label' }, group), line] : [line];
            })
        );
        if (!shown.length) box.append(h('div', { class: 'label' }, 'Nothing found'));
    }

    function mark(i, scroll = true) {
        const lines = box.querySelectorAll('[role=option]');
        lines[at]?.classList.remove('at');
        at = i;
        lines[at]?.classList.add('at');
        const focus = search || node;
        if (lines[at]) focus.setAttribute('aria-activedescendant', lines[at].id);
        else focus.removeAttribute('aria-activedescendant');
        if (scroll) lines[at]?.scrollIntoView({ block: 'nearest' });
    }

    const panelAt = opener(node, panel, {
        wide: true,
        draw: () => {
            if (search) search.value = '';
            draw();
        },
    });
    const open = () => {
        panelAt.open();
        mark(shown.findIndex(one => same(one.id, now)));
        search?.focus();
    };
    const shut = () => {
        panelAt.close();
        node.removeAttribute('aria-activedescendant');
        if (search) node.focus();
    };

    function pick(i) {
        const one = shown[i];
        shut();
        if (!one || same(one.id, now)) return;
        node.set(one.id);
        onChange(one.id);
    }

    // Typing the first letters goes to that line
    let typed = '';
    const forget = debounce(() => (typed = ''), 700);
    const jump = letter => {
        typed += letter.toLowerCase();
        forget();
        const starts = shown.findIndex(one => one.text.toLowerCase().startsWith(typed));
        const i =
            starts >= 0 ? starts : shown.findIndex(one => one.text.toLowerCase().includes(typed));
        if (i >= 0) mark(i);
    };

    const keys = event => {
        const { key } = event;
        if (event.ctrlKey || event.metaKey) return;
        const letter = key.length === 1 && key !== ' ';
        if (!panelAt.isOpen()) {
            if (!['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(key) && !letter) return;
            event.preventDefault();
            open();
            if (letter && search) {
                search.value = key;
                search.dispatchEvent(new Event('input'));
            } else if (letter) jump(key);
            return;
        }
        const last = shown.length - 1;
        const to = {
            ArrowDown: Math.min(last, at + 1),
            ArrowUp: Math.max(0, at - 1),
            PageDown: Math.min(last, at + 8),
            PageUp: Math.max(0, at - 8),
            ...(search ? {} : { Home: 0, End: last }),
        }[key];
        if (to !== undefined) {
            event.preventDefault();
            mark(to);
        } else if (key === 'Enter' || (key === ' ' && !search)) {
            event.preventDefault();
            pick(at);
        } else if (key === 'Tab') shut();
        else if (letter && !search) jump(key);
    };
    node.addEventListener('keydown', keys);
    search?.addEventListener('keydown', keys);
    node.addEventListener('click', event => {
        // The keys are handled above; this is the press of a mouse or a finger
        if (!event.detail && event.isTrusted) return;
        if (panelAt.isOpen()) return shut();
        panelAt.press();
        if (!panelAt.isOpen()) return;
        mark(shown.findIndex(one => same(one.id, now)));
        search?.focus();
    });
    node.set = next => {
        // A stored value that is not offered stays visible, or the next save would change it
        if (next !== undefined && next !== null && !all.some(one => same(one.id, next)))
            all.push({ id: next, text: String(next) });
        now = next;
        text.textContent = chosen()?.text ?? '';
    };
    node.get = () => now;
    /** Leaves out what cannot be chosen now: (id) => boolean */
    node.limit = test => (isOffered = test);
    node.set(value);
    return node;
}

/* ---- Sliders ---- */

export function range({ value, ...props }) {
    const node = h('input', { class: 'range', ...props, type: 'range', value });
    const paint = () => {
        const min = Number(node.min || 0);
        const max = Number(node.max || 100);
        node.style.setProperty('--at', String((node.value - min) / (max - min || 1)));
    };
    node.addEventListener('input', paint);
    node.set = next => {
        node.value = next;
        paint();
    };
    node.set(value);
    return node;
}

/* ---- Numbers ---- */

/** Puts a minus and a plus around an input for numbers */
export function stepper(input, label) {
    const step = by => {
        if (by > 0) input.stepUp();
        else input.stepDown();
        input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const press = (name, sign, by) =>
        h(
            'button',
            {
                type: 'button',
                tabindex: '-1',
                'aria-label': `${name}: ${label}`,
                onClick: () => step(by),
            },
            sign
        );
    const node = h(
        'div',
        { class: 'stepper' },
        press('Less', '−', -1),
        input,
        press('More', '+', 1)
    );
    node.input = input;
    node.set = next => input.set(next);
    Object.defineProperty(node, 'disabled', {
        get: () => input.disabled,
        set: off => {
            for (const part of node.children) part.disabled = off;
        },
    });
    return node;
}

/* ---- Times ---- */

const two = n => String(n).padStart(2, '0');

/** Hours and minutes, as "02:30" */
export function time(value, onChange, label) {
    let [hour, minute] = ['00', '00'];
    const tell = () => onChange(`${hour}:${minute}`);
    const list = (count, by) => Array.from({ length: count }, (_, i) => [two(i * by), two(i * by)]);
    const hours = select(list(24, 1), hour, next => ((hour = next), tell()), {
        'aria-label': `${label}: hour`,
    });
    const minutes = select(list(12, 5), minute, next => ((minute = next), tell()), {
        'aria-label': `${label}: minutes`,
    });
    const node = h(
        'div',
        { class: 'time' },
        hours,
        h('b', { 'aria-hidden': 'true' }, ':'),
        minutes
    );
    node.set = next => {
        const parts = /^(\d{1,2}):(\d{2})/.exec(next || '');
        if (parts) [hour, minute] = [two(parts[1]), parts[2]];
        hours.set(hour);
        minutes.set(minute);
    };
    node.set(value);
    return node;
}

/* ---- Colours ---- */

const PALETTE = [
    ['#ffffff', 'White'],
    ['#c0c0c0', 'Silver'],
    ['#000000', 'Black'],
    ['#ffc95c', 'Gold'],
    ['#e8432a', 'Red'],
    ['#ff4fa3', 'Pink'],
    ['#8b6cff', 'Violet'],
    ['#3f8cff', 'Blue'],
    ['#2fb8ad', 'Teal'],
    ['#5fc46a', 'Green'],
];

/** Hue 0-360, strength and brightness 0-1, to #rrggbb */
export function toHex(hue, strength, light) {
    const part = n => {
        const k = (n + hue / 60) % 6;
        const value = light * (1 - strength * Math.max(0, Math.min(k, 4 - k, 1)));
        return Math.round(value * 255)
            .toString(16)
            .padStart(2, '0');
    };
    return `#${part(5)}${part(3)}${part(1)}`;
}

export function fromHex(hex) {
    const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
    const max = Math.max(r, g, b);
    const span = max - Math.min(r, g, b);
    let hue = 0;
    if (span) {
        if (max === r) hue = ((g - b) / span + 6) % 6;
        else if (max === g) hue = (b - r) / span + 2;
        else hue = (r - g) / span + 4;
    }
    return [hue * 60, max ? span / max : 0, max];
}

const asHex = text => {
    const short = /^#?([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(text.trim());
    if (short)
        return `#${short
            .slice(1)
            .map(c => c + c)
            .join('')}`.toLowerCase();
    const full = /^#?([0-9a-f]{6})$/i.exec(text.trim());
    return full && `#${full[1].toLowerCase()}`;
};

export function colour(value, onChange, label) {
    let hex;
    let hue = 0;
    let strength = 0;
    let light = 1;
    const code = h('span', { class: 'mono' });
    const dot = h('i');
    const own = h(
        'button',
        { type: 'button', class: 'select own-colour', 'aria-haspopup': 'dialog' },
        dot,
        code
    );
    const knob = h('i');
    const area = h(
        'div',
        {
            class: 'area',
            tabindex: '0',
            role: 'slider',
            'aria-label': 'Strength and brightness. Use the arrow keys.',
            'aria-valuemin': '0',
            'aria-valuemax': '100',
        },
        knob
    );
    const hues = range({
        class: 'range hue',
        min: 0,
        max: 360,
        value: 0,
        'aria-label': 'Colour',
        onInput: () => {
            hue = Number(hues.value);
            mixed();
        },
    });
    const typed = h('input', {
        class: 'input mono',
        maxlength: 7,
        spellcheck: 'false',
        autocomplete: 'off',
        'aria-label': 'Colour code',
        onInput: () => {
            const next = asHex(typed.value);
            typed.setAttribute('aria-invalid', String(!next));
            if (next && typed.value.trim().length >= 6) apply(next, true);
        },
        onChange: () => {
            const next = asHex(typed.value);
            if (next) apply(next);
            else show();
        },
    });
    const pipette =
        window.EyeDropper &&
        button('Pick a colour from the screen', {
            square: true,
            icon: 'pipette',
            onClick: async () => {
                const got = await new window.EyeDropper().open().catch(() => null);
                if (got) apply(asHex(got.sRGBHex) || hex);
            },
        });
    const panel = h(
        'div',
        { class: 'menu picker', role: 'dialog', 'aria-label': `${label}: any colour` },
        area,
        hues,
        h('div', { class: 'with-button' }, typed, pipette)
    );
    const at = opener(own, panel);
    own.addEventListener('click', () => at.press());

    const drag = event => {
        const box = area.getBoundingClientRect();
        const inside = part => Math.min(1, Math.max(0, part));
        strength = inside((event.clientX - box.left) / box.width);
        light = 1 - inside((event.clientY - box.top) / box.height);
        mixed();
    };
    area.addEventListener('pointerdown', event => {
        area.setPointerCapture(event.pointerId);
        drag(event);
    });
    area.addEventListener('pointermove', event => {
        if (area.hasPointerCapture(event.pointerId)) drag(event);
    });
    area.addEventListener('keydown', event => {
        const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[
            event.key
        ];
        if (!by) return;
        event.preventDefault();
        const size = event.shiftKey ? 0.1 : 0.02;
        strength = Math.min(1, Math.max(0, strength + by[0] * size));
        light = Math.min(1, Math.max(0, light + by[1] * size));
        mixed();
    });

    const swatches = PALETTE.map(([one, name]) =>
        h('button', {
            type: 'button',
            value: one,
            title: name,
            'aria-label': name,
            style: { background: one },
            onClick: () => apply(one),
        })
    );
    const node = h('div', { class: 'swatches', role: 'group', 'aria-label': label }, swatches, own);

    function show(typing) {
        code.textContent = hex;
        dot.style.background = hex;
        own.setAttribute('aria-label', `Any colour, now ${hex}`);
        area.style.setProperty('--hue', String(hue));
        area.setAttribute('aria-valuenow', String(Math.round(light * 100)));
        area.setAttribute(
            'aria-valuetext',
            `Strength ${Math.round(strength * 100)}%, brightness ${Math.round(light * 100)}%`
        );
        knob.style.left = `${strength * 100}%`;
        knob.style.top = `${(1 - light) * 100}%`;
        knob.style.background = hex;
        hues.set(hue);
        if (!typing) {
            typed.value = hex;
            typed.setAttribute('aria-invalid', 'false');
        }
        for (const item of swatches) item.setAttribute('aria-pressed', String(item.value === hex));
    }
    /** From the area or the slider: keep the hue, also when the colour itself is grey or black */
    function mixed() {
        hex = toHex(hue, strength, light);
        show();
        onChange(hex);
    }
    function take(next, typing) {
        if (next === hex) return typing || show();
        hex = next;
        const [a, b, c] = fromHex(hex);
        if (b && c) hue = a;
        strength = b;
        light = c;
        show(typing);
    }
    function apply(next, typing) {
        take(next, typing);
        onChange(next);
    }
    node.set = next => {
        const good = asHex(String(next || '')) || '#ffffff';
        if (good !== hex) take(good);
    };
    node.set(value);
    return node;
}
