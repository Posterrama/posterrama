// A page with settings: what changed, undo and save always work the same.
import { h, fill, button, plural, secretInput, confirm, icon, uid } from './ui.js';
import { fields, getPath, setPath } from './fields.js';

const clone = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The field that an answer of the server is about: { field: 'serverPort' } or { serverPort: … } */
const aboutField = (body, keys) =>
    body && typeof body === 'object'
        ? keys.find(
              key => key === body.field || (key in body && !['error', 'message'].includes(key))
          )
        : undefined;

/**
 * settingsForm({ list, stored, save, secrets, onChange }) → { node, bar, dirty(), value(key), keep(stored) }
 *   list     fields, see fields.js; `secret` and `addresses` only exist here
 *   sections [{ title, help, list }] instead of list, for a page with several parts
 *   restarts keys that need a restart: the button says so
 *   stored   object with what is saved
 *   secrets  { key: true } for keys the server has but does not show
 *   save     async (draft, changedKeys) => void; what it fills in there is kept
 */
export function settingsForm({
    list: only,
    sections = [{ list: only }],
    stored,
    save,
    secrets = {},
    restarts = [],
    onChange,
    yes = 'Save',
}) {
    const list = sections.flatMap(section => section.list).filter(Boolean);
    const keys = list.filter(field => field.key).map(field => field.key);
    const complete = from => {
        const out = clone(from) || {};
        for (const field of list)
            // An address nobody filled in yet still has the text of the example configuration
            if (
                field.key &&
                field.type !== 'secret' &&
                [undefined, 'your-server-address'].includes(getPath(out, field.key))
            )
                setPath(out, field.key, clone(field.def) ?? null);
        return out;
    };
    let base = complete(stored);
    let draft = clone(base);
    let sending; // the draft that is being saved right now
    const problems = new Map();

    const changed = () => keys.filter(key => !same(getPath(base, key), getPath(draft, key)));
    const status = h('span', { class: 'what soft', role: 'status' });
    const undo = button('Undo', {
        icon: 'undo',
        onClick: () => {
            draft = clone(base);
            problems.clear();
            node.undo();
            node.refresh();
            told();
        },
    });
    const send = button(yes, { go: true, onClick: () => store() });
    const bar = h('div', { class: 'savebar', hidden: true }, status, undo, send);

    // What is wrong in a field that does not matter now is not in the way
    const wrong = () =>
        list.filter(
            field =>
                problems.has(field.key) && (!field.when || field.when(key => getPath(draft, key)))
        );
    const unsaved = () => new Set([...changed(), ...wrong().map(field => field.key)]).size;
    const told = () => {
        const count = changed().length;
        const [first, ...more] = wrong();
        bar.hidden = !count && !first;
        status.textContent = first
            ? more.length
                ? `${plural(more.length + 1, 'field')} are not right yet`
                : `“${first.label}” is not right yet`
            : `${plural(count, 'change')} not saved`;
        send.lastChild.textContent = changed().some(key => restarts.includes(key))
            ? 'Save and restart'
            : yes;
        onChange?.(count);
    };
    const store = async () => {
        if (wrong().length) return void node.wrong();
        const before = (sending = clone(draft));
        const sent = clone(draft);
        try {
            await save(sent, changed());
        } catch (error) {
            // The server can say which field it is about, such as a port that is taken
            const field = list.find(one => one.key && one.key === aboutField(error.body, keys));
            if (!field || !node.problem(field.key, error.message)) throw error;
            problems.set(field.key, error.message);
            told();
            return void node.wrong();
        } finally {
            sending = undefined;
        }
        base = clone(sent);
        // What was typed as a secret is stored now, and not shown again
        for (const field of list)
            if (field.type === 'secret') {
                if (getPath(base, field.key)) secrets[field.key] = true;
                setPath(base, field.key, undefined);
            }
        // What was changed in the meantime is not stored yet, so that stays a change
        for (const key of keys)
            if (same(getPath(draft, key), getPath(before, key)))
                setPath(draft, key, clone(getPath(base, key)));
        node.refresh();
        told();
    };

    const special = field => {
        if (field.type === 'secret')
            return {
                ...field,
                type: 'custom',
                draw: (_, set) => {
                    const box = secretInput({
                        stored: secrets[field.key],
                        placeholder: field.placeholder,
                        'aria-label': field.label,
                        onInput: () => set(box.input.value || undefined),
                    });
                    box.set = value => {
                        if (value === undefined && document.activeElement !== box.input)
                            box.input.value = '';
                        box.input.placeholder = secrets[field.key]
                            ? 'Saved. Type to replace it'
                            : field.placeholder || '';
                    };
                    return box;
                },
            };
        if (field.type === 'addresses')
            return { ...field, type: 'custom', draw: (v, set) => entries(field, v, set) };
        if (field.type === 'select' && field.other)
            return {
                ...field,
                // A number from before that is not in the list keeps its place, in words
                options: field.options.some(([id]) => id === getPath(base, field.key))
                    ? field.options
                    : [
                          ...field.options,
                          [getPath(base, field.key), field.other(getPath(base, field.key))],
                      ],
            };
        return field;
    };
    const ctx = {
        value: key => getPath(draft, key),
        get: field => getPath(draft, field.key),
        set: (field, value) => {
            setPath(
                draft,
                field.key,
                field.trim && typeof value === 'string' ? value.trim() : value
            );
            node.refresh();
            told();
        },
        invalid: (field, message) => {
            if (message) problems.set(field.key, message);
            else problems.delete(field.key);
            told();
        },
    };
    const parts = sections.map(section => {
        const inner = fields(section.list.filter(Boolean).map(special), ctx);
        if (!section.title) return { inner, node: inner };
        return {
            inner,
            node: h(
                'section',
                { class: 'block' },
                h('h3', { class: 'title' }, section.title),
                section.help && h('p', { class: 'soft' }, section.help),
                inner
            ),
        };
    });
    const node =
        parts.length > 1
            ? h(
                  'div',
                  { class: 'side-content' },
                  parts.map(part => part.node)
              )
            : parts[0].node;
    const inner = parts.map(part => part.inner);
    if (node !== inner[0])
        Object.assign(node, {
            refresh: () => inner.forEach(part => part.refresh()),
            undo: () => inner.forEach(part => part.undo()),
            problem: (key, message) => inner.some(part => part.problem(key, message)),
            wrong: () => inner.some(part => part.wrong()),
        });
    return {
        node,
        bar,
        told,
        section: at => parts[at].node,
        /** Ask the server again for the choices it gives */
        reload: () => Promise.all(parts.map(part => part.inner.reload())),
        value: key => getPath(draft, key),
        change: (key, value) => {
            setPath(draft, key, value);
            node.refresh();
            told();
        },
        dirty: () => unsaved() > 0,
        /** While saving: whether something was changed after that began */
        ahead: () =>
            !!sending && keys.some(key => !same(getPath(draft, key), getPath(sending, key))),
        /** Show newly loaded settings, unless something here is not saved yet */
        keep: next => {
            if (unsaved()) return false;
            base = complete(next);
            draft = clone(base);
            node.refresh();
            told();
            return true;
        },
        mayLeave: async () =>
            !unsaved() ||
            confirm({
                title: 'Leave without saving?',
                text: `${plural(unsaved(), 'change')} will be lost.`,
                yes: 'Leave without saving',
                no: 'Go back',
                danger: true,
            }),
    };
}

