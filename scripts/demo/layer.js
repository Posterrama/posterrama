/**
 * Runs before everything else on each page of the demo. The pages are the real ones and do not know
 * that there is no server: what they ask for is answered here, in the browser, from made-up data.
 * Nothing leaves this tab, and nothing is stored in it.
 */
const { keepOnce } = require('./state');
const live = require('./live');
const answers = require('./answers');

const BASE = new URL('.', document.currentScript.src).href;
const FOLDER = new URL(BASE).pathname;
const own = { fetch: window.fetch.bind(window), open: window.open.bind(window) };
const isPage = window === window.top;

/** The preview is a page in the admin: both have the same made-up house */
function inParent() {
    try {
        return (!isPage && window.parent.posterramaDemo) || null;
    } catch (_) {
        return null;
    }
}
const shared = inParent();
const demo = shared || { ...answers, tab: Math.random().toString(36).slice(2) };
window.posterramaDemo = demo;

/* ---- Nothing is stored ---- */

const kept = window.sessionStorage;
for (const name of ['localStorage', 'sessionStorage']) {
    const items = new Map();
    Object.defineProperty(window, name, {
        value: {
            getItem: key => items.get(String(key)) ?? null,
            setItem: (key, value) => void items.set(String(key), String(value)),
            removeItem: key => void items.delete(String(key)),
            clear: () => items.clear(),
            key: index => [...items.keys()][index] ?? null,
            get length() {
                return items.size;
            },
        },
    });
}
if (!shared) {
    demo.start(BASE, kept);
    // The admin loads its page again by itself after a restart and after a new photo
    window.addEventListener('pagehide', () => demo.isComingBack && keepOnce(kept));
}

/* ---- Questions to the server ---- */

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const reply = (status, body) =>
    body instanceof Blob
        ? new Response(body, { status })
        : new Response(status === 204 ? null : JSON.stringify(body), {
              status,
              headers: { 'Content-Type': 'application/json' },
          });

function bodyOf(body) {
    if (typeof body !== 'string') return body || {};
    try {
        return JSON.parse(body);
    } catch (_) {
        return {};
    }
}

window.fetch = async (what, options = {}) => {
    const url = new URL(what?.url || what, document.baseURI);
    if (url.origin !== window.location.origin || url.protocol === 'blob:')
        return own.fetch(what, options);
    const method = (options.method || what?.method || 'GET').toUpperCase();
    const found = demo.find(method, url.pathname);
    if (!found) {
        if (url.pathname.startsWith(FOLDER) && !/^\/(api|get-)/.test(url.pathname))
            return own.fetch(what, options);
        console.error(`The demo has no answer for ${method} ${url.pathname}`);
        return reply(501, { error: 'This is not part of the demo' });
    }
    if (/\/(restart-app|profile\/photo)$/.test(url.pathname) && method !== 'GET')
        demo.isComingBack = true;
    await wait(40);
    if (options.signal?.aborted) throw new window.DOMException('Aborted', 'AbortError');
    try {
        const answer = await found.handler({
            params: found.params,
            query: Object.fromEntries(url.searchParams),
            body: bodyOf(options.body),
            headers: Object.fromEntries(
                [...new Headers(options.headers)].map(([key, value]) => [key.toLowerCase(), value])
            ),
        });
        // A copy: a page may change what it gets, as with a real answer
        return reply(answer === null ? 204 : 200, answer);
    } catch (error) {
        if (!error.status) throw error;
        return reply(error.status, { error: error.message, ...error.more });
    }
};
window.EventSource = live.LiveEvents;
window.WebSocket = class extends EventTarget {
    readyState = 0;
    send() {}
    close() {}
};
// Tabs do not hear from each other, only the pages in this one do
const Channel = window.BroadcastChannel;
if (Channel)
    window.BroadcastChannel = class extends Channel {
        constructor(name) {
            super(`${name}-${demo.tab}`);
        }
    };
// It would take over the pages of the website as well
delete window.Navigator.prototype.serviceWorker;

/* ---- Addresses: the pages ask for "/icons/…", which here is in the folder of the demo ---- */

const posterOf = text => demo.state.library.find(one => text.includes(one.slug))?.posterUrl;
function address(value) {
    const url = new URL(value, document.baseURI);
    if (!/^https?:$/.test(url.protocol) || url.origin !== window.location.origin) return value;
    const path = decodeURIComponent(url.pathname);
    const { files } = demo.state;
    if (path === '/api/qr') return `${BASE}qr.svg`;
    if (path.startsWith('/local-media/')) return files[path.slice(13)]?.url || value;
    if (path === '/local-posterpack') return files[url.searchParams.get('zip')]?.url || value;
    if (path === '/image') return posterOf(url.search) || value;
    const mode = /^\/(cinema|wallart|screensaver)$/.exec(path)?.[1];
    if (mode) return `${BASE}${mode}/${url.search}`;
    return path.startsWith(FOLDER) ? value : BASE + url.pathname.slice(1) + url.search;
}

const PARTS = { IMG: 'src', IFRAME: 'src', SCRIPT: 'src', LINK: 'href' };
for (const [tag, name] of Object.entries(PARTS)) {
    const { prototype } = document.createElement(tag).constructor;
    const real = Object.getOwnPropertyDescriptor(prototype, name);
    Object.defineProperty(prototype, name, {
        ...real,
        set(value) {
            real.set.call(this, value ? address(value) : value);
        },
    });
}
const { setAttribute } = window.Element.prototype;
window.Element.prototype.setAttribute = function (name, value) {
    const isOurs = value && PARTS[this.tagName] === name;
    return setAttribute.call(this, name, isOurs ? address(value) : value);
};

/* ---- What a demo cannot do ---- */

const say = text => import(`${BASE}admin-ui/ui.js`).then(ui => ui.toast(text, { time: 6000 }));

window.open = (where, ...rest) => {
    // Nobody is waiting for reports about made-up screens
    if (!/\/issues\/new/.test(where)) return own.open(where, ...rest);
    say('This is a demo, so there is nothing to report. In your own Posterrama this opens GitHub.');
    return null;
};
document.addEventListener(
    'click',
    event => {
        const link = event.target.closest?.('a[href]');
        if (!link || link.origin !== window.location.origin || link.protocol === 'blob:') return;
        if (link.pathname.startsWith(FOLDER) && !/^\/(api|local-)/.test(link.pathname)) return;
        event.preventDefault();
        say(
            /download/.test(link.pathname)
                ? 'Downloading is not part of this demo'
                : 'This opens in your own Posterrama, not in this demo'
        );
    },
    true
);
