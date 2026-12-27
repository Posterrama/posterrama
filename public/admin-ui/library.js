// Library: where the posters come from.
import { h, fill, icon, button, toggle, toast, loading, plural, dialog } from './ui.js';
import { get, post, loadSettings } from './api.js';
import { openSearch } from './search.js';
import { mediaServer, romm, tmdb, turn } from './sources.js';
import { local } from './local.js';

const SOURCES = [
    { id: 'plex', title: 'Plex', help: 'Films, series and music', from: ['plex'] },
    { id: 'jellyfin', title: 'Jellyfin', help: 'Also for Emby', from: ['jellyfin'] },
    { id: 'romm', title: 'RomM', help: 'Box art of your games', from: ['romm'] },
    {
        id: 'tmdb',
        title: 'TMDB and streaming',
        help: 'Popular, new, or on Netflix and others',
        from: ['tmdb', 'streaming'],
    },
    { id: 'local', title: 'Your own files', help: 'Posters you upload yourself', from: ['local'] },
];
const TYPES = [
    ['movie', 'Films'],
    ['series', 'Series'],
    ['game', 'Games'],
    ['music', 'Music'],
];
const typeOf = item => (['show', 'tv'].includes(item.type) ? 'series' : item.type || 'movie');
const sourceOf = item => {
    const from = String(item.source || item.key || '').toLowerCase();
    return SOURCES.find(one => one.from.some(name => from.startsWith(name)))?.id || 'tmdb';
};
const isOn = (config, id) => {
    if (id === 'tmdb') return !!(config.tmdbSource?.enabled || config.streamingSources?.enabled);
    if (id === 'local') return !!config.localDirectory?.enabled;
    return !!(config.mediaServers || []).find(one => one.type === id)?.enabled;
};

