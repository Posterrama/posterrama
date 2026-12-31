// The frame around the pages: navigation, search and the account menu.
import { h, fill, icon, button, menu, loading, fail } from './ui.js';
import { loadSettings, on, isRestarting } from './api.js';
import { openSearch } from './search.js';
import { watchNotices } from './notices.js';
import * as account from './account.js';

const PAGES = [
    { id: 'screens', label: 'Screens', load: () => import('./screens.js') },
    { id: 'look', label: 'Look', load: () => import('./look.js') },
    { id: 'library', label: 'Library', load: () => import('./library.js') },
    { id: 'system', label: 'System', load: () => import('./system.js') },
    { id: 'help', label: 'Help', load: () => import('./help.js') },
];

// Addresses from before 5.0 that people may have saved
const OLD = {
    devices: 'screens',
    'device-settings': 'screens',
    dashboard: 'screens',
    display: 'look',
    plex: 'library/plex',
    jellyfin: 'library/jellyfin',
    romm: 'library/romm',
    tmdb: 'library',
    streaming: 'library',
    local: 'library/local',
    'media-sources': 'library',
    operations: 'system',
    performance: 'system/performance',
};

const main = document.getElementById('main');
const nav = document.getElementById('nav');
const items = new Map();
let current; // { page, view }
let here = '';
let naming; // the page that is open or being opened
let turn = 0;

const app = {
    version: document.body.dataset.version,
    go(path) {
        if (`#${path}` === location.hash) route();
        else location.hash = path;
    },
    /** The name of this tab in the browser: the part of the page first, as that tells tabs apart */
    title(page, part) {
        if (page !== naming) return;
        const { label } = PAGES.find(one => one.id === page);
        document.title = [part, label, 'Posterrama'].filter(Boolean).join(' · ');
    },
    /** A small number next to a page, such as changes that are not saved */
    badge(id, count, title = '') {
        const mark = items.get(id)?.querySelector('.count');
        if (!mark) return;
        mark.hidden = !count;
        mark.textContent = count || '';
        mark.title = title;
        mark.setAttribute('aria-label', title);
    },
};

function buildNav() {
    const extra = (label, glyph, props) =>
        h(
            'button',
            { type: 'button', class: 'nav-item extra', title: label, ...props },
            icon(glyph),
            h('span', {}, label)
        );
    const search = extra('Search', 'search', { onClick: () => openSearch(app) });
    const me = extra('Account', 'user', {
        'aria-haspopup': 'menu',
        onClick: () => menu(me, accountMenu()),
    });
    const links = PAGES.map(({ id, label }) => {
        const link = h(
            'a',
            { class: 'nav-item', href: `#${id}`, title: label },
            icon(id),
            h('span', {}, label),
            h('span', { class: 'count', hidden: true })
        );
        items.set(id, link);
        return link;
    });
    const help = links.pop();
    fill(
        nav,
        h(
            'a',
            { class: 'brand', href: '#screens' },
            h('img', { src: '/icons/posterrama-icon.svg', alt: '' }),
            h('span', {}, 'Posterrama')
        ),
        links,
        h(
            'div',
            { class: 'nav-foot' },
            help,
            search,
            me,
            h('div', { class: 'version extra' }, `Version ${app.version}`)
        )
    );
    account.photo().then(url => {
        if (url)
            me.querySelector('.icon').replaceWith(h('img', { class: 'avatar', src: url, alt: '' }));
    });
}

function accountMenu() {
    return [
        { label: 'Password', icon: 'lock', run: account.changePassword },
        { label: 'Two-step login', icon: 'check', run: account.twoStep },
        { label: 'Photo', icon: 'user', run: account.changePhoto },
        { label: 'Light or dark', icon: 'look', run: account.theme },
        'line',
        { label: 'Log', icon: 'list', run: () => app.go('system/logs') },
        { label: 'Performance', icon: 'gauge', run: () => app.go('system/performance') },
        { label: 'API for developers', icon: 'link', href: '/api-docs', blank: true },
        {
            label: 'Posterrama on GitHub',
            icon: 'open',
            href: 'https://github.com/Posterrama/posterrama',
            blank: true,
        },
        { label: 'Report a problem', icon: 'help', run: () => account.report(app) },
        'line',
        { label: 'Restart Posterrama', icon: 'reload', run: account.askRestart },
        { label: 'Log out', icon: 'out', run: account.logout },
    ];
}

