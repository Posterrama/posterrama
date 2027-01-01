// "Good to know": what deserves attention, newest state first. Nothing here is a surprise popup.
import { get, on } from './api.js';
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
    romm: 'RomM',
    local: 'Your own files',
};

/** Where a source that can fail is set up, and what it is called there */
const FAILING = {
    plex: ['plex', NAMES.plex],
    jellyfin: ['jellyfin', NAMES.jellyfin],
    romm: ['romm', NAMES.romm],
    radarr: ['coming', 'Radarr'],
    sonarr: ['coming', 'Sonarr'],
    lidarr: ['coming', 'Lidarr'],
    local: ['local', NAMES.local],
};

let update; // asked once per visit: it is a question to GitHub
const askUpdate = () => (update ||= get('/api/admin/update-check').catch(() => (update = null)));

/** All notices: { id, kind, title, text, open (page), label, keep } */
export async function notices() {
    const [version, sources, reading, devices, log, status, config, installed] = await Promise.all([
        askUpdate(),
        get('/api/admin/source-status').catch(() => ({})),
        get('/api/admin/refresh-media').catch(() => ({})),
        get('/api/devices').catch(() => []),
        get('/api/admin/logs?level=error&limit=60').catch(() => ({})),
        get('/api/admin/status').catch(() => ({})),
        get('/get-config').catch(() => ({})),
        get('/api/admin/update/status').catch(() => ({})),
    ]);
    const list = [];
    if (installed?.restartNeeded)
        list.push({
            id: `restart-${installed.startTime}`,
            kind: 'warn',
            title: 'Restart Posterrama',
            text: installed.message,
            open: 'system/updates',
            label: 'Have a look',
        });
    if (version?.hasUpdate)
        list.push({
            id: `update-${version.latestVersion}`,
            kind: 'good',
            title: `Version ${version.latestVersion} is ready`,
            text: 'See what is new and install it.',
            open: 'system/updates',
            label: 'Have a look',
        });
    if (version?.nodeUpgrade) {
        const { version: running, needed } = version.nodeUpgrade;
        list.push({
            id: `node-${needed}`,
            kind: 'warn',
            title: `Node.js ${needed} is needed soon`,
            text: `Posterrama runs on Node.js ${running} here. That still works, but the next versions need Node.js ${needed}.`,
            open: 'system/updates',
            label: 'Show how',
        });
    }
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
    }
    const failures = new Map();
    for (const { source, type, since } of reading?.failures || []) {
        const [page, what] = FAILING[type] || [];
        // Not set up yet is a notice of its own
        if (sources?.[page]?.configured === false) continue;
        const key = `${type}-${source}`;
        const earlier = failures.get(key)?.since ?? Infinity;
        failures.set(key, {
            page,
            what,
            name: page === 'local' || !what || what === source ? '' : source,
            since: Math.min(since, earlier),
        });
    }
    for (const [key, { page, what, name, since }] of failures)
        list.push({
            id: `source-${key}-${since}`,
            kind: 'bad',
            title:
                what && page !== 'local'
                    ? `${what} does not answer`
                    : `${what || 'The library'} cannot be read`,
            text: `${name ? `“${name}” cannot be read. ` : ''}The titles it had stay, and Posterrama keeps trying.`,
            open: page ? `library/${page}` : 'library',
            label: what ? `Check ${what}` : 'Open the library',
        });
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
                !/^(Request completed|\[Error Handler\])/.test(text) &&
                // Has a notice of its own
                !(recovery && text.startsWith('[Config] config.json was damaged'))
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
