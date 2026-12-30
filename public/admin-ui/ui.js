// Building blocks for every page: elements, messages, dialogs and menus.

const ICONS = {
    screens: 'M3 5h18v12H3zM9 21h6M12 17v4',
    look: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5',
    library: 'M4 4h5v16H4zM11 4h4v16h-4zM17.5 5l3.5 14.5',
    system: 'M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M18.7 5.3l-2.1 2.1M7.4 16.6l-2.1 2.1',
    bell: 'M6 17V11a6 6 0 0 1 12 0v6l1.5 1.5h-15zM10 21h4',
    help: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.8.4-1.1.9-1.1 1.8M12 16.8v.1',
    user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20.5c.8-4 3.8-6 7.5-6s6.7 2 7.5 6',
    close: 'M6 6l12 12M18 6L6 18',
    more: 'M5 12v.01M12 12v.01M19 12v.01',
    back: 'M15 5l-7 7 7 7',
    next: 'M9 5l7 7-7 7',
    up: 'M12 19V5M6 11l6-6 6 6',
    down: 'M12 5v14M6 13l6 6 6-6',
    left: 'M19 12H5M11 6l-6 6 6 6',
    right: 'M5 12h14M13 6l6 6-6 6',
    plus: 'M12 5v14M5 12h14',
    check: 'M5 12.5l4.5 4.5L19 7.5',
    play: 'M7 4.5v15l12-7.5z',
    pause: 'M8 5v14M16 5v14',
    skip: 'M6 5v14l10-7zM19 5v14',
    prev: 'M18 5v14L8 12zM5 5v14',
    power: 'M12 3v9M6.5 6.8a8 8 0 1 0 11 0',
    reload: 'M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6',
    edit: 'M4 20h4L19 9l-4-4L4 16z',
    trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10.5 11v5M13.5 11v5',
    copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
    open: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
    search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM16.2 16.2L21 21',
    upload: 'M12 16V4M7 9l5-5 5 5M4 16v4h16v-4',
    download: 'M12 4v12M7 11l5 5 5-5M4 16v4h16v-4',
    folder: 'M3 6h6l2 2h10v11H3z',
    seat: 'M7 13V6a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v7M4 10v7h16v-7M7 13h10M6 17v3M18 17v3',
    film: 'M4 4h16v16H4zM8 4v16M16 4v16M4 9h4M4 15h4M16 9h4M16 15h4',
    lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
    pin: 'M12 21s7-6.2 7-11.5a7 7 0 0 0-14 0C5 14.8 12 21 12 21zM12 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
    out: 'M10 4H4v16h6M15 8l4 4-4 4M19 12H9',
    list: 'M8 6h12M8 12h12M8 18h12M4 6v.01M4 12v.01M4 18v.01',
    gauge: 'M4 18a9 9 0 1 1 16 0M12 14l4-5',
    full: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
    undo: 'M9 7L4 12l5 5M4 12h10a6 6 0 0 1 6 6v1',
    remote: 'M8 2.5h8v19H8zM12 7v.01M12 12v.01M10.5 17h3',
    pipette: 'M4 20l1-4 8.5-8.5 3 3L8 19zM12 6l6 6M15 9l2.5-2.5a2.1 2.1 0 0 0-3-3L12 6',
    link: 'M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1',
};

/** Build an element. Props: class, on* handlers, dataset via data-*, booleans; children may nest. */
export function h(tag, props, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
        if (value === undefined || value === null || value === false) continue;
        if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value);
        else if (key === 'class') node.className = value;
        else if (key === 'style' && typeof value === 'object') {
            for (const [name, part] of Object.entries(value)) node.style.setProperty(name, part);
        } else if (key === 'title' && tag !== 'iframe') node.dataset.tip = value;
        else if (key === 'value' || key === 'checked' || key === 'selected') node[key] = value;
        else node.setAttribute(key, value === true ? '' : value);
    }
    append(node, children);
    return node;
}

function append(node, children) {
    for (const child of children.flat(Infinity)) {
        if (child === undefined || child === null || child === false || child === '') continue;
        node.append(child);
    }
}

