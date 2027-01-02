// Library: where the posters come from.
import { h, fill, icon, button, toggle, loading, note, plural, dialog, poster } from './ui.js';
import { get, post, loadSettings } from './api.js';
import { openSearch } from './search.js';
import { mediaServer, romm, turn } from './sources.js';
import { countsOf, howMany, limitsOf, limitsButton, sayOutcome } from './reading.js';
import { local } from './local.js';
import { ownPosters, ownPostersLine } from './own-posters.js';
import { coming } from './coming.js';
import { otherPlayers, otherPlayersLine } from './other-players.js';
// >>> Front Row: the online demo leaves this out, see scripts/build-demo.js
import { livingPosters } from './front-row.js';
// <<< Front Row

const SOURCES = [
    { id: 'plex', title: 'Plex', help: 'Films, series and music', from: ['plex'] },
    { id: 'jellyfin', title: 'Jellyfin', help: 'Also for Emby', from: ['jellyfin'] },
    { id: 'romm', title: 'RomM', help: 'Box art of your games', from: ['romm'] },
    {
        id: 'coming',
        title: 'Coming soon',
        help: 'On its way, from Radarr, Sonarr and Lidarr',
        from: ['radarr', 'sonarr', 'lidarr'],
    },
    { id: 'local', title: 'Your own files', help: 'Posters you upload yourself', from: ['local'] },
];
// Not a source: these are no titles, and they do not count as such
const PLAYERS = {
    id: 'players',
    title: 'Other players',
    help: 'What plays on Kodi, on a player of a home cinema or on one that Home Assistant knows, comes on your screens too',
};
const BETWEEN = {
    id: 'announcements',
    title: 'Announcements',
    help: 'Your own poster once every so many titles',
};
const LIVING = {
    id: 'living',
    title: 'Living Posters',
    help: 'Smoke that drifts, rain that falls, and now and then a great moment',
};
const PARTS = [...SOURCES, BETWEEN, PLAYERS, LIVING];
let livingPart = null; // What makes posters live, when this server has it
const TYPES = [
    ['movie', 'Films'],
    ['series', 'Series'],
    ['game', 'Games'],
    ['music', 'Music'],
];
const typeOf = ({ type }) => (['show', 'tv'].includes(type) ? 'series' : type || 'movie');
const sourceOf = item => {
    const from = String(item.source || item.key || '').toLowerCase();
    return SOURCES.find(one => one.from.some(name => from.startsWith(name)))?.id || 'local';
};
const isOn = (config, id) => {
    if (id === 'coming') return !!config.comingSoon?.enabled;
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
    const next = h(
        'div',
        { class: 'next', hidden: true },
        note('Your posters are here. Now hang up your first screen.', {
            action: button('Add a screen', {
                go: true,
                icon: 'plus',
                onClick: () => app.go('screens/add'),
            }),
        })
    );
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
        next,
        h('div', { class: 'sided' }, list, content)
    );
    /** There are posters, but nothing to show them on: say what comes next */
    let hasScreens = false;
    async function sayNext() {
        if (hasScreens) return;
        if (items.length) {
            const screens = await get('/api/devices').catch(() => null);
            hasScreens = !Array.isArray(screens) || !!screens.length;
        }
        next.hidden = hasScreens || !items.length;
    }
    let form;
    let at;
    let items = [];
    let counts = {};
    let ending;
    let limits = {};
    // After a start Posterrama first reads the library; then the titles come by themselves
    let building = false;
    let again;
    // What the last reading on this page found, such as 300 of 925 films
    let found;

    let livingLine = '';
    async function readLiving() {
        // >>> Front Row: the online demo leaves this out, see scripts/build-demo.js
        livingPart = await livingPosters(app);
        // <<< Front Row
        livingLine = (await livingPart?.line()) || '';
    }

    async function read() {
        const [{ config }, media] = await Promise.all([
            loadSettings(true),
            get('/get-media?includeExtras=false&albums=1').catch(() => []),
            readLiving(),
        ]);
        items = Array.isArray(media) ? media : [];
        limits = limitsOf(config);
        building = media?.status === 'building';
        clearTimeout(again);
        if (building) again = setTimeout(() => list.isConnected && recount(), 2500);
        counts = {};
        for (const item of items) counts[sourceOf(item)] = (counts[sourceOf(item)] || 0) + 1;
        side(config);
        sayNext();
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
            line(
                'titles',
                'All titles',
                building ? 'Reading your library' : plural(items.length, 'title'),
                'library'
            ),
            livingLine && line(LIVING.id, LIVING.title, livingLine, 'film'),
            SOURCES.map(source => {
                const active = isOn(config, source.id);
                const count = counts[source.id];
                const control = toggle(
                    active,
                    async next => {
                        // Afterwards the page is drawn again, so ask before something typed is lost
                        if (form?.mayLeave && !(await form.mayLeave())) return false;
                        if (!(await turn(source.id, next, app, recount))) return false;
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
                            : building
                              ? 'Reading'
                              : 'On, no titles yet',
                    source.id === 'local' ? 'folder' : 'link',
                    control
                );
                link.classList.toggle('off', !active);
                return link;
            }),
            line(BETWEEN.id, BETWEEN.title, ownPostersLine(config), 'bell'),
            line(PLAYERS.id, PLAYERS.title, otherPlayersLine(config), 'link')
        );
    }

    /** After a change: count again and show what is stored now */
    async function refresh() {
        await read();
        await open([root.classList.contains('sub') && at], true);
    }

    /** After reading the library again: only the numbers, or something typed meanwhile is lost */
    async function recount(answer) {
        found = countsOf(answer);
        await read();
        if (at === 'titles')
            await open([root.classList.contains('sub') && at, form?.query?.()], true);
        else await form?.counted?.();
    }

    async function open(next, force) {
        const isThere = one => one.id === next[0] && (one !== LIVING || livingLine);
        const id = PARTS.some(isThere) ? next[0] : 'titles';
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
        const source = PARTS.find(one => one.id === id);
        app.title('library', source?.title);
        const box = h('div', { class: id === 'titles' ? '' : 'side-content' });
        fill(content, loading());
        const options = {
            app,
            sub: next[1],
            // A server shows other choices after saving; your files stay as you were looking at them
            // What was changed while saving would be lost by drawing the page again.
            changed: () =>
                ['local', BETWEEN.id, PLAYERS.id, LIVING.id].includes(id) || form?.ahead?.()
                    ? read()
                    : refresh(),
            counted: recount,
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
        coming,
        local,
        [BETWEEN.id]: ownPosters,
        [PLAYERS.id]: otherPlayers,
        [LIVING.id]: box => livingPart.page(box),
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
            const shown = items.filter(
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
                shown.length === items.length
                    ? `${plural(items.length, 'title')} may come by on your screens.`
                    : `${plural(shown.length, 'title')} of ${items.length.toLocaleString('en-US')}`;
            fill(
                wall,
                shown.slice(0, limit).map(item =>
                    h(
                        'button',
                        {
                            type: 'button',
                            title: `${item.title}${item.year ? ` (${item.year})` : ''}`,
                            onClick: () => about(item),
                        },
                        poster(item)
                    )
                )
            );
            more.hidden = shown.length <= limit;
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
                await recount(answer);
                sayOutcome({ itemCount: items.length, ...answer });
            },
        });
        if (!items.length && building)
            return void fill(
                box,
                h(
                    'div',
                    { class: 'empty', role: 'status' },
                    h('h2', {}, 'Reading your library'),
                    h('p', {}, 'This can take a few minutes. The posters come here by themselves.')
                )
            );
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
        // Said only when a server gave as many as it may
        const most = h('p', { class: 'soft', hidden: true });
        const full = ['plex', 'jellyfin'].some(id =>
            [
                ['movie', 'movies'],
                ['series', 'shows'],
            ].some(
                ([kind, key]) =>
                    items.filter(item => sourceOf(item) === id && typeOf(item) === kind).length >=
                    limits[key]
            )
        );
        const sayMost = () => {
            const many = howMany(found?.available, found?.used);
            most.textContent = many.includes(' of ')
                ? `These are ${many}, picked at random. Each time your library is read others are picked.`
                : `At most ${limits.movies.toLocaleString('en-US')} films and ${limits.shows.toLocaleString('en-US')} series of one server are used at a time. Each time your library is read others are picked.`;
        };
        if (full) {
            most.hidden = false;
            sayMost();
            // What the last reading found is known without reading again
            if (!found?.available)
                get('/api/admin/refresh-media').then(
                    answer => {
                        found = countsOf(answer);
                        sayMost();
                    },
                    () => {}
                );
        }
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
                again,
                limitsButton(recount)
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
            most,
            wall,
            h('div', { class: 'group' }, more)
        );
        draw();
        return {
            query: () => query,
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
        leave: () => {
            clearTimeout(again);
            ending?.();
        },
    };
}

