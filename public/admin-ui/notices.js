// "Good to know": what deserves attention, newest state first. Nothing here is a surprise popup.
import { get, on, plain } from './api.js';
import { ago, plural } from './ui.js';

const KEY = 'posterrama:seen-notices';
const DAY = 86400000;

const hidden = () => {
    try {
        return JSON.parse(localStorage.getItem(KEY)) || {};
    } catch (_) {
        return {};
    }
};

/** Do not show this one again; the same thing at a later moment is a new notice */
export function dismiss(id) {
    const all = hidden();
    for (const [key, at] of Object.entries(all)) if (Date.now() - at > 60 * DAY) delete all[key];
    all[id] = Date.now();
    try {
        localStorage.setItem(KEY, JSON.stringify(all));
    } catch (_) {
        /* without storage it comes back on the next visit */
    }
    tell();
}

function forget(which) {
    const all = hidden();
    const gone = Object.keys(all).filter(id => which.test(id));
    if (!gone.length) return;
    for (const id of gone) delete all[id];
    localStorage.setItem(KEY, JSON.stringify(all));
}

export const NAMES = {
    plex: 'Plex',
    jellyfin: 'Jellyfin',
    tmdb: 'TMDB',
    romm: 'RomM',
    local: 'Your own files',
};

let update; // asked once per visit: it is a question to GitHub
const askUpdate = () => (update ||= get('/api/admin/update-check').catch(() => (update = null)));

/** All notices: { id, kind, title, text, open (page), label, keep } */
export async function notices() {
    const [version, sources, devices, log, status, config] = await Promise.all([
        askUpdate(),
        get('/api/admin/source-status').catch(() => ({})),
        get('/api/devices').catch(() => []),
        get('/api/admin/logs?level=error&limit=60').catch(() => ({})),
        get('/api/admin/status').catch(() => ({})),
        get('/get-config').catch(() => ({})),
    ]);
    const list = [];
    if (version?.hasUpdate)
        list.push({
            id: `update-${version.latestVersion}`,
            kind: 'good',
            title: `Version ${version.latestVersion} is ready`,
            text: 'See what is new and install it.',
            open: 'system/updates',
            label: 'Have a look',
        });
    for (const [type, one] of Object.entries(sources || {})) {
        if (!one?.enabled || !NAMES[type]) continue;
        if (one.configured === false)
            list.push({
                id: `source-${type}-setup`,
                kind: 'warn',
                title: `${NAMES[type]} is on, but not set up yet`,
                text: 'It needs an address and a key before its posters can appear.',
                open: `library/${type}`,
                label: `Set up ${NAMES[type]}`,
            });
        else if (one.lastError) {
            const empty = /^(.+): suddenly empty/.exec(one.lastError);
            const why = empty
                ? `“${empty[1]}” is suddenly empty. Its titles stay for now.`
                : plain(one.lastError);
            list.push({
                // The moment it began: when it happens again later, that is a new notice
                id: `source-${type}-${one.lastErrorMs}`,
                kind: 'bad',
                title:
                    empty || type === 'local'
                        ? `${NAMES[type]} could not be read`
                        : `${NAMES[type]} does not answer`,
                // With more than one server it matters which
                text: one.failedServer ? `${one.failedServer}: ${why}` : why,
                open: `library/${type}`,
                label: `Check ${NAMES[type]}`,
            });
        }
    }
    for (const screen of Array.isArray(devices) ? devices : []) {
        const seen = Date.parse(screen.lastSeenAt);
        if (screen.wsConnected || !seen || screen.status !== 'offline') continue;
        if (Date.now() - seen > 14 * DAY) continue;
        list.push({
            id: `offline-${screen.id}-${screen.lastSeenAt}`,
            kind: 'warn',
            title: `${screen.name || 'A screen'} is offline`,
            text: `Last seen: ${ago(seen).toLowerCase()}.`,
            open: `screens/${screen.id}`,
            label: 'Show screen',
        });
    }
    // Enough room again: the next time the disk fills up is a new notice
    if (status?.disk?.status === 'success') forget(/^disk-/);
    const recovery = status?.configRecovery;
    if (recovery)
        list.push({
            id: `recovery-${recovery.recoveredAt}`,
            kind: 'warn',
            title: 'Your settings were restored',
            text: `The settings file was damaged, so Posterrama went back to the settings of ${new Date(recovery.backupDate).toLocaleString()}. Check whether something you changed later is missing.`,
            open: 'system/backups',
            label: 'Show backups',
        });
    if (status?.disk?.status === 'error' || status?.disk?.status === 'warning')
        list.push({
            id: `disk-${status.disk.status}`,
            kind: 'warn',
            title: 'The disk is almost full',
            text: `${status.disk.available}. Posterrama keeps copies of posters to be fast; you can clean them up.`,
            open: 'system/storage',
            label: 'Clean up',
        });
    // What went wrong today is one notice; a page that asked for something wrong is not worth one
    const wrong = (log?.logs || [])
        .map(line => ({
            at: Date.parse(String(line.timestamp).replace(' ', 'T')),
            text: String(line.message || '').trim(),
        }))
        .filter(
            ({ at, text }) =>
                text &&
                Date.now() - at < DAY &&
                !/^(Request completed|\[Error Handler\])/.test(text)
        )
        .sort((a, b) => b.at - a.at);
    if (wrong.length) {
        const { text, at } = wrong[0];
        const what = text.length > 140 ? `${text.slice(0, 137)}…` : text;
        list.push({
            id: `log-${at}`,
            kind: 'warn',
            title: `${plural(wrong.length, 'error')} in the log today`,
            text: `${ago(at)}: ${what}`,
            open: 'system/logs',
            label: 'Open the log',
            log: true,
        });
    }
    const gone = hidden();
    return Object.assign(
        list.filter(one => !gone[one.id]),
        { config }
    );
}

const watchers = new Set();
let timer;
let last = [];

async function look() {
    clearTimeout(timer);
    if (!document.hidden || !last.length) {
        last = await notices().catch(() => last);
        tell(true);
    }
    timer = setTimeout(look, 60000);
}

function tell(fresh) {
    if (!fresh) {
        const gone = hidden();
        last = last.filter(one => !gone[one.id]);
    }
    for (const watcher of watchers) watcher(last);
}

/** Calls back with the list now and whenever it changes. Returns a function that stops it. */
export function watchNotices(callback) {
    watchers.add(callback);
    if (watchers.size === 1) {
        look();
        for (const event of ['config-updated', 'device-ws'])
            on(event, () => setTimeout(look, 1500));
    } else callback(last);
    return () => watchers.delete(callback);
}