export function fill(node, ...children) {
    const was = node.contains(document.activeElement) && document.activeElement;
    node.replaceChildren();
    append(node, children);
    // What had the focus is away now: the keyboard goes on in this page, not at the top of it all
    if (was && was !== node && document.activeElement === document.body) {
        const next = node.contains(was) ? was : node.closest('.main');
        next?.focus({ preventScroll: true });
    }
    return node;
}

export function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', ICONS[name] || ICONS.more);
    if (name === 'more') path.setAttribute('stroke-width', '3');
    svg.append(path);
    return svg;
}

/** The address of a poster at about this width. Without the picture it fails, instead of giving another. */
export const small = (url, width) => {
    if (!url?.includes('/image?')) return url;
    const sized = width && !/[?&]width=/.test(url) ? `${url}&width=${width}` : url;
    return /[?&]fallback=/.test(sized) ? sized : `${sized}&fallback=none`;
};

/** A picture, or what comes in its place when it cannot be loaded (nothing when that gives null) */
export function image(attributes, otherwise) {
    const node = h('img', { alt: '', ...attributes });
    // For the places where a picture may only show when all of it is there
    node.classList.add('wait');
    node.addEventListener('load', () => node.classList.remove('wait'), { once: true });
    node.addEventListener('error', () => node.replaceWith(...[otherwise?.()].filter(Boolean)), {
        once: true,
    });
    return node;
}

/**
 * The poster of a title. Without the picture its name is there, or a sign where that does not fit.
 * @param {{title: string, posterUrl?: string, thumbnailUrl?: string}} item
 * @param {number} [width] - About how wide it is shown
 * @param {object} [attributes]
 */
export const poster = (item, width, attributes = {}) =>
    image(
        {
            src: small(item.posterUrl || item.thumbnailUrl, width),
            alt: item.title,
            loading: 'lazy',
            decoding: 'async',
            ...attributes,
        },
        () => h('span', { class: 'poster none' }, width && width <= 160 ? icon('film') : item.title)
    );

let ids = 0;
export const uid = (name = 'f') => `${name}-${++ids}`;

export const plural = (n, one, many = `${one}s`) =>
    `${Number(n).toLocaleString('en-US')} ${n === 1 ? one : many}`;

export function ago(time) {
    const at = typeof time === 'number' ? time : Date.parse(time);
    if (!Number.isFinite(at) || at <= 0) return 'Never';
    const s = Math.max(0, Math.round((Date.now() - at) / 1000));
    if (s < 60) return 'Just now';
    if (s < 3600) return `${plural(Math.floor(s / 60), 'minute')} ago`;
    if (s < 86400) return `${plural(Math.floor(s / 3600), 'hour')} ago`;
    if (s < 86400 * 14) return `${plural(Math.floor(s / 86400), 'day')} ago`;
    return new Date(at).toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
    });
}

export function duration(seconds) {
    const s = Math.max(0, Math.round(Number(seconds) || 0));
    if (s < 60) return plural(s, 'second');
    if (s < 3600) return plural(Math.floor(s / 60), 'minute');
    if (s < 86400) return plural(Math.floor(s / 3600), 'hour');
    return plural(Math.floor(s / 86400), 'day');
}

export function bytes(n) {
    let value = Number(n) || 0;
    const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (value >= 1024 && i < units.length - 1) {
        value /= 1024;
        i++;
    }
    return `${value.toLocaleString('en-US', { maximumFractionDigits: value < 10 && i ? 1 : 0 })} ${units[i]}`;
}

export function debounce(fn, ms) {
    let timer;
    const run = (...args) => {
        clearTimeout(timer);
        timer = setTimeout(() => fn(...args), ms);
    };
    run.cancel = () => clearTimeout(timer);
    return run;
}

/* ---- Buttons ---- */

