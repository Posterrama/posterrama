/**
 * Turns the samples of an endurance test (scripts/endurance.js) into a short summary with a
 * verdict: does anything keep growing, and did everything recover after each fault.
 */

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
// Three times as much work as the processors can do
const OVERLOADED = 3;

const isNumber = value => typeof value === 'number' && Number.isFinite(value);

function median(list) {
    if (!list.length) return null;
    const sorted = [...list].sort((a, b) => a - b);
    const middle = sorted.length >> 1;
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** The median of every part of the time, so that a peak does not count and long runs stay quick */
function thinOut(points, most = 120) {
    if (points.length <= most) return points;
    const thin = [];
    for (let i = 0; i < most; i++) {
        const part = points.slice(
            Math.floor((i * points.length) / most),
            Math.floor(((i + 1) * points.length) / most)
        );
        thin.push({ at: median(part.map(p => p.at)), value: median(part.map(p => p.value)) });
    }
    return thin;
}

/** The middle one of the slopes between all pairs of points: a few odd values do not matter */
function slopePerHour(points) {
    const slopes = [];
    for (let i = 0; i < points.length; i++) {
        for (let j = i + 1; j < points.length; j++) {
            const hours = (points[j].at - points[i].at) / HOUR;
            if (hours > 0) slopes.push((points[j].value - points[i].value) / hours);
        }
    }
    return median(slopes) || 0;
}

/**
 * Whether something keeps growing. Not the difference between start and end: a cache that fills up
 * grows as well, but stops, and one peak at the end says nothing.
 *
 * @param {Array<{at: number, value: number}>} points - In order of time, after the warm-up
 * @param {{min: number, minPoints?: number, minHours?: number}} options - min: growth over the
 *   whole time that is too small to matter
 * @returns {{verdict: 'steady'|'growing'|'too short', from: number|null, to: number|null,
 *   perHour: number, hours: number}}
 */
function trend(points, { min, minPoints = 10, minHours = 0.75 }) {
    const real = points.filter(point => isNumber(point.value));
    const hours = real.length ? (real[real.length - 1].at - real[0].at) / HOUR : 0;
    const part = thinOut(real);
    const edge = Math.max(1, Math.floor(part.length / 10));
    const from = median(part.slice(0, edge).map(point => point.value));
    const to = median(part.slice(-edge).map(point => point.value));
    if (real.length < minPoints || hours < minHours) {
        return { verdict: 'too short', from, to, perHour: 0, hours };
    }
    const perHour = slopePerHour(part);
    const half = Math.floor(part.length / 2);
    const halves = [part.slice(0, half), part.slice(half)].map(slopePerHour);
    // How far the values usually are from the line
    const line = point => perHour * ((point.at - part[0].at) / HOUR);
    const base = median(part.map(point => point.value - line(point)));
    const noise = median(part.map(point => Math.abs(point.value - line(point) - base)));
    const growth = perHour * hours;
    const growing =
        growth >= min &&
        growth > 2 * noise &&
        // In both halves, and still at a good part of the speed: otherwise it is settling
        halves[0] > 0 &&
        halves[1] > perHour * 0.25;
    return { verdict: growing ? 'growing' : 'steady', from, to, perHour, hours };
}

/** What is followed: where it is in a sample, and the growth that is too small to matter */
const SERVER = [
    { name: 'memory in use', unit: 'MB', min: 4, of: s => s.server?.clean?.heapMb, clean: true },
    { name: 'whole process', unit: 'MB', min: 40, of: s => s.server?.rssMb },
    { name: 'buffers', unit: 'MB', min: 8, of: s => s.server?.externalMb },
    { name: 'open files', unit: '', min: 15, of: s => s.server?.files },
    { name: 'connections', unit: '', min: 10, of: s => s.server?.sockets },
    { name: 'timers', unit: '', min: 10, of: s => s.server?.timers },
];
const PAGE = [
    { name: 'memory in use', unit: 'MB', min: 3, of: page => page.heapMb },
    { name: 'elements', unit: '', min: 400, of: page => page.nodes },
    { name: 'listeners', unit: '', min: 60, of: page => page.listeners },
];
const FOLDERS = [
    { name: 'sessions', min: 50, of: s => s.folders?.sessions?.files, unit: 'files' },
    // The log files are replaced after 5 times 5 MB for both kinds
    { name: 'logs', min: 60, of: s => s.folders?.logs?.mb, unit: 'MB' },
    // Settings, screens and backups
    { name: 'other data', min: 20, of: s => s.folders?.other?.mb, unit: 'MB' },
];

const group = (list, keyOf) => {
    const groups = new Map();
    for (const item of list) {
        const key = keyOf(item);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(item);
    }
    return groups;
};

/** Follow some values in the longest stretch between two starts, without the time to warm up */
function follow(list, wanted, warmupMs) {
    return wanted.map(({ name, unit, min, of, clean }) => {
        const points = list
            // The time of the start of the stretch counts, not of the test
            .filter(sample => sample.at - list[0].at >= warmupMs)
            .map(sample => ({
                at: (clean && sample.server.clean?.at) || sample.at,
                value: of(sample),
            }))
            .filter((point, i, all) => i === 0 || point.at !== all[i - 1].at);
        return { name, unit, ...trend(points, { min }) };
    });
}

const longest = groups =>
    [...groups.values()].reduce(
        (best, list) =>
            !best || list[list.length - 1].at - list[0].at > best[best.length - 1].at - best[0].at
                ? list
                : best,
        null
    );

/**
 * @param {any[]} rows - The lines of samples.jsonl
 * @param {{now?: number}} [options]
 */
function summarize(rows, { now = Date.now() } = {}) {
    const start = rows.find(row => row.type === 'start') || { at: rows[0]?.at || now, options: {} };
    const stop = rows.find(row => row.type === 'stop');
    const samples = rows.filter(row => row.type === 'sample');
    const gaps = rows.filter(row => row.type === 'gap');
    const last = samples[samples.length - 1];
    const asleepMs = gaps.reduce((sum, gap) => sum + (gap.to - gap.from), 0);
    const end = stop?.at || last?.at || start.at;
    const awakeHours = Math.max(0, end - start.at - asleepMs) / HOUR;
    const warmupMs = (start.options.warmupMinutes ?? 60) * MINUTE;

    // Memory starts again with every start of the server or page
    const life = longest(
        group(
            samples.filter(s => s.server),
            s => s.life
        )
    );
    const server = life ? follow(life, SERVER, warmupMs) : [];
    const pages = [];
    const looks = samples.flatMap(s => (s.pages || []).map(page => ({ ...page, at: s.at })));
    for (const [name, list] of group(looks, page => page.name)) {
        const stretch = longest(
            group(
                list.filter(page => isNumber(page.heapMb)),
                p => p.loads
            )
        );
        pages.push({
            name,
            loads: Math.max(0, ...list.map(page => page.loads || 0)),
            values: stretch ? follow(stretch, PAGE, warmupMs) : [],
        });
    }
    const folders = samples.length
        ? follow(
              samples.filter(s => s.folders),
              FOLDERS,
              warmupMs
          )
        : [];

    // When the whole computer has far too much to do, slow answers say nothing about Posterrama
    const overloaded = samples.filter(s => s.computerLoad > OVERLOADED);
    const quiet = samples.filter(s => !s.fault && !s.afterSleep && !(s.computerLoad > OVERLOADED));
    const speed = list => ({
        median: median(list.map(s => s.requests?.median).filter(isNumber)),
        slow: median(list.map(s => s.requests?.p95).filter(isNumber)),
        slowest: list.length ? Math.max(0, ...list.map(s => s.requests?.slowest || 0)) : null,
    });
    const warm = quiet.filter(s => s.at - start.at >= warmupMs);
    const quarter = Math.floor(warm.length / 4);
    const [early, late] = [speed(warm.slice(0, quarter)), speed(warm.slice(-quarter))];
    const slower =
        quarter >= 5 && late.median > 2 * early.median && late.median - early.median > 20;

    const faults = rows
        .filter(row => row.type === 'fault')
        .map(fault => {
            const result = rows.find(row => row.type === 'fault-result' && row.id === fault.id);
            return { ...fault, ...(result || { result: 'not finished' }), at: fault.at };
        });
    const wrong = quiet.filter(s => s.wrong?.length);
    const wrongScreens = {};
    for (const sample of wrong)
        for (const text of sample.wrong) wrongScreens[text] = (wrongScreens[text] || 0) + 1;
    const errors = {};
    for (const sample of quiet)
        for (const [text, count] of Object.entries(sample.errors || {}))
            errors[text] = (errors[text] || 0) + count;
    const requests = quiet.reduce((sum, s) => sum + (s.requests?.count || 0), 0);
    const failed = Object.values(errors).reduce((sum, count) => sum + count, 0);
    const crashes = rows.filter(row => row.type === 'crash');

    const problems = [];
    const unsure = [];
    const judge = (label, values) => {
        for (const value of values) {
            const what = `${label}: ${value.name}`;
            if (value.verdict === 'growing') {
                problems.push(
                    `${what} keeps growing, ${number(value.perHour * 24)} ${value.unit} a day`.trim()
                );
            } else if (value.verdict === 'too short') unsure.push(what);
        }
    };
    judge('Server', server);
    for (const page of pages) judge(`Page ${page.name}`, page.values);
    judge('Disk', folders);
    for (const crash of crashes) problems.push(`The server stopped by itself (${crash.why})`);
    for (const fault of faults.filter(one => one.result === 'not recovered'))
        problems.push(`Not right again after "${fault.name}": ${fault.waitingFor?.join(', ')}`);
    if (slower)
        problems.push(
            `Answers became slower: from ${number(early.median)} to ${number(late.median)} ms`
        );
    if (failed > 3 && failed / requests > 0.001)
        problems.push(`${failed} of ${requests} requests failed without a fault`);
    // One look at a bad moment is no problem, a screen that is often wrong is
    if (quiet.length && wrong.length / quiet.length > 0.01 && wrong.length > 1)
        problems.push(`A screen was not right in ${wrong.length} of ${quiet.length} quiet samples`);

    const running = !stop && !!last && now - last.at < 5 * MINUTE;
    let verdict = 'healthy';
    if (problems.length) verdict = 'not healthy';
    else if (!samples.length) verdict = 'nothing measured';
    else if (server.length && server[0].verdict === 'too short')
        verdict = faults.some(fault => fault.result === 'recovered')
            ? 'recovers, but too short to say something about memory'
            : 'too short to say';
    return {
        verdict,
        problems,
        unsure,
        state: stop ? `stopped (${stop.reason})` : running ? 'running' : 'broken off',
        version: start.version,
        screens: start.options.screens,
        films: start.options.films,
        start: start.at,
        end,
        awakeHours,
        plannedHours: (start.options.minutes || 0) / 60,
        gaps,
        asleepMs,
        life: life && { hours: (life[life.length - 1].at - life[0].at) / HOUR, starts: last.life },
        server,
        pages,
        folders,
        cache: last?.folders?.image_cache,
        answers: speed(quiet),
        faults,
        quiet: quiet.length,
        overloaded: overloaded.length,
        wrong: wrong.length,
        wrongScreens,
        errors,
        requests,
        failed,
        load: {
            server: average(samples.map(s => s.load?.server)),
            test: average(samples.map(s => s.load?.test)),
            chrome: average(samples.map(s => s.load?.chrome)),
        },
        restartMb: start.options.restartMb,
        samples: samples.length,
    };
}

function average(list) {
    const real = list.filter(isNumber);
    return real.length ? real.reduce((sum, value) => sum + value, 0) / real.length : null;
}

function number(value) {
    if (!isNumber(value)) return '-';
    const size = Math.abs(value);
    return value.toFixed(size >= 100 ? 0 : size >= 1 ? 1 : 2).replace(/\.0+$/, '');
}

function duration(ms) {
    if (!isNumber(ms)) return '-';
    if (ms < 120 * 1000) return `${number(ms / 1000)} s`;
    if (ms < 2 * HOUR) return `${number(ms / MINUTE)} min`;
    return `${number(ms / HOUR)} hours`;
}

/** The summary as plain text */
function format(summary) {
    const lines = [];
    const say = (text = '') => lines.push(text);
    const table = values => {
        for (const { name, unit, from, to, perHour, verdict } of values)
            say(
                `  ${name.padEnd(15)} ${`${number(from)} -> ${number(to)} ${unit}`.padEnd(24)} ` +
                    (verdict === 'too short'
                        ? 'too short to say'
                        : `${verdict} (${number(perHour * 24)} a day)`)
            );
    };
    say(`VERDICT: ${summary.verdict}`);
    for (const problem of summary.problems) say(`  - ${problem}`);
    say();
    say(
        `Posterrama ${summary.version}, ${summary.state}: ${number(summary.awakeHours)} of ` +
            `${number(summary.plannedHours)} hours, ${summary.samples} samples, since ` +
            new Date(summary.start).toLocaleString('sv-SE')
    );
    if (summary.screens)
        say(
            `${summary.screens} imitated screens, ${summary.films || 1200} films on the media server`
        );
    if (summary.gaps.length)
        say(
            `The computer slept ${summary.gaps.length} times, ${duration(summary.asleepMs)} in all. ` +
                'That does not count.'
        );
    if (summary.overloaded)
        say(
            `The computer had far too much other work in ${summary.overloaded} samples. ` +
                'Errors and slow answers in those do not count.'
        );
    if (summary.life) {
        say();
        say(
            `Server, longest time without a restart: ${duration(summary.life.hours * HOUR)} ` +
                `(${summary.life.starts} starts). After warming up:`
        );
        table(summary.server);
        if (summary.restartMb)
            say(`  PM2 restarts the smallest machines at ${summary.restartMb} MB for the process`);
    }
    for (const page of summary.pages) {
        say();
        say(`Page ${page.name}, loaded ${page.loads} times:`);
        table(page.values);
    }
    say();
    say(
        `Answers: usually ${number(summary.answers.median)} ms, slow ones ` +
            `${number(summary.answers.slow)} ms, slowest ${number(summary.answers.slowest)} ms`
    );
    say(`Requests without a fault: ${summary.requests}, failed: ${summary.failed}`);
    for (const [text, count] of Object.entries(summary.errors).slice(0, 8))
        say(`  ${count} x ${text}`);
    say(`Quiet samples in which a screen was not right: ${summary.wrong} of ${summary.quiet}`);
    for (const [text, count] of Object.entries(summary.wrongScreens).slice(0, 8))
        say(`  ${count} x ${text}`);
    if (summary.cache)
        say(`Pictures on disk: ${number(summary.cache.mb)} MB, ${summary.cache.files} files`);
    table(summary.folders);
    say();
    say('Faults, and how long until everything was right again:');
    for (const [name, list] of group(summary.faults, fault => fault.name)) {
        const times = list.filter(one => one.result === 'recovered').map(one => one.recoveryMs);
        const others = group(
            list.filter(one => one.result !== 'recovered'),
            one => one.result
        );
        say(
            `  ${name.padEnd(28)} ${times.length} of ${list.length} recovered` +
                (times.length
                    ? `, usually ${duration(median(times))}, longest ${duration(Math.max(...times))}`
                    : '') +
                [...others].map(([result, some]) => `, ${some.length} ${result}`).join('')
        );
    }
    say();
    const { server, test, chrome } = summary.load;
    say(
        `Load in cores: server ${number(server)}, imitation ${number(test)}, Chrome ${number(chrome)}`
    );
    return lines.join('\n');
}

module.exports = { format, median, summarize, trend };
