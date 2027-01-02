// Search through every setting, action and title, by what it is called and what it does.
import { h, fill, icon, dialog, toast } from './ui.js';
import { allLookFields, MODES, GROUPS, shownIn } from './look-settings.js';
import { allSystemFields, topicsOf } from './system-settings.js';
import { getPath, describe } from './fields.js';
import { get, loadSettings } from './api.js';
import * as account from './account.js';
import { askLimits } from './reading.js';
import { topics as helpTopics } from './help.js';
// >>> Front Row: the online demo leaves this out, see scripts/build-demo.js
import { setLiving } from './look-settings.js';
import { livingPosters } from './front-row.js';
// <<< Front Row

const words = text =>
    String(text || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/colour/g, 'color');

// Words people may type that are not on the screen
const ALSO = {
    'library/plex':
        'plex server token movies series music albums collections playlists christmas genre rating year quality filter',
    'library/jellyfin':
        'jellyfin emby server api key movies series collections box sets playlists christmas genre rating year quality filter',
    'library/romm': 'romm games roms platforms console box art',
    'library/coming': 'radarr sonarr lidarr albums upcoming calendar release premiere expected new',
    'library/local':
        'own files local directory upload posterpack folder motion video backup export download',
    'library/announcements':
        'announcement own poster custom picture house rules cinema night message between titles every order random upload',
    'library/players':
        'kodi xbmc home assistant now playing media player apple tv chromecast sonos speaker music token watching home cinema theater high end kaleidescape strato zidoo dune hd',
    screens: 'devices displays tv pair register pairing code power remote reload mode override',
    'screens/profiles': 'profiles groups rooms',
    'screens/film-night':
        'cinema movie night evening trailer intermission pause coming soon now showing schedule start time',
};

const PAGES = [
    ['screens', 'Your screens', 'Screens', 'screens'],
    ['screens/add', 'Add a screen', 'Screens', 'plus'],
    ['screens/profiles', 'Profiles: another look for some screens', 'Screens', 'look'],
    ['screens/film-night', 'Film night: an evening at the cinema', 'Screens', 'film'],
    ['library/plex', 'Plex', 'Library', 'library'],
    ['library/jellyfin', 'Jellyfin', 'Library', 'library'],
    ['library/romm', 'RomM (games)', 'Library', 'library'],
    ['library/coming', 'Coming soon, from Radarr, Sonarr and Lidarr', 'Library', 'library'],
    ['library/local', 'Your own files', 'Library', 'library'],
    [
        'library/announcements',
        'Announcements: your own poster between the titles',
        'Library',
        'library',
    ],
    [
        'library/players',
        'Other players: Kodi, Home Assistant, Kaleidescape, Zidoo and more',
        'Library',
        'library',
    ],
];

const ACTIONS = [
    ['Change password', 'login account security', account.changePassword, 'lock'],
    ['Two-step login', '2fa totp authenticator code security', account.twoStep, 'lock'],
    ['Change photo', 'avatar picture profile', account.changePhoto, 'user'],
    ['Light or dark', 'theme night day appearance', account.theme, 'look'],
    [
        'Which titles come by, and how many',
        'maximum limit library count random number films series at a time minimum only rated from rating score rotten tomatoes',
        () => askLimits(),
        'library',
        'Library',
    ],
    ['Report a problem', 'bug issue support help', account.report, 'help'],
];

/** The names of what can be chosen, so “film grain” finds the effect on the poster */
const choices = ({ options }) =>
    (Array.isArray(options) ? options : [])
        .flatMap(one => (one.options ? one.options : [one]))
        .map(([, label]) => label)
        .join(' ');

function all({ config, ...about }) {
    const list = [];
    for (const [path, label, where, glyph] of PAGES)
        list.push({ label, where, glyph, text: words(`${label} ${ALSO[path]}`), path, main: true });
    for (const topic of topicsOf(about))
        list.push({
            label: topic.title,
            where: 'System',
            glyph: 'system',
            text: words(`${topic.title} ${topic.help} ${topic.also}`),
            path: `system/${topic.id}`,
            main: true,
        });
    for (const [label, also, run, glyph, where = 'Account'] of ACTIONS)
        list.push({
            label,
            where,
            glyph,
            text: words(`${label} ${also}`),
            run,
            main: true,
        });
    const add = (field, where, path, topic) =>
        list.push({
            field,
            topic,
            label: field.label,
            where,
            path,
            glyph: path.split('/')[0],
            text: words(
                `${field.label} ${field.help} ${topic.title} ${choices(field)} ${field.key.replace(/([A-Z.])/g, ' $1')}`
            ),
            key: field.key,
            value: describe(
                field,
                shownIn(field, key => {
                    const stored = getPath(config, key);
                    return key === field.key && field.read ? field.read(stored) : stored;
                })
            ),
        });
    const nameIn = (names, id) => names.find(one => one[0] === id)[1];
    for (const { mode, topic, field } of allLookFields()) {
        if (topic.isThere?.() === false) continue;
        const where = [nameIn(MODES, mode), nameIn(GROUPS, topic.group), topic.title];
        add(field, [...new Set(where)].join(' › '), `look/${topic.id}/${mode}`, topic);
    }
    for (const { topic, field } of allSystemFields())
        add(field, `System › ${topic.title}`, `system/${topic.id}`, topic);
    return list;
}