/** button('Save', { go: true, icon: 'check', onClick: async () => {} }): shows that it is working */
export function button(label, options = {}) {
    const {
        go,
        danger,
        plain,
        small,
        square,
        onClick,
        icon: name,
        class: extra,
        ...rest
    } = options;
    const node = h(
        'button',
        {
            type: 'button',
            class: [
                'btn',
                go && 'go',
                danger && 'danger',
                plain && 'plain',
                small && 'small',
                square && 'square',
                extra,
            ]
                .filter(Boolean)
                .join(' '),
            ...(square ? { 'aria-label': label, title: label } : {}),
            ...rest,
        },
        name && icon(name),
        square ? null : h('span', {}, label)
    );
    if (onClick) node.addEventListener('click', event => busy(node, () => onClick(event, node)));
    node.setLabel = text => {
        const span = node.querySelector('span');
        if (span) return void (span.textContent = text);
        node.setAttribute('aria-label', text);
        node.dataset.tip = text;
    };
    return node;
}

/** Run something for a button: it turns while that takes, and a failure is told to the user */
export async function busy(node, run) {
    if (node.classList.contains('busy')) return;
    let result;
    try {
        result = run();
        if (!(result instanceof Promise)) return result;
        node.classList.add('busy');
        node.setAttribute('aria-busy', 'true');
        return await result;
    } catch (error) {
        fail(error);
    } finally {
        node.classList.remove('busy');
        node.removeAttribute('aria-busy');
    }
}

export function seg(options, value, onPick, props = {}) {
    const node = h('div', { class: 'seg', role: 'group', ...props });
    node.set = next => {
        for (const item of node.children)
            item.setAttribute('aria-pressed', String(item.value === String(next)));
    };
    for (const option of options) {
        const [id, label] = Array.isArray(option) ? option : [option, option];
        node.append(
            h(
                'button',
                {
                    type: 'button',
                    value: String(id),
                    onClick: () => {
                        node.set(id);
                        onPick(id);
                    },
                },
                label
            )
        );
    }
    node.set(value);
    return node;
}

export function toggle(value, onChange, props = {}) {
    const node = h('button', { type: 'button', class: 'sw', role: 'switch', ...props }, h('i'));
    node.set = on => node.setAttribute('aria-checked', String(!!on));
    node.get = () => node.getAttribute('aria-checked') === 'true';
    node.set(value);
    node.addEventListener('click', async () => {
        const next = !node.get();
        node.set(next);
        try {
            if ((await onChange(next)) === false) node.set(!next);
        } catch (error) {
            node.set(!next);
            fail(error);
        }
    });
    return node;
}

/** A message that stays until the work is done. Returns what takes it away. */
export function working(message) {
    const node = toast(message, { time: Infinity });
    return () => node.remove();
}

/** A line with a name, an explanation and something to operate on the right */
export function row(label, help, ...controls) {
    return h(
        'div',
        { class: 'row' },
        h('div', { class: 'what' }, h('b', {}, label), help && h('div', { class: 'help' }, help)),
        controls
    );
}

export function field(label, control, help) {
    const target = control.input || control;
    const id = target.id || (target.id = uid());
    // Only a real control has a label; anything else is a group with a name
    const single = target.matches('input, select, textarea, button');
    if (!single) {
        target.setAttribute('role', 'group');
        target.setAttribute('aria-labelledby', `${id}-name`);
    }
    if (help) target.setAttribute('aria-describedby', `${id}-help`);
    return h(
        'div',
        { class: 'field' },
        h(
            single ? 'label' : 'div',
            { ...(single && { for: id }), id: `${id}-name` },
            h('b', {}, label)
        ),
        control,
        help && h('div', { class: 'help', id: `${id}-help` }, help)
    );
}

/** Password or key: never shows what is stored, only that there is one */
export function secretInput({ stored, placeholder = '', ...props }) {
    const input = h('input', {
        class: 'input',
        type: 'password',
        autocomplete: 'new-password',
        spellcheck: 'false',
        placeholder: stored ? 'Saved. Type to replace it' : placeholder,
        ...props,
    });
    const show = button('Show', {
        onClick: () => {
            const hidden = input.type === 'password';
            input.type = hidden ? 'text' : 'password';
            show.setLabel(hidden ? 'Hide' : 'Show');
        },
    });
    const node = h('div', { class: 'with-button' }, input, show);
    node.input = input;
    return node;
}

