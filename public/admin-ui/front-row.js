// System, Front Row: the licence, and the settings of the extras once it is on.
import * as ui from './ui.js';
import * as api from './api.js';
import { settingsForm } from './form.js';
import { time } from './controls.js';
import { filmPicker } from './screen-tools.js';

const { h, fill, button, toast, note, field, confirm } = ui;
const ADDRESS = '/api/admin/front-row';
const TYPE = { headers: { 'Content-Type': 'application/octet-stream' } };

const day = date =>
    new Date(`${date}T12:00:00`).toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
    });

/** The licence and the three details of who bought it */
function licenceForm(onDone) {
    const text = h('textarea', {
        class: 'input mono',
        rows: 6,
        spellcheck: false,
        autocomplete: 'off',
        placeholder: '-----BEGIN POSTERRAMA LICENCE-----',
    });
    const input = props => h('input', { class: 'input', autocomplete: 'off', ...props });
    const name = input({ autocomplete: 'name' });
    const mail = input({ type: 'email', autocomplete: 'email' });
    const order = input({ spellcheck: false });
    const problem = h('p', { class: 'error', role: 'alert', hidden: true });
    const say = message => {
        problem.textContent = message;
        problem.hidden = !message;
    };
    const send = button('Turn on Front Row', {
        go: true,
        onClick: async () => {
            say('');
            try {
                const now = await api.put(`${ADDRESS}/licence`, {
                    licence: text.value,
                    name: name.value,
                    mail: mail.value,
                    order: order.value,
                });
                toast('Your licence is right');
                await onDone(now);
            } catch (error) {
                if (error.silent) throw error;
                say(error.message);
                (error.body?.field === 'owner' ? name : text).focus();
            }
        },
    });
    return h(
        'div',
        { class: 'form' },
        field('Licence', text, 'Paste everything from the mail, from BEGIN to END.'),
        field('Name', name, 'These three are in the same mail. Fill them in as they are there.'),
        field('Email address', mail),
        field('Order number', order),
        problem,
        h('div', { class: 'group' }, send),
        h(
            'p',
            { class: 'soft small' },
            'All of this stays on your own server. Nothing is sent to anybody.'
        )
    );
}

/** @returns {Promise<() => void>} Stops what the extras draw */
export async function frontRow(box, app) {
    let part;
    const end = () => {
        part?.stop?.();
        part = undefined;
    };

    /** The file with the extras, chosen by hand */
    function fileButton(label, options) {
        const picker = h('input', {
            type: 'file',
            hidden: true,
            accept: '.prpack',
            onChange: async () => {
                const [file] = picker.files;
                picker.value = '';
                if (!file) return;
                try {
                    await draw(await api.put(`${ADDRESS}/file`, file, TYPE));
                    toast('Front Row is ready');
                } catch (error) {
                    ui.fail(error);
                }
            },
        });
        return [button(label, { ...options, onClick: () => picker.click() }), picker];
    }

    const remove = async () => {
        const sure = await confirm({
            title: 'Take the licence away?',
            text: 'The extras stop on all screens. What you chose for them is kept, and with your licence you can turn them on again.',
            yes: 'Take away',
            danger: true,
        });
        if (sure) await draw(await api.del(`${ADDRESS}/licence`));
    };

    const about = now =>
        h(
            'section',
            { class: 'block' },
            h('div', { class: 'title' }, h('h2', {}, 'Your licence')),
            ui.row(
                now.licence.name,
                [
                    now.licence.id,
                    now.version && `version ${now.version}`,
                    now.licence.updatesUntil
                        ? `new versions until ${day(now.licence.updatesUntil)}`
                        : 'all new versions',
                ]
                    .filter(Boolean)
                    .join(', '),
                button('Take away', { onClick: remove })
            ),
            now.state === 'on' &&
                ui.row(
                    'Newer file',
                    'If you received one by hand',
                    fileButton('Choose file', { icon: 'upload' })
                )
        );

    async function draw(now) {
        end();
        if (now.state === 'none' || now.state === 'refused')
            return fill(
                box,
                now.problem && note(`${now.problem}.`, { kind: 'warn' }),
                licenceForm(draw)
            );
        if (now.state !== 'on')
            return fill(
                box,
                now.state === 'no-file'
                    ? h(
                          'div',
                          { class: 'form' },
                          h('h3', {}, 'One more thing'),
                          h('p', {}, 'Your licence is right. Now choose the file of Front Row.'),
                          h('div', { class: 'group' }, fileButton('Choose file', { go: true }))
                      )
                    : [
                          note(`${now.problem}. Your screens show what they always show.`, {
                              kind: 'warn',
                          }),
                          h(
                              'div',
                              { class: 'group' },
                              fileButton('Choose another file', { icon: 'upload' })
                          ),
                      ],
                about(now)
            );
        const place = h('div');
        fill(box, place, about(now));
        try {
            const extras = await import(`/front-row/admin.js?v=${encodeURIComponent(now.version)}`);
            part = await extras.draw(place, {
                ui: { ...ui, time, filmPicker },
                api,
                settingsForm,
                app,
            });
        } catch (error) {
            console.error(error);
            fill(
                place,
                note('The settings could not be opened. Load this page again.', { kind: 'bad' })
            );
        }
    }

    await draw(await api.get(ADDRESS));
    return end;
}
