// Settings are described as data and drawn here, so the same kind always looks and works the same.
//
// A field: { key, label, type, help, options, min, max, step, unit, show, when, empty, read, write }
//   key    path in the settings, such as 'wallartMode.density'
//   when   (value getter) => boolean: whether it matters with the current settings
//   read/write  translate between what is stored and what is shown
import { h, uid, seg, toggle, icon, button, formDialog, field as formField, plural } from './ui.js';

export const getPath = (object, path) =>
    path
        .split('.')
        .reduce((at, key) => (at === undefined || at === null ? undefined : at[key]), object);

export function setPath(object, path, value) {
    const keys = path.split('.');
    const last = keys.pop();
    let at = object;
    for (const key of keys) {
        if (!at[key] || typeof at[key] !== 'object' || Array.isArray(at[key])) at[key] = {};
        at = at[key];
    }
    at[last] = value;
}

const optionLabel = (options, value) => {
    for (const option of options || []) {
        if (option.group) {
            const found = option.options.find(([id]) => id === value);
            if (found) return found[1];
        } else if (option[0] === value) return option[1];
    }
    return undefined;
};

/** What a setting is now, in words: for the summaries */
export function describe(field, value) {
    if (value === undefined || value === null) return '';
    if (field.type === 'switch') return value ? 'On' : 'Off';
    if (field.options && !Array.isArray(value))
        return optionLabel(field.options, value) ?? String(value);
    if (field.type === 'multi') {
        const all = field.options?.length;
        return all && value.length === all ? 'All' : plural(value.length, 'choice');
    }
    if (field.type === 'range' || field.type === 'number') return amount(field, value);
    return String(value);
}

const amount = (field, value) =>
    field.show
        ? field.show(value)
        : `${value}${field.unit ? (field.unit === '%' ? '%' : ` ${field.unit}`) : ''}`;

const PALETTE = [
    ['#ffffff', 'White'],
    ['#c0c0c0', 'Silver'],
    ['#000000', 'Black'],
    ['#ffc95c', 'Gold'],
    ['#ff8a3d', 'Orange'],
    ['#e8432a', 'Red'],
    ['#ff4fa3', 'Pink'],
    ['#8b6cff', 'Violet'],
    ['#3f8cff', 'Blue'],
    ['#2fb8ad', 'Teal'],
    ['#5fc46a', 'Green'],
];

function colour(value, onChange, label) {
    const text = h('span', { class: 'mono' });
    const pick = h('input', {
        type: 'color',
        'aria-label': `${label}: any colour`,
        onInput: () => apply(pick.value),
    });
    const node = h(
        'div',
        { class: 'swatches', role: 'group', 'aria-label': label },
        PALETTE.map(([hex, name]) =>
            h('button', {
                type: 'button',
                value: hex,
                title: name,
                'aria-label': name,
                style: { background: hex },
                onClick: () => apply(hex),
            })
        ),
        h('label', {}, pick, text)
    );
    node.set = next => {
        const hex = /^#[0-9a-f]{6}$/i.test(next) ? next.toLowerCase() : '#ffffff';
        pick.value = hex;
        text.textContent = hex;
        for (const item of node.querySelectorAll('button'))
            item.setAttribute('aria-pressed', String(item.value === hex));
    };
    const apply = hex => {
        node.set(hex);
        onChange(hex);
    };
    node.set(value);
    return node;
}

export function select(options, value, onChange, props = {}) {
    const make = ([id, text]) => h('option', { value: String(id ?? '') }, text);
    const node = h(
        'select',
        { class: 'select', ...props },
        options.map(option =>
            option.group
                ? h('optgroup', { label: option.group }, option.options.map(make))
                : make(option)
        )
    );
    const flat = options.flatMap(option => (option.group ? option.options : [option]));
    node.set = next => {
        // A stored value that is not offered stays visible, or the next save would change it
        if (
            next !== undefined &&
            next !== null &&
            !flat.some(([id]) => String(id) === String(next))
        ) {
            flat.push([next, String(next)]);
            node.append(make([next, String(next)]));
        }
        node.value = String(next ?? '');
    };
    node.set(value);
    node.addEventListener('change', () => {
        const found = flat.find(([id]) => String(id ?? '') === node.value);
        onChange(found ? found[0] : node.value);
    });
    return node;
}