/** What is wrong with an input, in the words of Posterrama and not in those of the browser */
export function problemWith(input) {
    const state = input.validity;
    if (state.valid) return '';
    if (state.customError) return input.validationMessage;
    if (state.badInput) return 'Type a number';
    if (state.valueMissing) return 'Fill this in';
    if (state.rangeUnderflow) return `At least ${input.min}`;
    if (state.rangeOverflow) return `At most ${input.max}`;
    if (state.tooShort) return `At least ${input.minLength} characters`;
    if (state.patternMismatch && input.title) return input.title;
    if (state.stepMismatch)
        return Number(input.step || 1) === 1 ? 'A whole number' : `In steps of ${input.step}`;
    return 'This is not right yet';
}

/* ---- Tips: what a button without words does ---- */

if (typeof document !== 'undefined') {
    let tip;
    let timer;
    const hide = () => {
        clearTimeout(timer);
        tip?.remove();
        tip = undefined;
    };
    const show = target => {
        hide();
        if (!target.isConnected || !target.dataset.tip) return;
        tip = h(
            'div',
            { class: 'tip', popover: 'manual', 'aria-hidden': 'true' },
            target.dataset.tip
        );
        document.body.append(tip);
        try {
            tip.showPopover?.();
        } catch (_) {
            // The focus came here because a menu is just opening: not the moment for a tip
            return hide();
        }
        const a = target.getBoundingClientRect();
        const top = a.top - tip.offsetHeight - 6;
        tip.style.top = `${top < 8 ? a.bottom + 6 : top}px`;
        tip.style.left = `${Math.max(8, Math.min(window.innerWidth - tip.offsetWidth - 8, a.left + (a.width - tip.offsetWidth) / 2))}px`;
    };
    document.addEventListener('pointerover', event => {
        const target = event.target.closest?.('[data-tip]');
        hide();
        if (target && event.pointerType === 'mouse') timer = setTimeout(show, 450, target);
    });
    document.addEventListener('focusin', event => {
        const target = event.target.closest?.('[data-tip]');
        if (target?.matches(':focus-visible')) show(target);
        else hide();
    });
    for (const name of ['pointerdown', 'keydown', 'scroll', 'focusout'])
        document.addEventListener(name, hide, true);
}

/* ---- Messages ---- */

let toastHost;
export function toast(message, { kind = '', time, action } = {}) {
    if (!toastHost?.isConnected) {
        toastHost = h('div', { class: 'toasts', popover: 'manual', role: 'status' });
        document.body.append(toastHost);
    }
    // Shown again, so that messages stay above a dialog that opened in the meantime
    try {
        toastHost.hidePopover?.();
        toastHost.showPopover?.();
    } catch (_) {
        /* without popovers the messages are still in the page */
    }
    // The same thing again is one message, not a pile
    for (const old of [...toastHost.children]) if (old.message === message) old.remove();
    const node = h(
        'div',
        { class: `toast ${kind}` },
        h('div', { class: 'what' }, message),
        action &&
            h(
                'button',
                {
                    type: 'button',
                    class: 'link',
                    style: { width: 'auto' },
                    onClick: () => {
                        node.remove();
                        action.run();
                    },
                },
                action.label
            ),
        h(
            'button',
            { type: 'button', 'aria-label': 'Close message', onClick: () => node.remove() },
            icon('close')
        )
    );
    node.message = message;
    toastHost.append(node);
    while (toastHost.children.length > 4) toastHost.firstChild.remove();
    if (time !== Infinity) setTimeout(() => node.remove(), time || (kind === 'bad' ? 9000 : 4500));
    return node;
}

export const warn = message => toast(message, { kind: 'warn', time: 7000 });

export function fail(error) {
    if (error?.silent) return;
    console.error(error);
    toast(error?.message || String(error || 'Something went wrong'), { kind: 'bad' });
}

export const loading = text =>
    h(
        'div',
        { class: 'loading', role: 'status' },
        h('div', { class: 'stripe' }),
        text || 'Loading'
    );

export function note(text, { kind = '', action } = {}) {
    return h('div', { class: `note ${kind}` }, h('div', { class: 'what' }, text), action);
}

/* ---- Dialogs ---- */

