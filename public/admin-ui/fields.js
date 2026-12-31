// Settings are described as data and drawn here, so the same kind always looks and works the same.
//
// A field: { key, label, type, help, options, min, max, step, unit, show, when, empty, read, write }
//   key    path in the settings, such as 'wallartMode.density'
//   when   (value getter) => boolean: whether it matters with the current settings
//   helpWhen (value getter) => boolean: whether the help has something to say then
//   offers (option, value getter) => boolean: whether a choice can be made with those settings
//   part   the name above this setting and the ones after it, in a long list
//   brief  (value shown) => what a summary says about it; empty: nothing
//   read/write  translate between what is stored and what is shown
import {
    h,
    seg,
    toggle,
    icon,
    button,
    formDialog,
    field as formField,
    plural,
    problemWith,
    uid,
} from './ui.js';
import { select, colour, range, stepper, time } from './controls.js';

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
    if (field.words) return field.words(value);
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

/**
 * Choose any number from a list; long lists get a search field.
 * `gone` says in words that a chosen value is not on the list any more; without it nothing is said.
 */
export function multi(options, value, onChange, { label, empty, gone } = {}) {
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
        const strange = [...chosen].filter(id => !known.has(id));
        const lost = gone ? strange : [];
        const list = gone ? options : [...options, ...strange.map(id => [id, id])];
        const found = list
            .filter(([, text]) => !query || String(text).toLowerCase().includes(query))
            .sort((a, b) => chosen.has(b[0]) - chosen.has(a[0]));
        const shown = all || query ? found.slice(0, 400) : found.slice(0, LIMIT);
        chips.replaceChildren(
            ...lost.map(id =>
                h(
                    'button',
                    {
                        type: 'button',
                        class: 'chip gone',
                        'aria-label': `${id}: ${gone}. Remove`,
                        title: 'Remove',
                        onClick: () => {
                            chosen.delete(id);
                            onChange([...chosen]);
                            draw();
                            chips.querySelector('button')?.focus();
                        },
                    },
                    String(id),
                    h('span', { class: 'small' }, gone),
                    icon('close')
                )
            ),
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
        const now = next || [];
        // As it is already: the chips keep their place, and the keyboard its chip
        if (now.length === chosen.size && now.every(id => chosen.has(id))) return;
        const at = [...chips.children].indexOf(document.activeElement);
        const name = chips.children[at]?.textContent;
        chosen = new Set(now);
        draw();
        if (at >= 0) [...chips.children].find(one => one.textContent === name)?.focus();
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
        // The controls in the lines stay as they are, or typing in one would stop after a letter
        if (JSON.stringify(next) === JSON.stringify(items)) return;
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
    if (type === 'range')
        return range({
            ...props,
            min: field.min,
            max: field.max,
            step: field.step || 1,
            value,
            onInput: event => change(Number(event.target.value)),
        });
    if (field.input === 'time') return time(value, change, label);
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
        // What is typed and not right yet stays, so that the message about it fits
        if (document.activeElement === node || node.getAttribute('aria-invalid') === 'true') return;
        node.value = next ?? '';
    };
    /** Back to what is stored, also when something wrong was typed */
    node.undo = () => {
        node.setCustomValidity('');
        node.value = ctx.get(field) ?? '';
    };
    node.addEventListener('input', () => {
        node.setCustomValidity('');
        const problem = !number && field.check?.(node.value);
        if (problem) node.setCustomValidity(problem);
        const ok = node.checkValidity() && !(number && node.value === '');
        node.setAttribute('aria-invalid', String(!ok));
        ctx.invalid?.(field, ok ? null : problemWith(node) || 'Fill this in');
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
    return number ? stepper(node, label) : node;
}

/**
 * Draw a list of fields. ctx: { get(field), set(field, value), value(key) , invalid(field, message) }
 * The returned element has refresh(): show the current values and only what matters now;
 * problem(key, message): what is wrong with one field, said next to it; wrong(): go to the first
 * field that is not right; and undo(): forget what was typed wrong.
 */
export function fields(list, outer) {
    const parts = [];
    const problem = (key, message) => {
        const part = parts.find(one => one.error && one.field.key === key);
        if (!part) return false;
        part.error.textContent = message || '';
        part.error.hidden = !message;
        part.told = message;
        if (message) part.target.setAttribute('aria-invalid', 'true');
        else part.target.removeAttribute('aria-invalid');
        return true;
    };
    const ctx = {
        ...outer,
        // What was wrong with the value before says nothing about this one
        set: (field, value) => {
            if (parts.find(one => one.field.key === field.key)?.told) ctx.invalid(field, null);
            outer.set(field, value);
        },
        invalid: (field, message) => {
            problem(field.key, message);
            outer.invalid?.(field, message);
        },
    };
    const node = h('div', { class: 'fields' });
    const numbers = list.filter(field => field?.type === 'number');
    const units = numbers.length > 1 && numbers.some(field => field.unit);
    /** @type {{ line: HTMLElement, parts: any[] }[]} */
    const headings = [];
    for (const field of list.filter(Boolean)) {
        if (field.part && headings.at(-1)?.line.textContent !== field.part) {
            headings.push({ line: h('h3', { class: 'part' }, field.part), parts: [] });
            node.append(headings.at(-1).line);
        }
        if (field.type === 'note') {
            const line = h('p', { class: 'soft small', style: { padding: '12px 0' } }, field.text);
            parts.push({ field, line });
            headings.at(-1)?.parts.push(line);
            node.append(line);
            continue;
        }
        const output = field.type === 'range' && h('output', {});
        const change = value => {
            ctx.set(field, value);
            if (output) output.textContent = amount(field, value);
        };
        const input = control(field, ctx.get(field), change, ctx);
        const help = field.help && h('div', { class: 'help', id: uid('help') }, field.help);
        const error = h('p', { class: 'error small', id: uid('error'), hidden: true });
        const target = input.input || input;
        if (target.matches('input, button'))
            target.setAttribute(
                'aria-describedby',
                [help && help.id, error.id].filter(Boolean).join(' ')
            );
        const inline =
            ['switch', 'number'].includes(field.type) || (field.type === 'select' && !field.tall);
        // Numbers below each other get the same room for it, so that they stay in line
        const suffix =
            field.type === 'number' &&
            (field.unit || units) &&
            h('span', { class: `${units ? 'unit ' : ''}soft small` }, field.unit);
        const line = inline
            ? h(
                  'div',
                  { class: 'row' },
                  h('div', { class: 'what' }, h('b', {}, field.label), help, error),
                  input,
                  suffix
              )
            : h(
                  'div',
                  { class: 'field' },
                  h('div', { class: 'top' }, h('b', {}, field.label), output),
                  input,
                  error,
                  help
              );
        line.dataset.key = field.key || '';
        parts.push({ field, line, input, output, help, error, target });
        headings.at(-1)?.parts.push(line);
        node.append(line);
    }
    node.refresh = () => {
        for (const { field, line, input, output, help } of parts) {
            line.hidden = !!field.when && !field.when(ctx.value);
            if (help && field.helpWhen) help.hidden = !field.helpWhen(ctx.value);
            if (!input) continue;
            const value = ctx.get(field);
            input.set?.(value);
            if (output) output.textContent = amount(field, value);
            if ('disabled' in input && field.off) input.disabled = !!field.off(ctx.value);
            if (!field.offers) continue;
            if (input.limit) input.limit(id => field.offers(id, ctx.value));
            else for (const one of input.children) one.hidden = !field.offers(one.value, ctx.value);
        }
        for (const { line, parts: below } of headings) line.hidden = below.every(one => one.hidden);
        // The first visible line has no rule above it, and neither has one below a heading
        const shown = [...node.children].filter(line => !line.hidden);
        shown.forEach((line, i) => {
            const first = !i || shown[i - 1].matches('.part');
            line.style.setProperty('border-top-width', first ? '0' : '');
        });
    };
    node.problem = problem;
    node.undo = () => {
        for (const { field, target, told } of parts)
            if (told) {
                problem(field.key);
                target.undo?.();
            }
    };
    node.wrong = () => {
        const part = parts.find(one => one.told && !one.line.hidden);
        if (!part) return false;
        const { target } = part;
        (target.matches('input, button') ? target : target.querySelector('button, input'))?.focus();
        return true;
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
    check = () => {},
}) => {
    const input = h('input', {
        class: 'input',
        value,
        maxlength,
        required: !optional,
        autocomplete: 'off',
    });
    // What is there already is one press away
    const known =
        options?.length > 0 &&
        h(
            'div',
            { class: 'chips' },
            options.map(one =>
                h(
                    'button',
                    { type: 'button', class: 'chip', onClick: () => (input.value = one) },
                    one
                )
            )
        );
    return formDialog({
        title,
        yes,
        content: () => [formField(label, input, help), known],
        submit: async () => {
            const text = input.value.trim();
            await check(text);
            return { text };
        },
    }).then(answer => answer?.text);
};

export { icon };
export { select };