/** Choose any number from a list; long lists get a search field */
export function multi(options, value, onChange, { label, empty } = {}) {
    let chosen = new Set(value || []);
    let query = '';
    const chips = h('div', { class: 'chips', role: 'group', 'aria-label': label });
    const search =
        options.length > 14 &&
        h('input', {
            class: 'input',
            type: 'search',
            placeholder: `Search ${options.length.toLocaleString('en-US')} choices`,
            'aria-label': `Search in ${label}`,
            onInput: event => {
                query = event.target.value.trim().toLowerCase();
                draw();
            },
        });
    const LIMIT = 40;
    let all = false;
    const draw = () => {
        const known = new Set(options.map(([id]) => id));
        const list = [...options, ...[...chosen].filter(id => !known.has(id)).map(id => [id, id])];
        const found = list
            .filter(([, text]) => !query || String(text).toLowerCase().includes(query))
            .sort((a, b) => chosen.has(b[0]) - chosen.has(a[0]));
        const shown = all || query ? found.slice(0, 400) : found.slice(0, LIMIT);
        chips.replaceChildren(
            ...shown.map(([id, text, count]) =>
                h(
                    'button',
                    {
                        type: 'button',
                        class: 'chip',
                        'aria-pressed': String(chosen.has(id)),
                        onClick: event => {
                            if (chosen.has(id)) chosen.delete(id);
                            else chosen.add(id);
                            event.currentTarget.setAttribute(
                                'aria-pressed',
                                String(chosen.has(id))
                            );
                            onChange([...chosen]);
                        },
                    },
                    String(text),
                    count !== undefined &&
                        h('span', { class: 'n' }, Number(count).toLocaleString('en-US'))
                )
            )
        );
        if (!all && !query && found.length > LIMIT)
            chips.append(
                h(
                    'button',
                    {
                        type: 'button',
                        class: 'link',
                        onClick: () => {
                            all = true;
                            draw();
                        },
                    },
                    `Show ${found.length - LIMIT} more`
                )
            );
        if (!list.length)
            chips.append(h('span', { class: 'soft' }, empty || 'Nothing to choose yet'));
        else if (!found.length) chips.append(h('span', { class: 'soft' }, 'Nothing found'));
    };
    const node = h('div', { style: { display: 'grid', gap: '10px' } }, search, chips);
    node.set = next => {
        chosen = new Set(next || []);
        draw();
    };
    draw();
    return node;
}

/** A list whose order matters; every line can have a control of its own */
function order(field, value, onChange, ctx) {
    const list = h('ol', { class: 'order', 'aria-label': field.label });
    let items = [...value];
    const draw = focus => {
        list.replaceChildren(
            ...items.map((id, at) => {
                const item = field.items.find(one => one.id === id);
                const move = (by, name, glyph) =>
                    button(`${name}: ${item.label}`, {
                        square: true,
                        plain: true,
                        icon: glyph,
                        disabled: at + by < 0 || at + by >= items.length,
                        onClick: () => {
                            items.splice(at + by, 0, ...items.splice(at, 1));
                            onChange([...items]);
                            draw([at + by, by < 0 ? 0 : 1]);
                        },
                    });
                return h(
                    'li',
                    {},
                    h(
                        'div',
                        {},
                        h('b', {}, `${at + 1}. ${item.label}`),
                        item.help && h('div', { class: 'help soft small' }, item.help)
                    ),
                    h(
                        'div',
                        { class: 'moves' },
                        move(-1, 'Move up', 'up'),
                        move(1, 'Move down', 'down')
                    ),
                    item.control?.(ctx)
                );
            })
        );
        if (focus) {
            const buttons = list.children[focus[0]].querySelectorAll('.moves button');
            [buttons[focus[1]], buttons[1 - focus[1]]].find(one => !one.disabled)?.focus();
        }
    };
    list.set = next => {
        items = [...next];
        draw();
    };
    draw();
    return list;
}