/** Where a dialog starts: what asks for it, else its first control, else its first button below */
function firstOf(node) {
    const asked = node.querySelector('[autofocus]');
    if (asked) return asked;
    const first = [
        ...node.querySelectorAll('.sheet-body :is(input, select, textarea, button, a[href])'),
    ].find(
        one =>
            !one.closest('[hidden]') &&
            !one.matches('[type=hidden], [type=file], [tabindex="-1"], :disabled')
    );
    // Of choices next to each other the one that is chosen now
    return (
        first?.parentElement.querySelector(':scope > button[aria-pressed=true]') ||
        first ||
        node.querySelector('.sheet-foot .btn')
    );
}

/**
 * Open a dialog. body(close) returns its content; foot(close) its buttons.
 * Resolves with what close() was given.
 */
export function dialog({ title, body, foot, wide, question, onClose }) {
    return new Promise(resolve => {
        const titleId = uid('dialog');
        const node = h('dialog', {
            class: `sheet${wide ? ' wide' : ''}`,
            'aria-labelledby': titleId,
            // The focus starts on a button, so the question itself has to be read out too
            ...(question && { role: 'alertdialog', 'aria-describedby': `${titleId}-text` }),
        });
        let result;
        const close = value => {
            result = value;
            node.close();
        };
        node.append(
            h(
                'div',
                { class: 'sheet-head' },
                h('h2', { id: titleId }, title),
                button('Close', {
                    square: true,
                    plain: true,
                    icon: 'close',
                    onClick: () => close(),
                })
            )
        );
        const content = h('div', { class: 'sheet-body', id: `${titleId}-text` });
        append(content, [body(close, node)]);
        node.append(content);
        const buttons = foot?.(close, node);
        if (buttons) node.append(h('div', { class: 'sheet-foot' }, buttons));
        node.addEventListener('close', () => {
            node.remove();
            onClose?.();
            resolve(result);
        });
        // A press that starts and ends on the backdrop closes it; dragging a selection out does not
        let pressed = false;
        node.addEventListener('pointerdown', event => (pressed = event.target === node));
        node.addEventListener('click', event => {
            if (event.target === node && pressed) close();
        });
        document.body.append(node);
        node.showModal();
        firstOf(node)?.focus();
    });
}

/** Ask before something that cannot be taken back. Resolves true only after a clear yes. */
export async function confirm({ title, text, yes = 'Continue', no = 'Cancel', danger }) {
    return (
        (await dialog({
            title,
            question: true,
            body: () => (typeof text === 'string' ? h('p', {}, text) : text),
            foot: close => [
                button(no, { onClick: () => close(false), autofocus: true }),
                button(yes, { danger, go: !danger, onClick: () => close(true) }),
            ],
        })) === true
    );
}

/** A dialog with a form; submit(values) may return a promise and throw to keep it open */
export function formDialog({ title, content, yes = 'Save', submit, danger, wide }) {
    return dialog({
        title,
        wide,
        body: close => {
            const problem = h('p', {
                class: 'error',
                id: uid('error'),
                role: 'alert',
                hidden: true,
            });
            const form = h('form', {
                class: 'form',
                id: uid('form'),
                novalidate: true,
                onSubmit: event => {
                    event.preventDefault();
                    const inputs = [...form.elements].filter(one => one.validity);
                    for (const one of inputs) {
                        // Only spaces is nothing, but in a password they count
                        if (one.required && one.type !== 'password' && !one.value.trim())
                            one.value = '';
                        if (!one.matches('.input')) continue;
                        one.setAttribute('aria-invalid', String(!one.validity.valid));
                        if (one.validity.valid) one.removeAttribute('aria-errormessage');
                        else one.setAttribute('aria-errormessage', problem.id);
                    }
                    const wrong = inputs.find(one => !one.validity.valid);
                    if (wrong) {
                        const name =
                            wrong.labels?.[0]?.textContent || wrong.getAttribute('aria-label');
                        problem.textContent = [name, problemWith(wrong)].filter(Boolean).join(': ');
                        problem.hidden = false;
                        return wrong.focus();
                    }
                    const send = form.closest('dialog').querySelector('button[type=submit]');
                    problem.hidden = true;
                    busy(send, async () => {
                        try {
                            const result = await submit(form);
                            if (result !== false) close(result ?? true);
                        } catch (error) {
                            problem.textContent = error?.message || String(error);
                            problem.hidden = false;
                        }
                    });
                },
            });
            append(form, [content(form), problem]);
            return form;
        },
        foot: (close, node) => [
            button('Cancel', { onClick: () => close() }),
            button(yes, {
                go: !danger,
                danger,
                type: 'submit',
                form: node.querySelector('form').id,
            }),
        ],
    });
}