/** A list of short texts, such as addresses: type one, press Enter */
function entries(field, value, onChange) {
    let list = [...(value || [])];
    const chips = h('div', { class: 'chips' });
    const problem = h('p', {
        class: 'error small',
        id: uid('error'),
        role: 'alert',
        hidden: true,
    });
    const input = h('input', {
        class: 'input',
        placeholder: field.placeholder || '192.168.1.25',
        'aria-label': `Add to: ${field.label}`,
        'aria-describedby': problem.id,
        spellcheck: 'false',
        onKeydown: event => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            add();
        },
    });
    const add = () => {
        const text = input.value.trim();
        if (!text) return;
        const wrong = field.validate?.(text);
        problem.hidden = !wrong;
        problem.textContent = wrong || '';
        input.setAttribute('aria-invalid', String(!!wrong));
        if (wrong) return input.focus();
        input.value = '';
        if (!list.includes(text)) onChange((list = [...list, text].sort()));
        draw();
    };
    const draw = () =>
        fill(
            chips,
            list.map(text =>
                h(
                    'button',
                    {
                        type: 'button',
                        class: 'chip',
                        'aria-label': `Remove ${text}`,
                        title: 'Remove',
                        onClick: () => {
                            onChange((list = list.filter(one => one !== text)));
                            draw();
                            input.focus();
                        },
                    },
                    text,
                    icon('close')
                )
            )
        );
    draw();
    const node = h(
        'div',
        { style: { display: 'grid', gap: '10px' } },
        h('div', { class: 'with-button' }, input, button('Add', { onClick: add })),
        problem,
        chips
    );
    node.set = next => {
        list = [...(next || [])];
        draw();
    };
    return node;
}
