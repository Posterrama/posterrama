// Everything that talks to the server.
import { h, dialog, loading, toast } from './ui.js';

export class ApiError extends Error {
    constructor(message, status, body) {
        super(message);
        this.status = status;
        this.body = body;
    }
}

// Words for answers that are only a code
const CODES = {
    'Missing broker host': 'Fill in the address of the broker first',
    fetch_failed: 'The server could not read this',
    update_failed: 'The change was not saved',
    queue_failed: 'The command could not be sent',
    send_failed: 'The command could not be sent',
    not_found: 'This does not exist any more',
    device_not_found: 'This screen does not exist any more',
};

// What the network says when a server cannot be reached
const NETWORK = [
    [
        /(?:ENOTFOUND|EAI_AGAIN) (\S+)/,
        name => `The address ${name} does not exist. Is it spelled right?`,
    ],
    [/ECONNREFUSED (\S+)/, name => `Nothing answers at ${name}. Is it running?`],
    [
        /E(?:HOSTUNREACH|NETUNREACH|TIMEDOUT) (\S+)/,
        name => `${name} cannot be reached from this computer`,
    ],
    // What the libraries for Plex and for zip files say
    [
        /^\[\w+\] "https?:\/\/([^/"]+)[^"]*": (?:<no response> .*|50[234]\b.*)/,
        name => `Nothing answers at ${name}. Is it running?`,
    ],
    [/^\[\w+\] "https?:\/\/([^/"]+)[^"]*": 40[13]\b/, name => `${name} does not let us in`],
    [/timeout of \d+ ?ms exceeded|ETIMEDOUT/, () => 'It takes too long to answer'],
    [
        /self[- ]signed certificate|unable to verify the first|CERT_[A-Z]/,
        () => 'Its certificate is not trusted',
    ],
    [/connection details \(.*missing/, () => 'Fill in the connection first'],
    [/fetch failed|socket hang up|ECONNRESET/, () => 'It does not answer. Is it running?'],
    [/ADM-ZIP|END header found/, () => 'This is not a zip file, or it is damaged'],
];
export function plain(said) {
    for (const [pattern, text] of NETWORK) {
        const found = pattern.exec(said);
        if (found) return text(found[1]);
    }
    return CODES[said] || said;
}

async function call(method, url, body, options = {}) {
    const form = body instanceof FormData || body instanceof Blob;
    let response;
    try {
        response = await fetch(url, {
            method,
            credentials: options.credentials || 'include',
            headers: {
                Accept: 'application/json',
                ...(body !== undefined && !form ? { 'Content-Type': 'application/json' } : {}),
                ...options.headers,
            },
            body: body === undefined ? undefined : form ? body : JSON.stringify(body),
            signal: options.signal,
        });
    } catch (error) {
        if (error.name === 'AbortError') {
            error.silent = true;
            throw error;
        }
        throw new ApiError('Posterrama does not answer. Is it running?', 0);
    }
    if (response.status === 401 && !options.keepLogin) {
        location.assign('/admin/login');
        const error = new ApiError('Log in again', 401);
        error.silent = true;
        throw error;
    }
    const text = await response.text();
    let data = text;
    try {
        data = text ? JSON.parse(text) : null;
    } catch (_) {
        /* not everything is JSON */
    }
    if (!response.ok) {
        const said = data?.message || data?.error || '';
        throw new ApiError(
            plain(said) || `The server answered with error ${response.status}`,
            response.status,
            data
        );
    }
    return data;
}

export const get = (url, options) => call('GET', url, undefined, options);
export const post = (url, body = {}, options) => call('POST', url, body, options);
export const put = (url, body = {}, options) => call('PUT', url, body, options);
export const patch = (url, body = {}, options) => call('PATCH', url, body, options);
export const del = (url, body, options) => call('DELETE', url, body, options);

/* ---- Settings ---- */

let settings; // promise of {config, env, security}

export function loadSettings(fresh) {
    if (!settings || fresh) {
        settings = get('/api/admin/config');
        settings.catch(() => (settings = undefined));
    }
    return settings;
}

/** Save part of the settings. Other open pages and the preview are told about it. */
export async function saveSettings(config, env = {}) {
    const answer = await post('/api/admin/config', { config, env });
    settings = undefined;
    try {
        const channel = new BroadcastChannel('posterrama-config');
        channel.postMessage({ type: 'config-updated', timestamp: Date.now(), settings: config });
        channel.close();
    } catch (_) {
        /* only an extra: screens hear it from the server too */
    }
    return answer;
}