/* ---- Menus ---- */

/**
 * Put something that opened at its button: below it, or above when there is no room. A long list
 * scrolls; with `whole` all of it is shown, also when it then covers the button.
 */
export function place(node, anchor, { start, whole } = {}) {
    node.style.maxHeight = whole ? '' : '480px';
    const a = anchor.getBoundingClientRect();
    // Also when the button itself is scrolled out of view
    const under = window.innerHeight - Math.max(0, a.bottom) - 14;
    const over = Math.min(window.innerHeight, a.top) - 14;
    const below = node.offsetHeight <= under || under >= over;
    const room = below ? under : over;
    const covers = whole && node.offsetHeight > room;
    if (!covers) node.style.maxHeight = `${Math.min(whole ? room : 480, Math.max(120, room))}px`;
    const { offsetHeight: high, offsetWidth: wide } = node;
    const top = below ? a.bottom + 6 : a.top - high - 6;
    node.style.top = `${Math.max(8, Math.min(top, window.innerHeight - high - 8))}px`;
    // In line with the left side of the button, or with the right side when it would not fit
    const left = start && a.left + wide <= window.innerWidth - 8 ? a.left : a.right - wide;
    node.style.left = `${Math.max(8, Math.min(window.innerWidth - wide - 8, left))}px`;
}

/** Open a menu at a button. Items: {label, icon, run, href, danger, disabled}, 'line' or {title} */
export function menu(anchor, items) {
    const open = document.querySelector('.menu:popover-open');
    if (open) {
        open.hidePopover();
        if (open.anchor === anchor) return;
    }
    const node = h('div', { class: 'menu', popover: 'auto', role: 'menu' });
    node.anchor = anchor;
    for (const item of items.filter(Boolean)) {
        if (item === 'line') node.append(h('hr'));
        else if (item.title) node.append(h('div', { class: 'label' }, item.title));
        else
            node.append(
                h(
                    item.href ? 'a' : 'button',
                    {
                        ...(item.href
                            ? {
                                  href: item.href,
                                  ...(item.blank ? { target: '_blank', rel: 'noopener' } : {}),
                              }
                            : { type: 'button' }),
                        role: 'menuitem',
                        class: item.danger ? 'danger' : '',
                        disabled: item.disabled,
                        onClick: async () => {
                            node.hidePopover();
                            try {
                                await item.run?.();
                            } catch (error) {
                                fail(error);
                            }
                        },
                    },
                    item.icon && icon(item.icon),
                    h('span', {}, item.label)
                )
            );
    }
    (anchor.closest('dialog') || document.body).append(node);
    anchor.setAttribute('aria-expanded', 'true');
    node.addEventListener('toggle', event => {
        if (event.newState !== 'closed') return;
        anchor.setAttribute('aria-expanded', 'false');
        node.remove();
    });
    node.addEventListener('keydown', event => {
        const all = [...node.querySelectorAll('[role=menuitem]:not(:disabled)')];
        const at = all.indexOf(document.activeElement);
        const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[event.key];
        if (to === undefined) return;
        event.preventDefault();
        all[(to + all.length) % all.length]?.focus();
    });
    node.showPopover();
    place(node, anchor, { whole: true });
    node.querySelector('[role=menuitem]:not(:disabled)')?.focus();
}

export async function copy(text, what = 'Copied') {
    try {
        await navigator.clipboard.writeText(text);
    } catch (_) {
        // Over plain http the clipboard API is missing
        const area = h('textarea', { value: text, style: { position: 'fixed', opacity: '0' } });
        (document.querySelector('dialog[open]') || document.body).append(area);
        area.select();
        document.execCommand('copy');
        area.remove();
    }
    toast(what);
}
