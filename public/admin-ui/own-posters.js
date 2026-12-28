// Announcements: pictures of your own that come by once every so many titles.
import { h, fill, icon, button, toast, warn, note, plural, bytes, confirm } from './ui.js';
import { get, del, loadSettings, saveSettings } from './api.js';
import { settingsForm } from './form.js';
import { finish } from './reading.js';
import { dropZone, sendFiles } from './uploads.js';

const PICTURE = /\.(jpe?g|png|webp|gif|bmp)$/i;

/** What the line in the list of the library says */
export const ownPostersLine = config =>
    config.ownPosters?.enabled
        ? `On, one after every ${config.ownPosters.every || 10} titles`
        : 'Your own poster between the titles';

export async function ownPosters(box, { changed }) {
    const [{ config }, { pictures: first }] = await Promise.all([
        loadSettings(),
        get('/api/own-posters'),
    ]);
    let pictures = first;
    const said = h('div', { role: 'status' });
    const list = h('ul', { class: 'files' });
    const shown = h('section', { class: 'side-content wide' });

    const form = settingsForm({
        stored: { ownPosters: config.ownPosters || {} },
        list: [
            {
                key: 'ownPosters.enabled',
                label: 'Show them between the titles',
                help: 'In cinema, on the screensaver and on a wall of posters. In cinema only when the poster changes by itself; not on a wall with film cards or artist cards.',
                type: 'switch',
                def: false,
            },
            {
                key: 'ownPosters.every',
                label: 'One after every',
                help: 'On a wall: at most one for this many posters.',
                type: 'number',
                min: 2,
                max: 100,
                def: 10,
                unit: 'titles',
                when: value => value('ownPosters.enabled'),
            },
            {
                key: 'ownPosters.order',
                label: 'Which one',
                type: 'choice',
                options: [
                    ['in-turn', 'In turn, by name'],
                    ['random', 'Any of them'],
                ],
                def: 'in-turn',
                when: value => value('ownPosters.enabled') && pictures.length > 1,
            },
        ],
        onChange: () => tell(),
        save: async draft => {
            await finish(await saveSettings({ ownPosters: draft.ownPosters }));
            changed();
        },
    });

    function tell() {
        fill(
            said,
            form.value('ownPosters.enabled') &&
                !pictures.length &&
                note('There are no pictures yet, so nothing changes on your screens.', {
                    kind: 'warn',
                })
        );
    }

    async function remove({ name }) {
        const sure = await confirm({
            title: `Delete “${name}”?`,
            text: 'It is gone from the disk after this. There is no copy.',
            yes: 'Delete',
            danger: true,
        });
        if (!sure) return;
        await del(`/api/own-posters/${encodeURIComponent(name)}`);
        toast('Deleted');
        await read();
    }

    const line = picture => {
        const image = h('img', {
            class: 'thumb whole',
            src: picture.url,
            alt: '',
            loading: 'lazy',
        });
        image.addEventListener('error', () =>
            image.replaceWith(h('span', { class: 'thumb whole' }, icon('film')))
        );
        return h(
            'li',
            {},
            h(
                'a',
                {
                    class: 'file',
                    href: picture.url,
                    target: '_blank',
                    rel: 'noopener',
                    'aria-label': `Look at ${picture.name}`,
                },
                image,
                h(
                    'span',
                    {},
                    h('b', {}, picture.title),
                    h('span', { class: 'soft small' }, bytes(picture.size))
                )
            ),
            button(`Delete ${picture.name}`, {
                square: true,
                plain: true,
                icon: 'trash',
                onClick: () => remove(picture),
            })
        );
    };

    function draw() {
        fill(list, pictures.map(line));
        list.hidden = !pictures.length;
        // The question which one comes next is only there with more than one
        form.node.refresh();
        tell();
    }
    async function read() {
        ({ pictures } = await get('/api/own-posters'));
        draw();
    }

    const drop = dropZone(shown, {
        title: 'Drop your pictures here',
        help: 'Upright or lying down: a screen always shows all of it.',
        accept: 'image/*',
        onFiles: async all => {
            const good = all.filter(({ name }) => PICTURE.test(name));
            if (good.length < all.length)
                warn(`${plural(all.length - good.length, 'file')} skipped: not a picture`);
            if (!good.length) return;
            await sendFiles(good, { to: '/api/own-posters', drop });
            await read();
        },
    });

    fill(shown, drop, list);
    fill(
        box,
        h(
            'p',
            {},
            'An announcement, the house rules, a poster for your cinema night: only the picture is shown, without any text of a film.'
        ),
        form.node,
        said,
        shown,
        form.bar
    );
    draw();
    return { mayLeave: form.mayLeave, dirty: form.dirty };
}
