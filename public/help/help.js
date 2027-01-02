// The help: makes pages of the text in help.html. The admin does that in the browser, and
// scripts/build-help.js for posterrama.app/help. So everything here goes from text to text.

const plain = html =>
    html
        .replace(/<(?:figure|pre)\b[^]*?<\/(?:figure|pre)>/g, ' ')
        .replace(/<\/(?:p|h3|li|dt|dd|summary)>/g, ' · ')
        .split(/<[^>]+>/)
        .join('')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')
        .replace(/\s+/g, ' ')
        .replace(/(?: ·)+ /g, ' · ')
        .replace(/ · $/, '')
        .trim();

export const escape = text => String(text).replace(/[&<>"]/g, one => `&#${one.charCodeAt(0)};`);

/** The topics, in the order of the file */
export function read(html) {
    return [...html.matchAll(/<section ([^>]*)>([^]*?)<\/section>/g)].map(([, head, body]) => {
        const about = Object.fromEntries(
            [...head.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, value])
        );
        const [, title] = /<h2>([^]*?)<\/h2>/.exec(body);
        const text = body.replace(/<h2>[^]*?<\/h2>\s*/, '').trim();
        return {
            id: about.id,
            group: about['data-group'],
            sub: about['data-sub'],
            also: about['data-also'],
            title,
            body: text,
            words: plain(text),
        };
    });
}

const groupsOf = topics => [...new Set(topics.map(one => one.group))];

/* What most people come for, with a picture */
const FIRST = [
    ['tv-app', 'Put the app on your TV', 'tv-app.webp'],
    ['start', 'Your first steps', 'screens.webp'],
    ['cinema', 'Make it look like a cinema', 'cinema.webp'],
];

/**
 * How the links go, which differs between the admin and the website.
 * @typedef {object} Ways
 * @property {(id: string) => string} topic - The address of a topic; that of the start without one
 * @property {string} pictures - The folder with the pictures
 * @property {(path: string) => string} [admin] - The address of a page of the admin, when it is here
 * @property {string} address - Of this Posterrama
 * @property {string} [films] - The folder with the films; on the website when it is not said
 */

/* The films are on the website, so that Posterrama itself stays small */
const FILMS = 'https://posterrama.app/help/films/';
const PLAY =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5.7c0-1.2 1.3-1.9 2.3-1.3l10 6.3c1 .6 1 2 0 2.6l-10 6.3c-1 .6-2.3-.1-2.3-1.3z" /></svg>';
const hasFilm = topic => topic.body.includes('href="film/');

/** The text of a topic, with links that work here */
function textOf(topic, ways) {
    return topic.body
        .replace(/src="img\//g, `loading="lazy" decoding="async" src="${ways.pictures}`)
        .replace(
            / <a href="film\/([\w-]+\.mp4)" data-long="([\d:]+)">([^<]*)<\/a>/g,
            (_all, file, long, name) =>
                `\u2060<a class="help-film" href="${ways.films ?? FILMS}${file}" aria-label="Film: ${name}" data-name="${name}">${PLAY}<span class="help-peek" aria-hidden="true"><img src="${ways.pictures}film-${file.replace('.mp4', '.webp')}" width="480" height="270" alt="" loading="lazy" decoding="async" /><b>${name}</b><span>${long}</span></span></a>`
        )
        .replace(/href="#([\w-]+)"/g, (_all, id) => `href="${ways.topic(id)}"`)
        .replace(/<var>address<\/var>/g, `<code>${escape(ways.address)}</code>`)
        .replace(/href="(https:[^"]*)"/g, 'href="$1" target="_blank" rel="noopener"')
        .replace(
            /<dt data-go="([^"]*)">([^]*?)(\u2060<a class="help-film"[^]*?<\/a>)?<\/dt>/g,
            (_all, path, name, film = '') =>
                ways.admin
                    ? `<dt><a href="${ways.admin(path)}">${name}</a>${film}</dt>`
                    : `<dt>${name}${film}</dt>`
        )
        .replace(/<a data-go="([^"]*)">([^]*?)<\/a>/g, (_all, path, name) =>
            ways.admin ? `<a class="go" href="${ways.admin(path)}">${name}</a>` : `<b>${name}</b>`
        )
        .replace(/<pre>/g, '<div class="help-code"><button type="button">Copy</button><pre>')
        .replace(/<\/pre>/g, '</pre></div>');
}

const search = value => `<form class="help-search" role="search">
<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM16.2 16.2L21 21" /></svg>
<input type="search" name="find" placeholder="What are you looking for?" aria-label="Search the help" autocomplete="off" value="${escape(value || '')}" />
</form>`;

const list = (topics, ways, group, current) =>
    topics
        .filter(one => one.group === group)
        .map(
            one =>
                `<li><a href="${ways.topic(one.id)}"${one.id === current ? ' aria-current="page"' : ''}><b>${one.title}${hasFilm(one) ? `<i class="help-has-film" role="img" aria-label="With a film">${PLAY}</i>` : ''}</b><span>${one.sub}</span></a></li>`
        )
        .join('');

/** The first page: search, what most people come for, and all topics */
export function startPage(topics, ways) {
    const first = FIRST.map(
        ([id, title, picture]) =>
            `<a href="${ways.topic(id)}"><img src="${ways.pictures}${picture}" alt="" /><b>${title}</b></a>`
    ).join('');
    const all = groupsOf(topics)
        .map(group => `<section><h2>${group}</h2><ul>${list(topics, ways, group)}</ul></section>`)
        .join('');
    return `<div class="help help-start"><h1>Help</h1>${search()}<div class="help-found" aria-live="polite" hidden></div>
<div class="help-all"><div class="help-first">${first}</div><div class="help-groups">${all}</div></div></div>`;
}

/** One topic, with all others beside it. Without one of that name there is none. */
export function topicPage(topics, id, ways) {
    const at = topics.findIndex(one => one.id === id);
    if (at < 0) return '';
    const topic = topics[at];
    const beside = groupsOf(topics)
        .map(group => `<h2>${group}</h2><ul>${list(topics, ways, group, id)}</ul>`)
        .join('');
    const step = (one, label, side) =>
        one
            ? `<a class="${side}" href="${ways.topic(one.id)}"><span>${label}</span><b>${one.title}</b></a>`
            : '';
    return `<div class="help help-topic"><nav class="help-list" aria-label="Topics"><a class="help-top" href="${ways.topic('')}">All help</a>${beside}</nav>
<article><a class="help-back" href="${ways.topic('')}">All help</a><h1>${topic.title}</h1><p class="help-sub">${topic.sub}</p>${textOf(topic, ways)}
<footer>${step(topics[at - 1], 'Before this', 'before')}${step(topics[at + 1], 'Next', 'next')}</footer></article></div>`;
}

const simple = text =>
    text
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/colour/g, 'color');

/** Topics with every word that was typed; those with it in the title come first */
export function find(topics, query) {
    const parts = simple(query).split(/\s+/).filter(Boolean);
    if (!parts.length) return [];
    return topics
        .map(topic => {
            const title = simple(topic.title);
            const about = simple(`${topic.sub} ${topic.also}`);
            const words = simple(topic.words);
            let points = 0;
            for (const part of parts) {
                if (title.includes(part)) points += 6;
                else if (about.includes(part)) points += 3;
                else if (words.includes(part)) points += 1;
                else return null;
            }
            return { topic, points };
        })
        .filter(Boolean)
        .sort((a, b) => b.points - a.points)
        .map(({ topic }) => topic);
}

/** The piece of the text around the first word that was typed, with those words marked */
export function piece(topic, query) {
    const parts = query.trim().split(/\s+/).filter(Boolean);
    const lines = topic.words.split(' · ');
    const has = line => parts.filter(part => simple(line).includes(simple(part))).length;
    const line = [topic.sub, ...lines].reduce((best, one) => (has(one) > has(best) ? one : best));
    const words = parts.map(part => escape(part).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const short = line.length > 170 ? `${line.slice(0, 165).replace(/\s+\S*$/, '')}…` : line;
    return escape(short).replace(
        new RegExp(words.join('|'), 'gi'),
        found => `<mark>${found}</mark>`
    );
}

export const foundList = (topics, query, ways) => {
    const found = find(topics, query);
    return found.length
        ? `<ul>${found
              .map(
                  one =>
                      `<li><a href="${ways.topic(one.id)}"><b>${one.title}</b><span>${piece(one, query)}</span></a></li>`
              )
              .join('')}</ul>`
        : `<p>Nothing found for “${escape(query)}”. Try another word, or <a href="${ways.topic('ask')}">ask us</a>.</p>`;
};

/** The film, large and above the page. The address stays a link for who has no internet or no script. */
function playFilm(link) {
    const { name } = link.dataset;
    const box = document.createElement('dialog');
    box.className = 'help-player';
    box.setAttribute('aria-label', name);
    const film = document.createElement('video');
    Object.assign(film, { src: link.href, controls: true, autoplay: true, playsInline: true });
    const close = document.createElement('button');
    Object.assign(close, { type: 'button', textContent: 'Close' });
    const title = document.createElement('b');
    title.textContent = name;
    const wrong = document.createElement('p');
    wrong.hidden = true;
    wrong.textContent = 'The film does not come. It is on posterrama.app, so it needs internet.';
    film.addEventListener('error', () => Object.assign(wrong, { hidden: false }));
    close.addEventListener('click', () => box.close());
    box.addEventListener('click', event => event.target === box && box.close());
    box.addEventListener('close', () => box.remove());
    const head = document.createElement('div');
    head.append(title, close);
    box.append(head, film, wrong);
    link.closest('.help').append(box);
    box.showModal();
}

/** Makes the search and the copy buttons of a page work. `read` gives the topics when they are needed. */
export function bringToLife(root, { topics, ways, copy }) {
    for (const press of root.querySelectorAll('.help-code button'))
        press.addEventListener('click', () => copy(press.nextElementSibling.textContent, press));
    for (const link of root.querySelectorAll('.help-film'))
        link.addEventListener('click', event => {
            if (event.metaKey || event.ctrlKey || event.shiftKey) return;
            event.preventDefault();
            playFilm(link);
        });
    const form = root.querySelector('.help-search');
    if (!form) return;
    const input = form.elements.namedItem('find');
    const box = root.querySelector('.help-found');
    const all = root.querySelector('.help-all');
    let turn = 0;
    const show = async () => {
        const mine = ++turn;
        const query = input.value.trim();
        const known = query ? await topics() : [];
        if (mine !== turn) return;
        box.replaceChildren();
        if (query)
            box.append(
                document.importNode(
                    new window.DOMParser().parseFromString(
                        foundList(known, query, ways),
                        'text/html'
                    ).body.firstChild,
                    true
                )
            );
        box.hidden = !query;
        all.hidden = !!query;
    };
    input.addEventListener('input', show);
    form.addEventListener('submit', async event => {
        event.preventDefault();
        await show();
        box.querySelector('a')?.click();
    });
    if (input.value) show();
}