export async function show(root, app, path) {
    const list = h('nav', { class: 'side-list', 'aria-label': 'Library' });
    const content = h('div', { class: 'side-body' });
    const up = button('All of Library', {
        square: true,
        plain: true,
        icon: 'back',
        class: 'only-phone',
        onClick: () => app.go('library'),
    });
    fill(
        root,
        h(
            'header',
            { class: 'head' },
            h('div', { class: 'group' }, up, h('h1', {}, 'Library')),
            h(
                'div',
                { class: 'actions' },
                button('Search', { icon: 'search', onClick: () => openSearch(app) })
            )
        ),
        h('div', { class: 'sided' }, list, content)
    );
    let form;
    let at;
    let items = [];
    let counts = {};
    let ending;

    async function read() {
        const [{ config }, media] = await Promise.all([
            loadSettings(true),
            get('/get-media?includeExtras=false').catch(() => []),
        ]);
        items = Array.isArray(media) ? media : [];
        counts = {};
        for (const item of items) counts[sourceOf(item)] = (counts[sourceOf(item)] || 0) + 1;
        side(config);
        return config;
    }

    function side(config) {
        const line = (id, title, help, glyph, extra) => {
            const link = h(
                'a',
                { href: `#library/${id}`, 'data-id': id },
                icon(glyph),
                h('span', {}, h('b', {}, title), h('span', { class: 'soft small' }, help))
            );
            if (id === at) link.setAttribute('aria-current', 'page');
            return h('div', { class: 'side-line' }, link, extra);
        };
        fill(
            list,
            line('titles', 'All titles', plural(items.length, 'title'), 'library'),
            SOURCES.map(source => {
                const active = isOn(config, source.id);
                const count = counts[source.id];
                const control = toggle(
                    active,
                    async next => {
                        if (!(await turn(source.id, next, app))) return false;
                        await refresh();
                        return true;
                    },
                    { 'aria-label': `Use ${source.title}` }
                );
                const link = line(
                    source.id,
                    source.title,
                    !active
                        ? source.help
                        : count
                          ? plural(count, 'title')
                          : source.id === 'romm'
                            ? 'On, for a wall with only games'
                            : 'On, no titles yet',
                    source.id === 'local' ? 'folder' : 'link',
                    control
                );
                link.classList.toggle('off', !active);
                return link;
            })
        );
    }

    /** After a change: count again and show what is stored now */
    async function refresh() {
        await read();
        await open([root.classList.contains('sub') && at], true);
    }

    async function open(next, force) {
        const id = SOURCES.some(one => one.id === next[0]) ? next[0] : 'titles';
        // On a phone this is either the list or one part
        root.classList.toggle('sub', !!next[0]);
        up.hidden = !next[0];
        if (id === at && !force) return form?.open?.(next[1]);
        if (!force && form?.mayLeave && !(await form.mayLeave()))
            return history.replaceState(null, '', `#library/${at}`);
        at = id;
        form = undefined;
        ending?.();
        ending = undefined;
        for (const link of list.querySelectorAll('a'))
            if (link.dataset.id === id) link.setAttribute('aria-current', 'page');
            else link.removeAttribute('aria-current');
        const source = SOURCES.find(one => one.id === id);
        const box = h('div', { class: id === 'titles' ? '' : 'side-content' });
        fill(content, loading());
        const options = {
            app,
            sub: next[1],
            // A server shows other choices after saving; your files stay as you were looking at them
            changed: id === 'local' ? read : refresh,
        };
        const made = await PAGES[id](box, options);
        if (at !== id) return made?.end?.();
        form = made;
        ending = made?.end;
        fill(
            content,
            source &&
                h(
                    'div',
                    { class: 'side-title' },
                    h('h2', {}, source.title),
                    h('p', { class: 'soft' }, source.help)
                ),
            box
        );
        if (!force) window.scrollTo(0, 0);
    }

    const PAGES = {
        titles,
        plex: (box, options) => mediaServer(box, 'plex', options),
        jellyfin: (box, options) => mediaServer(box, 'jellyfin', options),
        romm,
        tmdb,
        local,
    };

    /** The wall with everything that may be shown */
    function titles(box, { sub = '' }) {
        let query = sub;
        let type = '';
        let from = '';
        let limit = 120;
        const wall = h('div', { class: 'posters titles' });
        const said = h('p', { class: 'soft', role: 'status' });
        const more = button('Show more', {
            onClick: () => {
                limit += 240;
                draw();
            },
        });
        const draw = () => {
            const words = query.toLowerCase().split(/\s+/).filter(Boolean);
            const found = items.filter(
                item =>
                    (!type || typeOf(item) === type) &&
                    (!from || sourceOf(item) === from) &&
                    words.every(word =>
                        `${item.title} ${item.year || ''} ${(item.genres || []).map(one => one.name || one).join(' ')}`
                            .toLowerCase()
                            .includes(word)
                    )
            );
            said.textContent =
                found.length === items.length
                    ? `${plural(items.length, 'title')} may come by on your screens.`
                    : `${plural(found.length, 'title')} of ${items.length.toLocaleString('en-US')}`;
            fill(
                wall,
                found.slice(0, limit).map(item =>
                    h(
                        'button',
                        {
                            type: 'button',
                            title: `${item.title}${item.year ? ` (${item.year})` : ''}`,
                            onClick: () => about(item),
                        },
                        picture(item)
                    )
                )
            );
            more.hidden = found.length <= limit;
        };
        const chips = (options, get, set) =>
            options.length > 1 &&
            h(
                'div',
                { class: 'chips' },
                options.map(([id, label, count]) =>
                    h(
                        'button',
                        {
                            type: 'button',
                            class: 'chip',
                            'aria-pressed': String(get() === id),
                            onClick: event => {
                                set(get() === id ? '' : id);
                                for (const one of event.currentTarget.parentNode.children)
                                    one.setAttribute(
                                        'aria-pressed',
                                        String(one === event.currentTarget && get() === id)
                                    );
                                limit = 120;
                                draw();
                            },
                        },
                        label,
                        h('span', { class: 'n' }, count.toLocaleString('en-US'))
                    )
                )
            );
        const again = button('Read again', {
            icon: 'reload',
            onClick: async () => {
                const answer = await post('/api/admin/refresh-media');
                await refresh();
                toast(`Read again: ${plural(answer?.itemCount ?? items.length, 'title')}`);
            },
        });
        if (!items.length)
            return void fill(
                box,
                h(
                    'div',
                    { class: 'empty' },
                    h('h2', {}, 'No posters yet'),
                    h(
                        'p',
                        {},
                        'Choose where they come from. Posterrama only reads your library and never changes anything in it.'
                    ),
                    h(
                        'div',
                        { class: 'group' },
                        SOURCES.map((one, i) =>
                            button(one.title, {
                                go: !i,
                                onClick: () => app.go(`library/${one.id}`),
                            })
                        )
                    ),
                    h('div', {}, again)
                )
            );
        const sources = SOURCES.filter(one => counts[one.id]).map(one => [
            one.id,
            one.title,
            counts[one.id],
        ]);
        const types = TYPES.map(([id, label]) => [
            id,
            label,
            items.filter(item => typeOf(item) === id).length,
        ]).filter(one => one[2]);
        fill(
            box,
            h(
                'div',
                { class: 'finder' },
                h('input', {
                    type: 'search',
                    class: 'input',
                    value: query,
                    placeholder: 'Search by title, year or genre',
                    'aria-label': 'Search titles',
                    onInput: event => {
                        query = event.target.value.trim();
                        limit = 120;
                        draw();
                    },
                }),
                again
            ),
            chips(
                sources,
                () => from,
                next => (from = next)
            ),
            chips(
                types,
                () => type,
                next => (type = next)
            ),
            said,
            wall,
            h('div', { class: 'group' }, more)
        );
        draw();
        return {
            /** Search for something else: #library/titles/<words> */
            open: (next = '') => {
                query = next;
                box.querySelector('input').value = next;
                draw();
            },
        };
    }

    await read();
    await open(path);
    return {
        open,
        dirty: () => !!form?.dirty?.(),
        mayLeave: async () => !form?.mayLeave || form.mayLeave(),
        leave: () => ending?.(),
    };
}

const picture = item => {
    const image = h('img', {
        src: item.posterUrl || item.thumbnailUrl,
        alt: item.title,
        loading: 'lazy',
        decoding: 'async',
    });
    image.addEventListener('error', () =>
        image.replaceWith(h('span', { class: 'poster none' }, item.title))
    );
    return image;
};

/** What is known about one title */
function about(item) {
    const names = list =>
        (list || [])
            .map(one => one.name || one)
            .slice(0, 6)
            .join(', ');
    const source = SOURCES.find(one => one.id === sourceOf(item));
    const line = (label, value) => value && [h('dt', {}, label), h('dd', {}, String(value))];
    dialog({
        title: `${item.title}${item.year ? ` (${item.year})` : ''}`,
        wide: true,
        body: () =>
            h(
                'div',
                { class: 'about-title' },
                picture(item),
                h(
                    'div',
                    {},
                    item.overview && h('p', {}, item.overview),
                    h(
                        'dl',
                        { class: 'pairs' },
                        line('From', source?.title),
                        line('Genres', names(item.genres)),
                        line('Directed by', names(item.directors)),
                        line('With', names(item.cast)),
                        line('Length', item.runtime && `${item.runtime} minutes`),
                        line('Rating', item.rating && `${Number(item.rating).toFixed(1)} of 10`),
                        line('Age', item.contentRating),
                        line('Quality', item.qualityLabel)
                    )
                )
            ),
    });
}
