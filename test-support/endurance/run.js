/**
 * The endurance test itself: a real server in a folder of its own, a fake Plex, screens that keep
 * asking, faults that come and go, and a line with measurements every minute.
 */
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { startFakePlex } = require('../fakePlex');
const { ADMIN, createAppFolder, freePort, startServer } = require('../runningServer');
const { median } = require('../../scripts/lib/endurance-report');
const { createLibrary, createPictures } = require('./library');
const { createScreen, ask } = require('./screens');
const { openDisplay, startBrowser } = require('./pages');
const { CRASH, RESTART, planFaults } = require('./plan');

const SECOND = 1000;
const MINUTE = 60 * SECOND;
// A longer pause than this between two ticks of a second: the computer slept
const GAP_MS = 30 * SECOND;
// What goes wrong just after waking up is no fault
const WAKE_UP_MS = 2 * MINUTE;
const RECOVERY_LIMIT_MS = 15 * MINUTE;
// What the smallest machine gets, see config/memory-limits.js
const HEAP_MB = 512;
const RESTART_MB = 850;

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const round = number => Math.round(number * 100) / 100;

/** Size of the files in a folder: { mb, files } */
async function folderSize(dir, skip = []) {
    let bytes = 0;
    let files = 0;
    const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
        if (skip.includes(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            const inside = await folderSize(full);
            bytes += inside.mb * 1024 * 1024;
            files += inside.files;
        } else {
            // It can be gone by now
            const stats = await fs.promises.stat(full).catch(() => null);
            if (stats) bytes += stats.size;
            files++;
        }
    }
    return { mb: bytes / 1024 / 1024, files };
}

/** Seconds of "1:02:03" or "2:03.45" */
const parseTime = text =>
    text
        .split(/[-:]/)
        .map(Number)
        .reduce((sum, part) => sum * 60 + part, 0);

/** Memory and processor time of a process and everything it started */
function processTree(root) {
    return new Promise(resolve => {
        if (!root) return resolve(null);
        execFile('ps', ['-axo', 'pid=,ppid=,rss=,time='], { maxBuffer: 1e7 }, (error, text) => {
            if (error) return resolve(null);
            const all = text
                .trim()
                .split('\n')
                .map(line => line.trim().split(/\s+/));
            const pids = new Set([String(root)]);
            for (let size = 0; size !== pids.size;) {
                size = pids.size;
                for (const [pid, ppid] of all) if (pids.has(ppid)) pids.add(pid);
            }
            const mine = all.filter(([pid]) => pids.has(pid));
            resolve({
                rssMb: Math.round(mine.reduce((sum, [, , rss]) => sum + Number(rss), 0) / 1024),
                cpuSeconds: mine.reduce((sum, [, , , time]) => sum + parseTime(time), 0),
            });
        });
    });
}

/** Counts the answers between two samples */
function createMeter() {
    let times = [];
    let slowest = {};
    let errors = {};
    return {
        record(kind, answer) {
            const failed = answer.error || (answer.status >= 400 && `status ${answer.status}`);
            const replaced = kind === 'poster' && answer.status === 302 && 'a replacement picture';
            const problem = failed || replaced;
            if (problem) errors[`${kind}: ${problem}`] = (errors[`${kind}: ${problem}`] || 0) + 1;
            if (!answer.error) times.push(answer.ms);
            if (answer.ms > (slowest.ms || 0)) slowest = { ms: answer.ms, kind };
        },
        take() {
            const sorted = times.sort((a, b) => a - b);
            const part = share =>
                sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];
            const result = {
                errors,
                requests: {
                    count: sorted.length,
                    ...(sorted.length && { median: round(median(sorted)), p95: round(part(0.95)) }),
                    ...(slowest.ms && { slowest: round(slowest.ms), slowestKind: slowest.kind }),
                },
            };
            times = [];
            slowest = {};
            errors = {};
            return result;
        },
    };
}

/**
 * @param {{minutes: number, folder: string, sampleSeconds?: number, warmupMinutes?: number,
 *   browser?: boolean, screens?: number, titles?: number, snapshots?: boolean, say?: (text: string) => void,
 *   onStop?: (stop: (reason: string) => Promise<void>) => void}} options - onStop gets the way to
 *   stop the test as soon as there is something to stop
 * @returns {Promise<{finished: Promise<void>, stop: (reason: string) => Promise<void>}>}
 */
