#!/usr/bin/env node
/*
 * Detached update runner: executes the AutoUpdater from a separate Node process
 * so stopping the PM2-managed app doesn't kill the updater mid-flight.
 */
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;

// Ensure we run from repo root (utils/..)
const appRoot = path.resolve(__dirname, '..');
process.chdir(appRoot);

// Lightweight file logger to survive parent shutdown
const logFile = path.join(appRoot, 'logs', 'updater-worker.log');
let __logWriteChain = Promise.resolve();
function log(level, msg, extra = {}) {
    const line = JSON.stringify({ level, msg, ...extra, ts: new Date().toISOString() }) + '\n';

    __logWriteChain = __logWriteChain.then(async () => {
        try {
            await fsp.mkdir(path.dirname(logFile), { recursive: true });
            await fsp.appendFile(logFile, line);
        } catch (e) {
            try {
                process.stderr.write(`[update-runner] log write failed: ${e && e.message}\n`);
            } catch (_e2) {
                // last resort: swallow to avoid throwing in logger
            }
        }
    });

    return __logWriteChain;
}

async function flushLogs() {
    try {
        await __logWriteChain;
    } catch (_) {
        // swallow
    }
}

// PM2 signals every process that descends from the app, also this one, when it restarts the app. The
// check that the new version starts, and the rollback when it does not, come after that.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => {});

/**
 * Two updaters work in the same folders and remove each other's files, so only one at a time, also
 * when somebody starts one by hand. The lock of an updater that was killed is free after a minute.
 */
async function lockUpdater() {
    const folder = path.join(appRoot, 'logs');
    await fsp.mkdir(folder, { recursive: true });
    return require('proper-lockfile').lock(folder, {
        lockfilePath: path.join(folder, 'updater.lock'),
        stale: 60000,
        // By default this ends the process, which would be halfway the update
        onCompromised: error => void log('warn', 'lost the lock', { error: error.message }),
    });
}

async function main() {
    let unlock = null;
    try {
        // Parse args: support --version X or -v X
        const args = process.argv.slice(2);
        let targetVersion = null;
        let dryRun = false;
        let force = false;
        let deferStop = !!process.env.PM2_HOME; // if spawned from PM2-managed app, defer stopping services
        for (let i = 0; i < args.length; i++) {
            const a = args[i];
            if ((a === '--version' || a === '-v') && args[i + 1]) {
                targetVersion = String(args[i + 1]);
                i++;
            } else if (a === '--dry-run' || a === '-n') {
                dryRun = true;
            } else if (a === '--defer-stop') {
                deferStop = true;
            } else if (a === '--no-defer-stop') {
                deferStop = false;
            } else if (a === '--force' || a === '-f') {
                force = true;
            }
        }

        await log('info', 'update-runner starting', { targetVersion, dryRun, force, deferStop });
        try {
            unlock = await lockUpdater();
        } catch (error) {
            // Not being able to make the lock is no reason to refuse the update
            if (error.code === 'ELOCKED')
                throw new Error('Another update is in progress', { cause: error });
            await log('warn', 'no lock', { error: error.message });
        }
        const autoUpdater = require('./updater');

        await autoUpdater.startUpdate(targetVersion, { dryRun, force, deferStop });
        await unlock?.().catch(() => {});
        await log('info', 'update-runner completed successfully');
        await flushLogs();
        process.exit(0);
    } catch (err) {
        await unlock?.().catch(() => {});
        await log('error', 'update-runner failed', { error: err && err.message });
        await flushLogs();
        // Best effort exit; rollback handled inside updater
        process.exit(1);
    }
}

main();