/** Best matches first: at the start of the name, then in the name, then anywhere */
export function find(list, query) {
    const parts = words(query).split(/\s+/).filter(Boolean);
    if (!parts.length) return [];
    return list
        .map(item => {
            const name = words(item.label);
            let score = 0;
            for (const part of parts) {
                if (name.startsWith(part)) score += 6;
                else if (name.includes(` ${part}`)) score += 4;
                else if (name.includes(part)) score += 3;
                else if (item.text.includes(` ${part}`) || item.text.startsWith(part)) score += 2;
                else if (part.length > 2 && item.text.includes(part)) score += 1;
                else return null;
            }
            return { item, score: score + (item.main ? 1.5 : 0) };
        })
        .filter(Boolean)
        .sort((a, b) => b.score - a.score)
        .map(one => one.item);
}

/** Show a setting that search found: bring it into view and mark it for a moment */
export function reveal(key) {
    const line = document.querySelector(`#main [data-key="${CSS.escape(key)}"]`);
    if (!line || line.hidden) return false;
    line.scrollIntoView({ block: 'center' });
    line.classList.add('found');
    setTimeout(() => line.classList.remove('found'), 2500);
    // Not the plus and minus around a number: those are only for the mouse
    line.querySelector(
        ':is(button, input, textarea, [tabindex="0"]):not([tabindex="-1"], :disabled)'
    )?.focus({ preventScroll: true });
    return true;
}

/**
 * A setting that does not matter now is not on its page. What decides that: { item, off }, where
 * off says that it is a switch that has to be turned on (true) or off (false).
 */
export function blocker(list, item, config) {
    let last;
    const seen = new Set();
    for (let now = item; now && !seen.has(now);) {
        seen.add(now);
        // The last setting that was looked at gave the answer
        let key;
        const value = asked => {
            key = asked;
            const field = list.find(one => one.key === asked)?.field;
            const stored = getPath(config, asked) ?? field?.def;
            return field?.read ? field.read(stored) : stored;
        };
        const shown = [now.topic, now.field].every(one => !one?.when || one.when(value));
        if (shown) break;
        const same = list.filter(one => one.key === key);
        const next = same.find(one => one.path === now.path) || same[0];
        if (!next) break;
        last = {
            item: next,
            ...(next.field.type === 'switch' && { off: !value(key) }),
        };
        now = next;
    }
    return last;
}

/** Go to a setting, or to the one that hides it. The page may still have to load. */
function goTo(app, item, list, config) {
    const from = location.hash;
    app.go(item.path);
    const there = location.hash;
    let tries = 0;
    let hidden = 0;
    let asked = false;
    let waited = 0;
    const wait = setInterval(() => {
        // Somebody went on to another page, or this one does not open
        if (location.hash !== there || ++waited > 600) return clearInterval(wait);
        // First the answer to the question about changes that are not saved
        if (document.querySelector('dialog[open]')) return void (asked = true);
        if (reveal(item.key)) return clearInterval(wait);
        if (document.querySelector('#main .loading')) return;
        if (document.querySelector(`#main [data-key="${CSS.escape(item.key)}"]`)) hidden++;
        const why = blocker(list, item, config);
        if (hidden < 3 && ++tries < (why ? 12 : 30)) return;
        clearInterval(wait);
        // The answer was to stay
        if (asked && from === there) return;
        const name = `“${item.label}”`;
        if (!why) return void toast(`${name} belongs to another choice, so it is not shown now`);
        const first = `“${why.item.label}”`;
        toast(
            why.off === undefined
                ? `${name} belongs to another choice at ${first}`
                : `Turn ${first} ${why.off ? 'on' : 'off'} first to see ${name}`,
            { time: 9000 }
        );
        if (why.item.path !== item.path) app.go(why.item.path);
        let more = 0;
        const again = setInterval(() => {
            if (reveal(why.item.key) || ++more > 30) clearInterval(again);
        }, 100);
    }, 100);
}