/** What is after # in the address; as it is when it cannot be decoded, such as “100% Wolf” */
function address() {
    const text = location.hash.slice(1);
    try {
        return decodeURIComponent(text);
    } catch (_) {
        return text;
    }
}

async function route() {
    const hash = address().replace(/^\/+/, '');
    const [first, ...rest] = hash.split('/');
    const id = PAGES.some(page => page.id === first) ? first : null;
    if (!id) {
        const next =
            OLD[hash.replace(/^section-/, '')] || OLD[first.replace(/^section-/, '')] || 'screens';
        history.replaceState(null, '', `${location.pathname}${location.search}#${next}`);
        return route();
    }
    if (current?.page === id && current.view.open) {
        const { view } = current;
        const asked = location.hash;
        try {
            await view.open(rest);
            here = location.hash;
            // What was pressed is gone now: the keyboard goes on in the new part
            if (current?.view === view && document.activeElement === document.body)
                main.focus({ preventScroll: true });
        } catch (error) {
            // Somebody can have gone on to another page by now
            if (current?.view !== view || location.hash !== asked) return;
            if (error.silent) return;
            view.leave?.();
            current = undefined;
            notOpened(id, error);
        }
        return;
    }
    const mine = ++turn;
    if (current?.view.dirty?.() && !(await current.view.mayLeave())) {
        if (mine === turn) history.replaceState(null, '', here);
        return;
    }
    if (mine !== turn) return;
    current?.view.leave?.();
    current = undefined;
    for (const [name, link] of items) {
        if (name === id) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
    }
    const page = PAGES.find(one => one.id === id);
    naming = id;
    app.title(id);
    // Not over the page of a later turn: another page may be open by then
    const wait = setTimeout(() => mine === turn && fill(main, loading()), 200);
    try {
        const module = await page.load().catch(error => {
            // The words of the browser are about modules, and differ from one to the next
            if (!(error instanceof TypeError)) throw error;
            throw new Error('Posterrama does not answer. Is it running?', { cause: error });
        });
        if (mine !== turn) return;
        const root = h('div', { style: { display: 'contents' } });
        const view = (await module.show(root, app, rest)) || {};
        clearTimeout(wait);
        if (mine !== turn) return view.leave?.();
        fill(main, root);
        window.scrollTo(0, 0);
        current = { page: id, view };
        here = location.hash;
        view.shown?.();
    } catch (error) {
        clearTimeout(wait);
        if (mine !== turn || error.silent) return;
        notOpened(id, error);
    }
}

function notOpened(id, error) {
    console.error(error);
    fill(
        main,
        h(
            'div',
            { class: 'body' },
            h(
                'div',
                { class: 'empty' },
                h('h1', {}, `${PAGES.find(one => one.id === id).label} could not be opened`),
                h('p', { class: 'soft' }, error.message),
                button('Try again', { go: true, onClick: () => route() })
            )
        )
    );
}

window.addEventListener('hashchange', () => {
    // A dialog belongs to the page it was opened on, also when Back is pressed
    if (!isRestarting())
        for (const one of [...document.querySelectorAll('dialog[open]')].reverse()) one.close();
    route();
});
window.addEventListener('beforeunload', event => {
    if (isRestarting()) return;
    if (current?.view.dirty?.() || items.get('look')?.querySelector('.count')?.hidden === false)
        event.preventDefault();
});
window.addEventListener('keydown', event => {
    const typing = /^(input|textarea|select)$/i.test(event.target.tagName);
    if (((event.metaKey || event.ctrlKey) && event.key === 'k') || (event.key === '/' && !typing)) {
        if (document.querySelector('dialog[open]')) return;
        event.preventDefault();
        openSearch(app);
    }
});

// Not a real jump: the part after # in the address is the page
document.querySelector('.skip').addEventListener('click', event => {
    event.preventDefault();
    main.focus();
    main.scrollIntoView();
});

buildNav();
loadSettings().catch(fail);
watchNotices(list => app.badge('screens', list.length, `${list.length} things to look at`));
on('config-updated', () => loadSettings(true).catch(() => {}));
/** A new screen shows a code to scan; that opens the admin with the id of the screen */
async function scanned() {
    const query = new URLSearchParams(location.search);
    const id = query.get('device-id');
    if (query.get('auto-register') !== 'true' || !id) return;
    history.replaceState(null, '', '/admin#screens');
    const { add } = await import('./screen-tools.js');
    const added = await add(id);
    if (added && current?.page === 'screens') app.go(`screens/${added}`);
}

route().then(scanned).catch(fail);