/** A film has a day, which is the same everywhere; an episode has a moment */
const dateOf = date =>
    new Date(date).toLocaleDateString('en-GB', {
        dateStyle: 'long',
        ...(date.length === 10 && { timeZone: 'UTC' }),
    });

/** What is known about one title */
function about(item) {
    const names = list =>
        (list || [])
            .map(one => one.name || one)
            .slice(0, 6)
            .join(', ');
    const source = SOURCES.find(one => one.id === sourceOf(item));
    const line = (label, value) => value && [h('dt', {}, label), h('dd', {}, String(value))];
    const picture = h('div', { class: 'place' }, poster(item));
    const choices = h('div');
    if (item.key)
        livingPart
            ?.film(item, { place: box => fill(picture, box) })
            .then(made => fill(choices, made))
            .catch(() => {});
    dialog({
        title: `${item.title}${item.year ? ` (${item.year})` : ''}`,
        wide: true,
        body: () =>
            h(
                'div',
                { class: 'about-title' },
                picture,
                h(
                    'div',
                    {},
                    item.overview && h('p', {}, item.overview),
                    h(
                        'dl',
                        { class: 'pairs' },
                        line(
                            'From',
                            item.comingSoon && source
                                ? item.source[0].toUpperCase() + item.source.slice(1)
                                : source?.title
                        ),
                        line('Coming on', item.comingSoon && dateOf(item.releaseDate)),
                        line('Artist', item.artist),
                        line('Genres', names(item.genres)),
                        line('Directed by', names(item.directors)),
                        line('With', names(item.cast)),
                        line('Length', item.runtime && `${item.runtime} minutes`),
                        line('Rating', item.rating && ratingOf(Number(item.rating))),
                        line('Age', item.contentRating),
                        line('Quality', item.qualityLabel)
                    ),
                    choices
                )
            ),
    });
}

/** Games have a rating out of 100 */
function ratingOf(rating) {
    return `${(rating > 10 ? rating / 10 : rating).toFixed(1)} of 10`;
}
