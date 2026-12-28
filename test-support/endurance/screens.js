/**
 * Imitates a display page without a browser: the same requests at the same pace as the pages in
 * public/ (core.js, device-mgmt.js, mode-redirect.js and the page of each mode).
 */
const http = require('http');
const WebSocket = require('ws');
const { createChecks } = require('./checks');

const SECOND = 1000;
const PAGE = {
    screensaver: { media: '/get-media?count=12&type=movies&nocache=1&excludeGames=1', every: 10 },
    wallart: { media: '/get-media?count=259&type=movie', every: 17 },
    cinema: { media: '/get-media?count=50&type=movies&mode=cinema&excludeGames=1', every: 60 },
};

/**
 * One request, read to the end. Never fails: a problem is in the answer as `error`.
 * @param {string} url
 * @param {{method?: string, headers?: object, body?: any, agent?: http.Agent, keep?: boolean, timeoutMs?: number}} [options]
 *   keep: false for a picture, of which only the size counts
 * @returns {Promise<{ms: number, status?: number, type?: string, size?: number, text?: string, headers?: any, error?: string, reused?: boolean}>}
 */
function ask(
    url,
    { method = 'GET', headers = {}, body, agent, keep = true, timeoutMs = 30000 } = {}
) {
    const started = performance.now();
    return new Promise(resolve => {
        const done = answer => {
            clearTimeout(timer);
            resolve({ ms: performance.now() - started, ...answer });
        };
        const sent = body && JSON.stringify(body);
        const request = http.request(url, {
            method,
            agent,
            headers: {
                ...headers,
                ...(sent && {
                    'Content-Type': 'application/json',
                    'Content-Length': Buffer.byteLength(sent),
                }),
            },
        });
        const timer = setTimeout(() => request.destroy(new Error('no answer in time')), timeoutMs);
        request.on('error', (/** @type {any} */ error) =>
            done({ error: error.code || error.message, reused: request.reusedSocket })
        );
        request.on('response', response => {
            const parts = [];
            let size = 0;
            response.on('data', part => {
                size += part.length;
                if (keep) parts.push(part);
            });
            response.on('error', (/** @type {any} */ error) =>
                done({ error: error.code || error.message })
            );
            response.on('end', () =>
                done({
                    status: response.statusCode,
                    type: String(response.headers['content-type'] || ''),
                    headers: response.headers,
                    size,
                    text: Buffer.concat(parts).toString(),
                })
            );
        });
        request.end(sent);
    });
}

/**
 * @param {{name: string, mode: 'screensaver'|'wallart'|'cinema', url: string,
 *   record: (kind: string, answer: any, screen: string) => void, isGone: (item: any) => boolean,
 *   pace?: number}} options
 *   record gets every answer, isGone tells whether a title was taken out of the library, and with
 *   a pace of 0.2 everything comes five times as often, for a short test
 */
