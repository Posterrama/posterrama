/**
 * Loaded into the server before its own code (node --require), to measure what can only be seen
 * from inside: writes a small file every few seconds. Changes nothing in the server itself.
 */
const fs = require('fs');
const { monitorEventLoopDelay } = require('perf_hooks');

const FILE = String(process.env.ENDURANCE_PROBE_FILE);
const EVERY_MS = Number(process.env.ENDURANCE_PROBE_MS) || 10000;
// How often to clean up the memory first, to see what is really in use
const CLEAN_MS = Number(process.env.ENDURANCE_CLEAN_MS) || 10 * 60 * 1000;
const parent = process.ppid;
const MB = 1024 * 1024;
const round = number => Math.round(number * 100) / 100;

const delay = monitorEventLoopDelay({ resolution: 20 });
delay.enable();
let cleanedAt = Date.now();
let clean = null;

const openFiles = () => {
    try {
        return fs.readdirSync('/dev/fd').length;
    } catch (_) {
        return null; // Windows
    }
};

function measure() {
    // Never stay behind when the test itself was killed
    if (process.ppid !== parent) return process.kill(process.pid, 'SIGTERM');
    const loop = { median: delay.percentile(50), p99: delay.percentile(99), max: delay.max };
    if (global.gc && Date.now() - cleanedAt >= CLEAN_MS) {
        global.gc();
        cleanedAt = Date.now();
        const { heapUsed, external } = process.memoryUsage();
        clean = { at: cleanedAt, heapMb: round(heapUsed / MB), externalMb: round(external / MB) };
        // Do not count the pause that this caused
        delay.reset();
    }
    const memory = process.memoryUsage();
    const active = {};
    for (const kind of process.getActiveResourcesInfo()) active[kind] = (active[kind] || 0) + 1;
    const cpu = process.cpuUsage();
    const result = {
        at: Date.now(),
        pid: process.pid,
        uptime: Math.round(process.uptime()),
        rssMb: round(memory.rss / MB),
        heapMb: round(memory.heapUsed / MB),
        heapTotalMb: round(memory.heapTotal / MB),
        externalMb: round(memory.external / MB),
        clean,
        files: openFiles(),
        sockets: active.TCPSocketWrap || 0,
        timers: active.Timeout || 0,
        // The meter waits 20 ms itself
        loopMs: {
            median: round(Math.max(0, loop.median / 1e6 - 20)),
            p99: round(Math.max(0, loop.p99 / 1e6 - 20)),
            max: round(Math.max(0, loop.max / 1e6 - 20)),
        },
        cpuSeconds: round((cpu.user + cpu.system) / 1e6),
    };
    if (delay.count > 0) delay.reset();
    fs.writeFile(`${FILE}.tmp`, JSON.stringify(result), error => {
        if (!error) fs.rename(`${FILE}.tmp`, FILE, () => {});
    });
}

setInterval(measure, EVERY_MS).unref();
