#!/usr/bin/env node
/**
 * Shows whether Posterrama stays healthy for days: a real server with made-up titles, screens that
 * keep asking, and faults that come and go. Uses a folder, port and settings of its own.
 *
 *   node scripts/endurance.js                      about a minute, to see whether it works at all
 *   node scripts/endurance.js --hours 24 --background --folder /some/empty/folder
 *   node scripts/endurance.js report /some/folder  what it shows, also while it runs
 *   node scripts/endurance.js stop /some/folder
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const { parseArgs } = require('util');
const { format, summarize } = require('./lib/endurance-report');

const HELP = `Usage:
  node scripts/endurance.js [--minutes 1 | --hours 24] [--folder <empty folder>] [--background]
                            [--screens 6] [--titles 1200] [--no-browser]
  node scripts/endurance.js report <folder>
  node scripts/endurance.js stop <folder>`;

function readRows(folder) {
    const text = fs.readFileSync(path.join(folder, 'samples.jsonl'), 'utf8');
    return text.split('\n').flatMap(line => {
        try {
            return line ? [JSON.parse(line)] : [];
        } catch (_) {
            return []; // The last line can be half written
        }
    });
}

function report(folder) {
    const summary = summarize(readRows(folder));
    console.log(format(summary));
    return summary;
}

function stop(folder) {
    const { pid } = readRows(folder).find(row => row.type === 'start');
    let command = '';
    try {
        command = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
    } catch (_) {
        /* no such process */
    }
    if (!/endurance\.js/.test(command)) return console.log('It does not run any more.');
    process.kill(pid, 'SIGTERM');
    console.log(`Asked process ${pid} to stop. That takes up to half a minute.`);
}

async function main() {
    const { values, positionals } = parseArgs({
        allowPositionals: true,
        options: {
            minutes: { type: 'string' },
            hours: { type: 'string' },
            screens: { type: 'string' },
            titles: { type: 'string' },
            folder: { type: 'string' },
            background: { type: 'boolean' },
            'no-browser': { type: 'boolean' },
            help: { type: 'boolean' },
        },
    });
    const [command, target] = positionals;
    if (values.help || (command && !(['report', 'stop'].includes(command) && target)))
        return console.log(HELP);
    if (command === 'report') return void report(path.resolve(target));
    if (command === 'stop') return stop(path.resolve(target));

    const minutes = values.hours ? Number(values.hours) * 60 : Number(values.minutes || 1);
    if (!(minutes > 0)) throw new Error(HELP);
    const sizes = {};
    for (const name of ['screens', 'titles']) {
        if (values[name] === undefined) continue;
        sizes[name] = Number(values[name]);
        if (!(Number.isInteger(sizes[name]) && sizes[name] > 0)) throw new Error(HELP);
    }
    const folder = values.folder
        ? path.resolve(values.folder)
        : fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-endurance-'));

    if (values.background) {
        fs.mkdirSync(folder, { recursive: true });
        const log = fs.openSync(path.join(folder, 'endurance.log'), 'a');
        const args = ['--minutes', String(minutes), '--folder', folder];
        for (const [name, size] of Object.entries(sizes)) args.push(`--${name}`, String(size));
        if (values['no-browser']) args.push('--no-browser');
        // A group of its own, so that it goes on when this window closes
        const child = spawn(process.execPath, [__filename, ...args], {
            detached: true,
            stdio: ['ignore', log, log],
            cwd: folder,
        });
        child.unref();
        console.log(`Started as process ${child.pid}, results in ${folder}`);
        return;
    }

    const { startEndurance } = require('../test-support/endurance/run');
    let stopTest = null;
    const quit = async (reason, code) => {
        await stopTest?.(reason);
        process.exit(code);
    };
    process.on('SIGTERM', () => void quit('asked to stop', 0));
    process.on('SIGINT', () => void quit('asked to stop', 130));
    for (const event of ['uncaughtException', 'unhandledRejection'])
        process.on(event, error => {
            console.error(event, error);
            void quit(`error in the test itself: ${error?.message}`, 1);
        });
    const test = await startEndurance({
        onStop: how => (stopTest = how),
        minutes,
        folder,
        browser: !values['no-browser'],
        ...sizes,
        say: text => console.log(new Date().toLocaleTimeString('sv-SE'), text),
    });
    await test.finished;
    console.log();
    const { problems } = report(folder);
    console.log(`\nMeasurements: ${folder}`);
    process.exit(problems.length ? 1 : 0);
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