function createScreen({ name, mode, url, record, isGone, pace = 1 }) {
    const page = PAGE[mode];
    const names = ['settings', 'heartbeat', 'connection', 'titles', 'poster'];
    const checks = createChecks(names);
    const identity = { 'X-Install-Id': `install-${name}`, 'X-Hardware-Id': `hardware-${name}` };
    let device = null;
    let agent, socket, timers, attempts, titles, index, retry, soon;
    let on = false;

    const get = async (kind, route, options = {}) => {
        const usedAgent = agent;
        const send = () => ask(`${url}${route}`, { agent, headers: identity, ...options });
        let answer = await send();
        // The server closed a connection that was kept for later. A browser tries again as well
        if (answer.error === 'ECONNRESET' && answer.reused && on) answer = await send();
        // Switched off in the meantime: nobody was waiting for this any more
        if (usedAgent === agent && on) record(kind, answer, name);
        else answer.error = 'switched off';
        return answer;
    };
    const parse = answer => {
        try {
            return answer.status === 200 ? JSON.parse(answer.text) : null;
        } catch (_) {
            return null;
        }
    };
    const note = (check, good, why) => on && checks.note(check, good, why);
    const reason = answer => answer.error || `status ${answer.status}`;

    async function loadSettings() {
        const answer = await get('settings', `/get-config?_t=${Date.now()}`);
        note('settings', !!parse(answer), reason(answer));
    }

    async function loadTitles() {
        const answer = await get('titles', page.media);
        const list = parse(answer);
        const good = Array.isArray(list) && list.length > 0;
        if (good && on) {
            titles = list;
            index = -1;
        }
        const old = good ? list.filter(isGone).length : 0;
        note('titles', good && !old, old ? `${old} titles that are gone` : reason(answer));
        return good;
    }

    async function showPoster() {
        clearTimeout(retry);
        if (!on || !titles?.length) return;
        index = (index + 1) % titles.length;
        const item = titles[index];
        const old = titles.filter(isGone).length;
        note('titles', !old, `${old} titles that are gone`);
        const width = mode === 'wallart' ? 200 : 960;
        const address = (mode === 'screensaver' && item.backgroundUrl) || item.posterUrl;
        const answer = await get('poster', `${address}&width=${width}`, { keep: false });
        // Without the picture the server refers to a replacement
        const good = answer.status === 200 && /^image\//.test(answer.type) && answer.size > 1000;
        note('poster', good, reason(answer));
        // A page goes on to the next title
        if (!good && on) retry = setTimeout(showPoster, 5 * SECOND);
        if (good && mode !== 'wallart')
            await get('counting', '/api/v1/metrics/track-display', {
                method: 'POST',
                body: { mediaId: item.key, title: item.title },
            });
    }

    async function register() {
        const body = {
            installId: identity['X-Install-Id'],
            hardwareId: identity['X-Hardware-Id'],
        };
        const answer = await get('registration', '/api/devices/register', { method: 'POST', body });
        const data = parse(answer);
        if (!data?.deviceId) return false;
        device = { id: data.deviceId, secret: data.secret };
        identity['X-Device-Id'] = device.id;
        return true;
    }

    async function beat() {
        if (!device) return;
        const item = titles?.[index] || {};
        const answer = await get('heartbeat', '/api/devices/heartbeat', {
            method: 'POST',
            body: {
                deviceId: device.id,
                secret: device.secret,
                hardwareId: identity['X-Hardware-Id'],
                userAgent: 'Endurance test',
                status: {
                    screen: { w: 1920, h: 1080, dpr: 1 },
                    mode,
                    paused: false,
                    pinned: false,
                    pinMediaId: '',
                    mediaId: item.id || item.key,
                    title: item.title,
                    year: item.year,
                    posterUrl: item.posterUrl,
                    backgroundUrl: item.backgroundUrl,
                },
            },
        });
        note('heartbeat', answer.status === 200, reason(answer));
    }

    function connect() {
        if (!on || !device) return;
        const mine = new WebSocket(`${url.replace('http', 'ws')}/ws/devices`);
        socket = mine;
        let answered = Date.now();
        const pings = setInterval(() => {
            if (mine.readyState !== WebSocket.OPEN) return;
            if (Date.now() - answered > 60 * SECOND) return mine.close(1000, 'Health check failed');
            mine.send(JSON.stringify({ kind: 'ping', ts: Date.now() }));
        }, 20 * SECOND);
        mine.on('open', () => {
            attempts = 0;
            mine.send(
                JSON.stringify({ kind: 'hello', deviceId: device.id, secret: device.secret })
            );
        });
        mine.on('message', data => {
            const message = JSON.parse(String(data));
            if (message.kind === 'hello-ack') note('connection', true);
            if (message.kind === 'pong') {
                answered = Date.now();
                note('connection', true);
            }
            if (message.kind === 'command' && message.id) {
                mine.send(
                    JSON.stringify({ kind: 'ack', id: message.id, status: 'ok', info: null })
                );
            }
            if (message.kind === 'command' && message.type === 'playback.next') void showPoster();
            if (message.kind === 'media-updated') {
                // The pages spread this over a few seconds as well
                clearTimeout(soon);
                soon = setTimeout(loadTitles, 500 + Math.random() * 4500);
            }
        });
        mine.on('error', () => {});
        mine.on('close', code => {
            clearInterval(pings);
            if (socket !== mine || !on) return;
            note('connection', false, `closed (${code})`);
            const delay = Math.min(SECOND * 1.5 ** attempts++, 30 * SECOND);
            timers.push(setTimeout(connect, delay * (0.8 + 0.4 * Math.random())));
        });
    }

    /** Like Core.waitForServer: again and again, until it works */
    async function until(attempt, usedAgent) {
        for (let i = 0; on && agent === usedAgent; i++) {
            if (await attempt()) return;
            await new Promise(resolve => setTimeout(resolve, Math.min(SECOND * 2 ** i, 15000)));
        }
    }

    async function start() {
        if (on) return;
        on = true;
        const mine = new http.Agent({ keepAlive: true, maxSockets: 6 });
        agent = mine;
        timers = [];
        attempts = 0;
        index = -1;
        await get('page', `/${mode}`);
        await until(async () => device || (await register()), mine);
        if (agent !== mine || !on) return;
        connect();
        await loadSettings();
        await until(loadTitles, mine);
        if (agent !== mine || !on) return;
        const every = (seconds, run) => timers.push(setInterval(run, seconds * pace * SECOND));
        every(15, loadSettings);
        every(20, beat);
        every(page.every, showPoster);
        // The server also says it when there are other titles; the pages ask by themselves as well
        every(33 * 60, loadTitles);
        if (mode === 'cinema') every(15, () => get('playing now', '/api/plex/sessions'));
        void beat();
        // A wall begins with all its tiles
        for (let i = 0; i < (mode === 'wallart' ? 24 : 1); i++) await showPoster();
    }

    /** Off at once, like a screen that loses its power */
    function stop() {
        on = false;
        for (const check of names) checks.note(check, false, 'switched off');
        clearTimeout(retry);
        clearTimeout(soon);
        for (const timer of timers || []) clearTimeout(timer);
        timers = [];
        socket?.terminate();
        agent?.destroy();
        agent = null;
    }

    return { name, mode, checks, start, stop, isOn: () => on, deviceId: () => device?.id };
}

module.exports = { ask, createScreen };