function control(field, value, change, ctx) {
    const { type, label } = field;
    const props = { 'aria-label': label };
    if (type === 'switch') return toggle(!!value, change, props);
    if (type === 'choice') return seg(field.options, value, change, props);
    if (type === 'select') return select(field.options, value, change, props);
    if (type === 'color') return colour(value, change, label);
    if (type === 'multi') return multi(field.options, value, change, field);
    if (type === 'order') return order(field, value, change, ctx);
    if (type === 'custom') return field.draw(value, change, ctx);
    if (type === 'range') {
        const node = h('input', {
            ...props,
            type: 'range',
            class: 'range',
            min: field.min,
            max: field.max,
            step: field.step || 1,
            value,
            onInput: () => change(Number(node.value)),
        });
        node.set = next => (node.value = next);
        return node;
    }
    const number = type === 'number';
    const node = h('input', {
        ...props,
        type: number ? 'number' : field.input || 'text',
        class: 'input',
        min: field.min,
        max: field.max,
        step: number ? field.step || 1 : undefined,
        maxlength: field.maxlength,
        placeholder: field.placeholder,
        spellcheck: 'false',
        value: value ?? '',
    });
    node.set = next => {
        if (document.activeElement !== node) node.value = next ?? '';
    };
    node.addEventListener('input', () => {
        node.setCustomValidity('');
        const problem = !number && field.check?.(node.value);
        if (problem) node.setCustomValidity(problem);
        const ok = node.checkValidity() && !(number && node.value === '');
        node.setAttribute('aria-invalid', String(!ok));
        ctx.invalid?.(field, ok ? null : node.validationMessage || 'Fill this in');
        if (ok) change(number ? Number(node.value) : node.value);
    });
    if (number)
        node.addEventListener('blur', () => {
            // Leave a number that is allowed
            if (node.checkValidity() && node.value !== '') return;
            const fallback = ctx.get(field);
            node.value =
                node.value === ''
                    ? fallback
                    : Math.min(
                          field.max ?? Infinity,
                          Math.max(field.min ?? -Infinity, Number(node.value))
                      );
            node.dispatchEvent(new Event('input'));
        });
    return node;
}

/**
 * Draw a list of fields. ctx: { get(field), set(field, value), value(key) , invalid(field, message) }
 * The returned element has refresh(): show the current values and only what matters now.
 */
export function fields(list, ctx) {
    const parts = [];
    const node = h('div', { class: 'fields' });
    for (const field of list.filter(Boolean)) {
        if (field.type === 'note') {
            const line = h('p', { class: 'soft small', style: { padding: '12px 0' } }, field.text);
            parts.push({ field, line });
            node.append(line);
            continue;
        }
        const output = field.type === 'range' && h('output', {});
        const change = value => {
            ctx.set(field, value);
            if (output) output.textContent = amount(field, value);
        };
        const input = control(field, ctx.get(field), change, ctx);
        const help = field.help && h('div', { class: 'help' }, field.help);
        const inline =
            ['switch', 'number'].includes(field.type) || (field.type === 'select' && !field.tall);
        const suffix =
            field.type === 'number' && field.unit && h('span', { class: 'soft small' }, field.unit);
        const line = inline
            ? h(
                  'div',
                  { class: 'row' },
                  h('div', { class: 'what' }, h('b', {}, field.label), help),
                  input,
                  suffix
              )
            : h(
                  'div',
                  { class: 'field' },
                  h('div', { class: 'top' }, h('b', {}, field.label), output),
                  input,
                  help
              );
        line.dataset.key = field.key || '';
        parts.push({ field, line, input, output });
        node.append(line);
    }
    node.refresh = () => {
        for (const { field, line, input, output } of parts) {
            line.hidden = !!field.when && !field.when(ctx.value);
            if (!input) continue;
            const value = ctx.get(field);
            input.set?.(value);
            if (output) output.textContent = amount(field, value);
            if ('disabled' in input && field.off) input.disabled = !!field.off(ctx.value);
        }
        // The first visible line has no rule above it
        const shown = parts.filter(part => !part.line.hidden);
        shown.forEach((part, i) => part.line.style.setProperty('border-top-width', i ? '' : '0'));
    };
    node.reload = () => Promise.all(parts.map(part => part.input?.reload?.()));
    node.refresh();
    return node;
}

/** Ask for one line of text */
export const askText = ({
    title,
    label,
    value = '',
    yes,
    help,
    maxlength = 80,
    optional,
    options,
}) => {
    const list =
        options &&
        h(
            'datalist',
            { id: uid('list') },
            options.map(one => h('option', { value: one }))
        );
    const input = h('input', {
        class: 'input',
        value,
        maxlength,
        required: !optional,
        list: list?.id,
        autocomplete: 'off',
    });
    return formDialog({
        title,
        yes,
        content: () => [formField(label, input, help), list],
        submit: () => ({ text: input.value.trim() }),
    }).then(answer => answer?.text);
};

export { icon };