async function startEndurance({
    minutes,
    folder,
    sampleSeconds = minutes < 5 ? 10 : minutes < 60 ? 20 : 60,
    warmupMinutes = minutes < 180 ? minutes * 0.25 : 60,
    browser: withBrowser = true,
    screens: screenCount = 6,
    titles,
    snapshots = minutes >= 180,
    say = () => {},
    onStop = () => {},
}) {
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder, 'samples.jsonl');
    if (fs.existsSync(file)) throw new Error(`${file} exists already. Choose an empty folder`);
    const write = row => fs.appendFileSync(file, `${JSON.stringify({ at: Date.now(), ...row })}\n`);

    const quick = minutes < 60;
    const pace = minutes < 5 ? 0.2 : 1;
    const work = path.join(folder, 'work');
    const dataDir = path.join(work, 'data');
    fs.mkdirSync(dataDir, { recursive: true });

    // The most that Posterrama takes from one server
    const limits = { movies: 2000, shows: 1000 };
    const library = createLibrary({ films: titles, limits });
    const gone = new Set();
    const isGone = item => gone.has(/metadata(?:%2F|\/)(\d+)/.exec(item.posterUrl || '')?.[1]);
    const meter = createMeter();
    const cleanUp = [];
    let stopping = null;
    let ticker = null;
    let finish;
    const finished = new Promise(resolve => (finish = resolve));

    const plex = await startFakePlex({
        sections: library.sections,
        jpeg: await createPictures(),
        keepAsked: false,
    });
    cleanUp.unshift(() => plex.stop());

    const appDir = createAppFolder({
        parent: work,
        env: plex.env,
        config: {
            mediaServers: [{ ...plex.server, showLibraryNames: ['Series'] }],
            libraryLimits: limits,
            // The screens are on this computer, and have to count as screens
            deviceMgmt: { enabled: true, bypass: { ipAllowList: [] } },
            // Twice as often as usual, so that there are more of them to see something in
            backgroundRefreshMinutes: 30,
            // Small enough to get full
            cache: { maxSizeGB: 0.4 },
        },
    });
    for (const name of ['config.json', '.env'])
        fs.renameSync(path.join(appDir, name), path.join(dataDir, name));

    // ----- The server -----
    const port = await freePort();
    const probeFile = path.join(work, 'probe.json');
    let server = null;
    let life = 0;
    let expectStop = false;
    async function startApp() {
        life++;
        expectStop = false;
        fs.rmSync(probeFile, { force: true });
        const mine = await startServer(appDir, {
            port,
            outputFile: path.join(folder, 'server-output.log'),
            nodeArgs: [
                `--max-old-space-size=${HEAP_MB}`,
                '--expose-gc',
                '--heapsnapshot-signal=SIGUSR2',
                '--require',
                path.join(__dirname, 'probe.js'),
            ],
            env: {
                POSTERRAMA_DATA_DIR: dataDir,
                ENDURANCE_PROBE_FILE: probeFile,
                ENDURANCE_PROBE_MS: String(Math.min(10, sampleSeconds / 2) * SECOND),
                ENDURANCE_CLEAN_MS: String(quick ? sampleSeconds * SECOND : 10 * MINUTE),
            },
        });
        server = mine;
        write({ type: 'life', life, pid: mine.pid, port });
        void mine.exited.then(async ({ code }) => {
            if (expectStop || stopping || server !== mine) return;
            write({ type: 'crash', why: `code ${code}`, life });
            say(`The server stopped by itself with code ${code}; starting it again`);
            // Like PM2 does
            await wait(SECOND);
            if (!stopping) await startApp();
        });
        return mine;
    }
    async function stopApp(signal) {
        expectStop = true;
        const mine = server;
        const kill = setTimeout(() => mine.stop('SIGKILL'), 10 * SECOND);
        await mine.stop(signal);
        clearTimeout(kill);
    }
    const admin = (route, options) =>
        server.admin(route, { signal: AbortSignal.timeout(5 * MINUTE), ...options });
    const playlist = () =>
        ask(`${server.url}/api/admin/refresh-media`, {
            headers: { Authorization: `Bearer ${ADMIN.token}` },
            timeoutMs: 5000,
        }).then(answer => (answer.status === 200 ? JSON.parse(answer.text) : null));

    /** What is in use in the memory, for the developer tools of Chrome. Takes some seconds */
    async function takeSnapshot(name) {
        const known = new Set(fs.readdirSync(dataDir));
        process.kill(server.pid, 'SIGUSR2');
        for (let i = 0; i < 60; i++) {
            await wait(SECOND);
            const found = fs
                .readdirSync(dataDir)
                .find(one => one.endsWith('.heapsnapshot') && !known.has(one));
            // It answers again when the file is complete
            if (!found || (await ask(`${server.url}/health`)).status !== 200) continue;
            fs.mkdirSync(path.join(folder, 'snapshots'), { recursive: true });
            const target = path.join(folder, 'snapshots', `${name}.heapsnapshot`);
            fs.renameSync(path.join(dataDir, found), target);
            write({ type: 'snapshot', life, file: target });
            return;
        }
        write({ type: 'note', text: 'No picture of the memory was made' });
    }

    // ----- The admin, with the home page and the log open -----
    let cookie = '';
    const streams = new Map();
    let serverErrors = {};
    async function login() {
        const answer = await ask(`${server.url}/admin/login`, {
            method: 'POST',
            body: { username: ADMIN.username, password: ADMIN.password },
        });
        cookie =
            (answer.headers?.['set-cookie'] || [])
                .map(one => one.split(';')[0])
                .find(one => one.startsWith('posterrama.sid=')) || '';
    }
    /** An event stream that connects again when it ends, like the browser does */
    async function follow(route, onData = _data => {}) {
        if (stopping) return;
        const again = seconds =>
            !stopping && setTimeout(() => void follow(route, onData), seconds * SECOND);
        if (!cookie) await login();
        if (!cookie) return again(30);
        const request = http.get(`${server.url}${route}`, { headers: { cookie } });
        streams.set(route, request);
        let ended = false;
        const end = () => {
            if (!ended) again(3);
            ended = true;
        };
        request.on('error', end);
        request.on('response', response => {
            if (response.statusCode !== 200) cookie = '';
            let text = '';
            response.on('data', data => {
                const parts = (text + data).split('\n\n');
                text = parts.pop().slice(-100000);
                for (const part of parts) onData(part);
            });
            response.on('error', () => {});
            response.on('close', end);
        });
    }
    function countError(part) {
        try {
            const { level, message } = JSON.parse(part.replace(/^data: /, '')).data;
            if (level !== 'ERROR') return;
            // Without numbers, or every title would be an error of its own
            const short = message.replace(/\d+/g, '#').slice(0, 160);
            serverErrors[short] = (serverErrors[short] || 0) + 1;
        } catch (_) {
            /* not a line of the log */
        }
    }

    // ----- Start everything -----
    const screens = [];
    const pages = [];
    let chrome = null;
    const openChrome = () => startBrowser(path.join(work, 'chrome'));
    const record = (kind, answer) => meter.record(kind, answer);
    async function stop(reason) {
        if (stopping) return stopping;
        stopping = (async () => {
            say(`Stopping: ${reason}`);
            clearInterval(ticker);
            for (const screen of screens) screen.stop();
            for (const stream of streams.values()) stream.destroy();
            for (const step of cleanUp) await Promise.resolve(step()).catch(() => {});
            // What is left behind: the measurements, the logs and the pictures of the memory
            fs.cpSync(path.join(dataDir, 'logs'), path.join(folder, 'logs'), {
                recursive: true,
                force: true,
            });
            fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
            write({ type: 'stop', reason });
            finish();
        })();
        return stopping;
    }

    onStop(stop);
    const startedAt = Date.now();
    write({
        type: 'start',
        version: require('../../package.json').version,
        pid: process.pid,
        port,
        node: process.version,
        options: {
            screens: screenCount,
            films: titles,
            minutes,
            sampleSeconds,
            warmupMinutes,
            restartMb: RESTART_MB,
            heapMb: HEAP_MB,
        },
        plan: planFaults(minutes),
    });

    try {
        cleanUp.unshift(() => server && stopApp('SIGTERM'));
        await startApp();
        // On a very busy computer that takes long
        const healthy = async () => (await ask(`${server.url}/health`)).status === 200;
        for (let i = 0; !(await healthy()); i++) {
            if (i > 180) throw new Error('The server did not start, see server-output.log');
            await wait(SECOND);
        }

        // Every kind of display has a profile, so that all of them can be there at the same time
        const profiles = {
            wallart: { cinemaMode: false, wallartMode: { enabled: true } },
            cinema: { cinemaMode: true, cinema: { rotationIntervalMinutes: 1 } },
        };
        for (const [mode, settings] of Object.entries(profiles)) {
            const answer = await admin('/api/profiles', {
                method: 'POST',
                body: { id: mode, name: mode, settings },
            });
            if (!answer.ok) throw new Error(`No profile ${mode}: ${await answer.text()}`);
        }
        const useProfile = async (id, mode) => {
            const answer = await admin(`/api/devices/${id}`, {
                method: 'PATCH',
                body: { profileId: mode },
            });
            if (!answer.ok) throw new Error(`No profile for a screen: ${await answer.text()}`);
        };

        const modes = ['screensaver', 'wallart', 'cinema'];
        for (const [place, mode] of modes.entries()) {
            for (let i = 1; i <= Math.ceil((screenCount - place) / modes.length); i++) {
                // Ten new ones a minute are allowed, and the pages in Chrome are new too
                if (screens.length === 8) await wait(MINUTE);
                if (screens.length >= 8) await wait(6500);
                const name = `${mode}-${i}`;
                const screen = createScreen({ name, mode, url: server.url, record, isGone, pace });
                screens.push(screen);
                void screen.start();
                while (!screen.deviceId()) await wait(100);
                if (profiles[mode]) await useProfile(screen.deviceId(), mode);
            }
        }

        if (withBrowser) {
            cleanUp.unshift(() => chrome?.close());
            chrome = await openChrome();
            for (const mode of ['screensaver', 'wallart']) {
                const name = `page-${mode}`;
                const answer = await ask(`${server.url}/api/devices/register`, {
                    method: 'POST',
                    body: { installId: `install-${name}`, hardwareId: `hardware-${name}` },
                });
                const { deviceId } = JSON.parse(answer.text);
                if (profiles[mode]) await useProfile(deviceId, mode);
                pages.push(
                    await openDisplay(chrome, {
                        name,
                        mode,
                        url: server.url,
                        deviceId,
                        newCode: async () => {
                            const made = await admin(`/api/devices/${deviceId}/pairing-code`, {
                                method: 'POST',
                                body: {},
                            });
                            return (await made.json()).code;
                        },
                        isGone,
                        onProblem: text => write({ type: 'page-problem', text }),
                    })
                );
            }
        }
        await login();
        void follow('/api/admin/events');
        void follow('/api/admin/logs/stream', countError);
    } catch (error) {
        await stop(`could not start: ${error.message}`);
        throw error;
    }
    const all = [...screens, ...pages];

    // ----- Faults -----
    const upcoming = planFaults(minutes);
    /** @type {any} */
    let fault = { name: 'start', id: 0, endedAt: startedAt };
    let faultCount = 0;
    const refresh = () => admin('/api/admin/refresh-media', { method: 'POST' }).catch(() => {});

    async function beginFault({ name, minutes: length }) {
        const mine = { id: ++faultCount, name, minutes: length, startedAt: Date.now() };
        fault = mine;
        write({ type: 'fault', id: mine.id, name, minutes: round(length) });
        say(`Fault: ${name}`);
        if (name === 'media server gone') await plex.disconnect();
        if (name === 'media server slow') plex.setTrouble({ slowMs: 1500 });
        if (name === 'media server errors') plex.setTrouble({ status: 500 });
        if (name === 'media server silent') plex.setTrouble({ silent: true });
        // As if the refresh that comes every so often is just now
        if (name.startsWith('media server')) void refresh();
        if (name === 'library changes') {
            for (const id of library.change(100)) gone.add(id);
            mine.minutes = 0;
            void refresh();
        }
        if (name === 'screens lose their network') {
            for (const screen of screens) if (!screen.name.endsWith('-1')) screen.stop();
            for (const page of pages) await page.setNetwork(false);
        }
        if (name === RESTART || name === CRASH) {
            if (name === RESTART && snapshots) await takeSnapshot(`life-${life}`);
            await stopApp(name === CRASH ? 'SIGKILL' : 'SIGTERM');
        }
        mine.endsAt = Date.now() + mine.minutes * MINUTE;
    }

    async function endFault(mine) {
        const { name } = mine;
        if (name === 'media server gone') await plex.connect();
        else if (name.startsWith('media server')) plex.setTrouble(null);
        if (name === 'screens lose their network') {
            for (const screen of screens) if (!screen.isOn()) void screen.start();
            for (const page of pages) await page.setNetwork(true);
        }
        // From when the fault is over; the time to start the server is part of recovering
        mine.endedAt = Date.now();
        write({ type: 'fault-end', id: mine.id });
        if (name === RESTART || name === CRASH) await startApp();
    }

    /** What is still wrong after a fault, and when the last thing was right again */
    async function checkRecovery(mine) {
        const waitingFor = [];
        let rightAt = mine.endedAt;
        for (const page of pages) {
            await page.look(mine.endedAt).catch(error => {
                waitingFor.push(`${page.name} (${error.message})`);
            });
        }
        for (const screen of all) {
            const at = screen.checks.rightAgainAfter(mine.endedAt);
            if (at === null)
                waitingFor.push(
                    `${screen.name} (${screen.checks.waitingFor(mine.endedAt).join(', ')})`
                );
            else rightAt = Math.max(rightAt, at);
        }
        const state = await playlist();
        if (!state || state.failedSources || state.itemCount !== library.total)
            waitingFor.push(`the titles (${state?.itemCount ?? 'no answer'} of ${library.total})`);
        else {
            mine.titlesAt ||= Date.now();
            rightAt = Math.max(rightAt, mine.titlesAt);
        }
        return { waitingFor, rightAt };
    }

    const finishFault = (mine, result) => {
        write({ type: 'fault-result', id: mine.id, name: mine.name, ...result });
        say(`${mine.name}: ${result.result} ${round((result.recoveryMs || 0) / 1000)} s`);
        fault = null;
    };

    // ----- Samples -----
    let asleepUntil = 0;
    let before = { at: Date.now(), test: process.cpuUsage(), chrome: 0, server: 0, life: 0 };
    let sizes = null;
    let sampleCount = 0;
    let kept = 0;
    async function sample() {
        const busy = fault;
        const wrong = [];
        const seen = [];
        for (const page of pages) {
            try {
                const { share, picture } = await page.look();
                fs.writeFileSync(path.join(folder, `${page.name}.jpg`), picture);
                // To see later what was wrong
                if (page.checks.wrong().length && kept++ < 60) {
                    const time = new Date().toISOString().slice(0, 19).replace(/:/g, '-');
                    fs.writeFileSync(path.join(folder, `wrong-${time}-${page.name}.jpg`), picture);
                }
                seen.push({ name: page.name, share, ...(await page.measure()) });
            } catch (error) {
                wrong.push(`${page.name}: ${error.message}`);
                write({ type: 'page-problem', text: `${page.name} again: ${error.message}` });
                try {
                    if (!chrome.connected) chrome = await openChrome();
                    await page.reopen(chrome);
                } catch (/** @type {any} */ problem) {
                    write({ type: 'page-problem', text: `${page.name}: ${problem.message}` });
                }
            }
        }
        for (const screen of all)
            for (const text of screen.checks.wrong())
                if (screen.isOn()) wrong.push(`${screen.name}: ${text}`);
        let inside = null;
        try {
            inside = JSON.parse(fs.readFileSync(probeFile, 'utf8'));
        } catch (_) {
            /* just started, or not running */
        }
        // Thousands of pictures: not every time
        if (sampleCount++ % 5 === 0 || quick) {
            const folders = ['image_cache', 'logs', 'sessions'];
            sizes = {};
            for (const name of folders) sizes[name] = await folderSize(path.join(dataDir, name));
            sizes.other = await folderSize(dataDir, folders);
            for (const size of Object.values(sizes)) size.mb = round(size.mb);
        }
        const tree = await processTree(chrome?.process()?.pid);
        const now = Date.now();
        const cpu = process.cpuUsage();
        const share = seconds => round(seconds / ((now - before.at) / 1000));
        const own = (cpu.user + cpu.system - before.test.user - before.test.system) / 1e6;
        write({
            type: 'sample',
            life,
            awakeMinutes: round(awakeMs / MINUTE),
            fault: busy?.name || fault?.name || null,
            ...(now < asleepUntil && { afterSleep: true }),
            server: inside,
            ...meter.take(),
            ...(Object.keys(serverErrors).length && { serverErrors }),
            wrong,
            posters: `${all.filter(one => one.checks.works('poster')).length} of ${all.length}`,
            pages: seen,
            folders: sizes,
            load: {
                server:
                    inside && before.life === life
                        ? share(inside.cpuSeconds - before.server)
                        : null,
                test: share(own),
                chrome: tree && before.chrome ? share(tree.cpuSeconds - before.chrome) : null,
            },
            chromeMb: tree?.rssMb,
            // Work that waits for a processor, by core: above 1 the whole computer is busy
            computerLoad: round(os.loadavg()[0] / os.cpus().length),
            testMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
        });
        serverErrors = {};
        before = {
            at: now,
            test: cpu,
            chrome: tree?.cpuSeconds || 0,
            server: inside?.cpuSeconds || 0,
            life: inside ? life : 0,
        };
    }

    // ----- The clock -----
    let awakeMs = 0;
    let tickedAt = Date.now();
    let sampledAt = 0;
    let commandAt = 0;
    let checkedAt = 0;
    let working = false;
    async function tick() {
        const now = Date.now();
        const passed = now - tickedAt;
        if (passed > GAP_MS) {
            write({ type: 'gap', from: tickedAt, to: now });
            asleepUntil = now + WAKE_UP_MS;
            if (fault) fault.slept = true;
        } else awakeMs += passed;
        tickedAt = now;
        if (working || stopping) return;
        working = true;
        try {
            if (fault?.endsAt && !fault.endedAt && now >= fault.endsAt) await endFault(fault);
            if (fault?.endedAt && now - checkedAt >= 2 * SECOND) {
                const mine = fault;
                const { waitingFor, rightAt } = await checkRecovery(mine);
                checkedAt = Date.now();
                if (mine.slept && (!waitingFor.length || now > asleepUntil))
                    finishFault(mine, { result: 'not counted, the computer slept' });
                else if (!waitingFor.length)
                    finishFault(mine, { result: 'recovered', recoveryMs: rightAt - mine.endedAt });
                else if (now - mine.endedAt > RECOVERY_LIMIT_MS)
                    finishFault(mine, { result: 'not recovered', waitingFor });
            }
            if (awakeMs - sampledAt >= sampleSeconds * SECOND) {
                sampledAt = awakeMs;
                await sample();
            }
            // Somebody presses "next" in the admin
            if (!fault && awakeMs - commandAt >= 5 * MINUTE * pace) {
                commandAt = awakeMs;
                const screen = all[Math.floor(Math.random() * all.length)];
                const answer = await ask(
                    `${server.url}/api/devices/${screen.deviceId()}/command?wait=true`,
                    {
                        method: 'POST',
                        headers: { Authorization: `Bearer ${ADMIN.token}` },
                        body: { type: 'playback.next' },
                    }
                );
                record('command', answer);
                if (!/"status":"ok"/.test(answer.text || ''))
                    write({
                        type: 'note',
                        text: `No answer to "next" from ${screen.name}: ${answer.text || answer.error}`,
                    });
            }
            const next = upcoming[0];
            if (!fault && next && awakeMs >= next.at * MINUTE && now > asleepUntil) {
                upcoming.shift();
                await beginFault(next);
            }
            if (!fault && awakeMs >= minutes * MINUTE) {
                await sample();
                if (snapshots) await takeSnapshot(`life-${life}-end`);
                void stop('finished');
            }
        } catch (error) {
            write({ type: 'note', text: `Error in the test itself: ${error.stack}` });
            say(`Error in the test itself: ${error.message}`);
        } finally {
            working = false;
        }
    }
    ticker = setInterval(() => void tick(), SECOND);
    say(`Running at ${server.url} for ${minutes} minutes`);
    return { finished, stop, port };
}

module.exports = { startEndurance };
