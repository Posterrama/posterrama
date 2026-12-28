// Search through every setting, action and title, by what it is called and what it does.
import { h, fill, icon, dialog } from './ui.js';
import { allLookFields, MODES } from './look-settings.js';
import { allSystemFields, TOPICS as SYSTEM } from './system-settings.js';
import { getPath, describe } from './fields.js';
import { get, loadSettings } from './api.js';
import * as account from './account.js';
import { askLimits } from './reading.js';

const words = text =>
    String(text || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/colour/g, 'color');

// Words people may type that are not on the screen
const ALSO = {
    'library/plex': 'plex server token movies series music albums genre rating year quality filter',
    'library/jellyfin':
        'jellyfin emby server api key movies series genre rating year quality filter',
    'library/romm': 'romm games roms platforms console box art',
    'library/tmdb':
        'tmdb streaming netflix disney prime hbo hulu apple paramount crunchyroll popular trailer key',
    'library/coming': 'radarr sonarr upcoming calendar release premiere expected new',
    'library/local':
        'own files local directory upload posterpack folder motion video backup export download',
    'library/announcements':
        'announcement own poster custom picture house rules cinema night message between titles every order random upload',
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
    ['library/tmdb', 'TMDB and streaming services', 'Library', 'library'],
    ['library/coming', 'Coming soon, from Radarr and Sonarr', 'Library', 'library'],
    ['library/local', 'Your own files', 'Library', 'library'],
    [
        'library/announcements',
        'Announcements: your own poster between the titles',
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
        'How many films and series at a time',
        'maximum limit library titles count random number',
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

function all(config) {
    const list = [];
    for (const [path, label, where, glyph] of PAGES)
        list.push({ label, where, glyph, text: words(`${label} ${ALSO[path]}`), path, main: true });
    for (const topic of SYSTEM)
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
    const add = (field, where, path, more) =>
        list.push({
            label: field.label,
            where,
            path,
            glyph: path.split('/')[0],
            text: words(
                `${field.label} ${field.help} ${more} ${choices(field)} ${field.key.replace(/([A-Z.])/g, ' $1')}`
            ),
            key: field.key,
            value: describe(
                field,
                field.read ? field.read(getPath(config, field.key)) : getPath(config, field.key)
            ),
        });
    for (const { mode, topic, field } of allLookFields())
        add(
            field,
            `${MODES.find(one => one[0] === mode)[1]} › ${topic.title}`,
            `look/${topic.id}/${mode}`,
            topic.title
        );
    for (const { topic, field } of allSystemFields())
        add(field, `System › ${topic.title}`, `system/${topic.id}`, topic.title);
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

export async function openSearch(app) {
    const { config } = await loadSettings().catch(() => ({ config: {} }));
    const list = all(config);
    let titles = [];
    let found = [];
    let at = 0;
    let show = () => {};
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
                        path: `library/titles/${item.title.replace(/\//g, ' ')}`,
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
                placeholder: 'A setting or a film, such as clock or backup',
                'aria-label': 'Search settings and titles',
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
                app.go(item.path);
                if (!item.key) return;
                // The page may still have to load
                let tries = 0;
                const wait = setInterval(() => {
                    if (reveal(item.key) || ++tries > 30) clearInterval(wait);
                }, 100);
            };
            const draw = () => {
                const query = input.value.trim();
                // Settings first; of a large library only the best matches
                found = query
                    ? [...find(list, query).slice(0, 40), ...find(titles, query).slice(0, 8)]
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
