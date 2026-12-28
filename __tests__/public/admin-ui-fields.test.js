/**
 * A page with settings says next to the field what is wrong, and goes there.
 */
const { openAdmin, closeAdmin, flush } = require('../../test-support/admin-page');

let form, ui, fields, search;
beforeAll(() => {
    const load = openAdmin();
    ui = load('ui');
    form = load('form');
    fields = load('fields');
    search = load('search');
});
afterAll(closeAdmin);
afterEach(() => {
    document.body.innerHTML = '<main id="main"></main>';
});

const type = (input, text) => {
    input.focus();
    input.value = text;
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
};
const make = (more = {}) => {
    const save = jest.fn(async () => {});
    const made = form.settingsForm({
        list: [
            { key: 'on', label: 'On', type: 'switch', def: true },
            {
                key: 'years',
                label: 'Release years',
                type: 'text',
                def: '',
                help: 'One or more',
                check: text => (/x/.test(text) ? `“${text}” is not a year` : ''),
                when: v => v('on'),
            },
            { key: 'port', label: 'Port', type: 'number', min: 1, max: 9999, def: 4000 },
        ],
        stored: { years: '1995' },
        save,
        ...more,
    });
    document.getElementById('main').append(made.node, made.bar);
    const line = key => made.node.querySelector(`[data-key="${key}"]`);
    const [undo, send] = made.bar.querySelectorAll('button');
    const said = key => line(key).querySelector('.error:not([hidden])')?.textContent;
    return {
        ...made,
        save,
        line,
        undo,
        send,
        said,
        input: key => line(key).querySelector('input'),
    };
};

describe('a field that is not right', () => {
    test('has its own explanation, tied to it, and saving goes there', async () => {
        const { input, said, send, save, bar } = make();
        const years = input('years');
        type(years, '19x');
        expect(said('years')).toBe('“19x” is not a year');
        expect(years.getAttribute('aria-invalid')).toBe('true');
        const texts = years
            .getAttribute('aria-describedby')
            .split(' ')
            .map(id => document.getElementById(id).textContent);
        expect(texts).toEqual(['One or more', '“19x” is not a year']);
        expect(bar.textContent).toContain('“Release years” is not right yet');
        years.blur();
        send.click();
        await flush();
        expect(save).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(years);
    });

    test('is right again after typing something else, and saves', async () => {
        const { input, said, send, save } = make();
        type(input('years'), '19x');
        type(input('years'), '1999');
        expect(said('years')).toBeUndefined();
        expect(input('years').getAttribute('aria-invalid')).not.toBe('true');
        send.click();
        await flush();
        expect(save.mock.calls[0][0].years).toBe('1999');
    });

    test('has no mark and its old text after Undo', () => {
        const { input, said, undo, bar } = make();
        type(input('years'), '19x');
        input('years').blur();
        undo.click();
        expect(said('years')).toBeUndefined();
        expect(input('years').getAttribute('aria-invalid')).not.toBe('true');
        expect(input('years').value).toBe('1995');
        expect(bar.hidden).toBe(true);
    });

    test('keeps what was typed when another setting changes', () => {
        const { input, said, change } = make();
        type(input('years'), '19x');
        input('years').blur();
        change('port', 4100);
        expect(input('years').value).toBe('19x');
        expect(said('years')).toBeTruthy();
    });

    test('is not in the way when it does not matter any more', async () => {
        const { input, change, send, save } = make();
        type(input('years'), '19x');
        change('on', false);
        send.click();
        await flush();
        expect(save).toHaveBeenCalled();
    });

    test('the server can say which one: a port that is taken', async () => {
        const error = Object.assign(new Error('Port 4100 is in use by another program'), {
            body: { field: 'port' },
        });
        const save = jest.fn(async () => {
            throw error;
        });
        const { change, said, send, input, dirty } = make({ save });
        change('port', 4100);
        send.click();
        await flush();
        expect(said('port')).toBe('Port 4100 is in use by another program');
        expect(document.activeElement).toBe(input('port'));
        expect(dirty()).toBe(true);
        // Another number can be tried
        type(input('port'), '4200');
        expect(said('port')).toBeUndefined();
        send.click();
        await flush();
        expect(save).toHaveBeenCalledTimes(2);
    });
});

describe('choices that are gone', () => {
    test('are marked, and one press removes them', () => {
        const change = jest.fn();
        const node = fields.multi([['Films', 'Films', 3]], ['Films', 'Old films'], change, {
            label: 'Films from',
            gone: 'not found in Plex any more',
        });
        document.body.append(node);
        const [chip] = node.querySelectorAll('.chip.gone');
        expect(chip.textContent).toBe('Old filmsnot found in Plex any more');
        chip.click();
        expect(change).toHaveBeenCalledWith(['Films']);
        expect(node.querySelector('.chip.gone')).toBeNull();
        expect(node.contains(document.activeElement)).toBe(true);
    });
});

describe('dialogs', () => {
    test('a name of only spaces is no name', async () => {
        const submit = jest.fn();
        const input = ui.h('input', { class: 'input', required: true, value: '   ' });
        ui.formDialog({ title: 'Name', content: () => [ui.field('Name', input)], submit });
        const box = document.querySelector('dialog');
        box.querySelector('form').dispatchEvent(
            new window.Event('submit', { cancelable: true, bubbles: true })
        );
        await flush();
        expect(submit).not.toHaveBeenCalled();
        expect(box.querySelector('.error').textContent).toBe('Name: Fill this in');
        box.close();
    });

    test('a question reads its text out, and a group of controls has a name', () => {
        ui.confirm({ title: 'Remove it?', text: 'It is gone after this' });
        const box = document.querySelector('dialog');
        expect(box.getAttribute('role')).toBe('alertdialog');
        expect(document.getElementById(box.getAttribute('aria-describedby')).textContent).toBe(
            'It is gone after this'
        );
        box.close();
        const line = ui.field('Film', ui.h('div'), 'Leave it empty');
        document.body.append(line);
        const group = line.querySelector('[role=group]');
        expect(document.getElementById(group.getAttribute('aria-labelledby')).textContent).toBe(
            'Film'
        );
    });
});

test('search goes to the number itself, not to the minus next to it', () => {
    const { input } = make();
    expect(search.reveal('port')).toBe(true);
    expect(document.activeElement).toBe(input('port'));
});