export const forgetSettings = () => (settings = undefined);

/**
 * Change settings of a profile. The server replaces all of them, so this starts from what it has
 * now: a change made on another page is not undone.
 */
export async function changeProfile(id, change) {
    const list = await get('/api/profiles');
    const profile = Array.isArray(list) && list.find(one => one.id === id);
    if (!profile) throw new Error('This profile does not exist any more');
    const next = { ...profile.settings };
    change(next);
    await patch(`/api/profiles/${encodeURIComponent(id)}`, { settings: next });
    return next;
}

/* ---- Restart ---- */

let restarting = false;
/** While restarting the page loads again by itself; nothing is lost then */
export const isRestarting = () => restarting;

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Restart Posterrama and wait until the new process answers; then the page loads again.
 * After a change of port the browser may not ask the new address whether it is ready, so that
 * one gets some time after the old one has stopped.
 */
export async function restart({ text = 'This takes a few seconds.', port, already } = {}) {
    restarting = true;
    let close;
    dialog({
        title: 'Posterrama restarts',
        body: end => {
            close = end;
            return [h('p', {}, text), loading('Waiting until it is back')];
        },
    });
    const start = Date.now();
    if (!already) post('/api/admin/restart-app').catch(() => {});
    let stopped = 0;
    await wait(1500);
    while (Date.now() - start < 120000) {
        try {
            const response = await fetch('/health', { cache: 'no-store' });
            const { uptime } = await response.json();
            // The old process still answers until it stops; only a new one is this young
            if (response.ok && uptime * 1000 < Date.now() - start) {
                location.reload();
                return new Promise(() => {});
            }
        } catch (_) {
            stopped ||= Date.now();
            if (port && Date.now() - stopped > 10000) {
                const next = new URL(location.href);
                next.port = String(port);
                location.assign(next);
                return new Promise(() => {});
            }
        }
        await wait(1000);
    }
    restarting = false;
    close?.();
    toast('Posterrama did not come back within two minutes. Look at its logs on the server.', {
        kind: 'bad',
        time: 30000,
    });
}

/* ---- Live events ---- */

const AGAIN_MS = 5000;
const listeners = new Map();
let source;
let missed = false; // Whether the connection was lost since the last event
let again;

export function on(event, handler) {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(handler);
    connect();
    source?.watch?.(event);
    return () => listeners.get(event)?.delete(handler);
}

function connect() {
    if (source || !window.EventSource) return;
    source = new EventSource('/api/admin/events');
    const watched = new Set();
    source.watch = name => {
        if (watched.has(name)) return;
        watched.add(name);
        source.addEventListener(name, event => {
            let data = null;
            try {
                data = JSON.parse(event.data);
            } catch (_) {
                /* an event without data */
            }
            for (const handler of listeners.get(name) || []) handler(data);
        });
    };
    for (const name of listeners.keys()) source.watch(name);
    source.addEventListener('error', () => {
        missed = true;
        // It tries again by itself, but not after an answer such as "bad gateway", which a proxy
        // gives while Posterrama restarts
        if (source?.readyState !== 2) return;
        source.close();
        source = undefined;
        clearTimeout(again);
        again = setTimeout(() => !document.hidden && listeners.size && connect(), AGAIN_MS);
    });
    source.addEventListener('open', () => {
        if (missed) catchUp();
        missed = false;
    });
}

/** Something may have changed while there was no connection */
function catchUp() {
    for (const handler of listeners.get('config-updated') || []) handler(null);
}

// A browser keeps at most six connections to one address, for all tabs together. So a page that is
// left, or a tab that is out of sight for a while, gives its connection back.
let resting;
function rest() {
    clearTimeout(resting);
    clearTimeout(again);
    source?.close();
    source = undefined;
}
window.addEventListener('pagehide', rest);
window.addEventListener('pageshow', event => {
    if (event.persisted && listeners.size) connect();
});
document.addEventListener('visibilitychange', () => {
    clearTimeout(resting);
    if (document.hidden) resting = setTimeout(rest, 20000);
    else if (!source && listeners.size) {
        clearTimeout(again);
        missed = false;
        connect();
        catchUp();
    }
});