export async function openSearch(app) {
    const settings = await loadSettings().catch(() => ({ config: {} }));
    const { config } = settings;
    // >>> Front Row: the online demo leaves this out, see scripts/build-demo.js
    const living = !!(await livingPosters(app));
    setLiving(living);
    // <<< Front Row
    const list = all(settings);
    // >>> Front Row: the online demo leaves this out, see scripts/build-demo.js
    if (living)
        list.push({
            label: 'Living Posters: which posters move by themselves',
            where: 'Library',
            glyph: 'library',
            text: words(
                'living posters moving motion alive rain smoke great moment effect animate'
            ),
            path: 'library/living',
            main: true,
        });
    // <<< Front Row
    let titles = [];
    let screens = [];
    let help = [];
    let found = [];
    let at = 0;
    let show = () => {};
    get('/api/devices')
        .then(devices => {
            screens = (Array.isArray(devices) ? devices : [])
                .filter(one => one.name)
                .map(one => ({
                    label: one.name,
                    where: one.location ? `Your screens › ${one.location}` : 'Your screens',
                    glyph: 'screens',
                    text: words(`${one.name} ${one.location || ''} screen`),
                    path: `screens/${encodeURIComponent(one.id)}`,
                    main: true,
                }));
            show();
        })
        .catch(() => {});
    helpTopics()
        .then(topics => {
            help = topics.map(one => ({
                label: one.title,
                where: 'Help',
                glyph: 'help',
                text: words(`${one.title} ${one.sub} ${one.also} help how`),
                path: `help/${one.id}`,
            }));
            show();
        })
        .catch(() => {});
    get('/get-media?includeExtras=false')
        .then(media => {
            const known = new Map();
            for (const item of Array.isArray(media) ? media : [])
                if (item.title && !known.has(item.title))
                    known.set(item.title, {
                        label: item.title,
                        where: 'In your library',
                        glyph: 'library',
                        text: words(`${item.title} ${item.year || ''}`),
                        path: `library/titles/${encodeURIComponent(item.title.replace(/\//g, ' '))}`,
                        value: item.year ? String(item.year) : '',
                    });
            titles = [...known.values()];
            show();
        })
        .catch(() => {});
    await dialog({
        title: 'Search',
        body: close => {
            const results = h('div', { class: 'results', role: 'listbox', id: 'search-results' });
            const input = h('input', {
                class: 'input',
                type: 'search',
                placeholder: 'A setting, a screen or a film',
                'aria-label': 'Search settings, screens and titles',
                'aria-controls': 'search-results',
                autofocus: true,
                onInput: () => {
                    at = 0;
                    draw();
                },
            });
            const pick = item => {
                close();
                if (item.run) return item.run(app);
                if (item.key) return goTo(app, item, list, config);
                app.go(item.path);
            };
            const draw = () => {
                const query = input.value.trim();
                // Settings first; of a large library only the best matches
                found = query
                    ? [
                          ...find([...screens, ...list], query).slice(0, 40),
                          ...find(help, query).slice(0, 5),
                          ...find(titles, query).slice(0, 8),
                      ]
                    : list.filter(item => item.main);
                fill(
                    results,
                    found.map((item, i) =>
                        h(
                            'button',
                            {
                                type: 'button',
                                role: 'option',
                                id: `result-${i}`,
                                tabindex: '-1',
                                'aria-selected': String(i === at),
                                onClick: () => pick(item),
                                onPointermove: () => {
                                    if (at !== i) mark(i);
                                },
                            },
                            icon(item.glyph),
                            h(
                                'span',
                                { class: 'what' },
                                h('b', {}, item.label),
                                h('span', { class: 'soft small' }, item.where)
                            ),
                            item.value && h('span', { class: 'soft small value' }, item.value)
                        )
                    ),
                    !found.length &&
                        h('p', { class: 'soft' }, `Nothing found for “${query}”. Try another word.`)
                );
                input.setAttribute('aria-activedescendant', found.length ? `result-${at}` : '');
            };
            const mark = i => {
                at = i;
                [...results.children].forEach((node, n) =>
                    node.setAttribute('aria-selected', String(n === at))
                );
                input.setAttribute('aria-activedescendant', `result-${at}`);
            };
            input.addEventListener('keydown', event => {
                const by = { ArrowDown: 1, ArrowUp: -1 }[event.key];
                if (by && found.length) {
                    event.preventDefault();
                    mark((at + by + found.length) % found.length);
                    results.children[at].scrollIntoView({ block: 'nearest' });
                } else if (event.key === 'Enter' && found[at]) {
                    event.preventDefault();
                    pick(found[at]);
                }
            });
            show = () => input.value.trim() && draw();
            draw();
            return h('div', { class: 'form' }, input, results);
        },
    });
}
