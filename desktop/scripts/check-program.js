#!/usr/bin/env node
/**
 * Does the program that was just built really run? Opens it once with an empty folder, uses it for the
 * first time and closes it. Nothing appears on the screen but the icon.
 *   node desktop/scripts/check-program.js [darwin|win32]
 */
const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const platform = process.argv[2] || process.platform;
if (platform !== process.platform) {
    console.log(`Not opened: a program for ${platform} does not run on this computer`);
    process.exit(0);
}

const out = process.env.POSTERRAMA_BUILD_DIR || path.join(__dirname, '..', 'dist', 'out');
const inside = path.join(out, 'mac-universal', 'Posterrama.app', 'Contents');
const [command, resources] =
    platform === 'darwin'
        ? [path.join(inside, 'MacOS', 'Posterrama'), path.join(inside, 'Resources')]
        : [
              path.join(out, 'win-unpacked', 'Posterrama.exe'),
              path.join(out, 'win-unpacked', 'resources'),
          ];
const { version: wanted } = require('../../package.json');

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(what, ask, seconds) {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(250)) {
        const answer = await ask();
        if (answer) return answer;
    }
    throw new Error(`${what}: not within ${seconds} seconds`);
}

(async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-program-'));
    const readLog = () => {
        try {
            return fs.readFileSync(path.join(home, 'Data', 'logs', 'program.log'), 'utf8');
        } catch (_) {
            return '';
        }
    };
    const program = spawn(command, [], {
        env: { ...process.env, POSTERRAMA_PROGRAM_DIR: home, POSTERRAMA_PROGRAM_QUIET: 'true' },
        stdio: 'ignore',
    });
    let ended = '';
    program.once('error', error => (ended = error.message));
    program.once('exit', (code, signal) => (ended ||= `code ${code ?? signal}`));

    let address = '';
    const health = () =>
        fetch(`${address}/health`).then(
            answer => answer.json(),
            () => null
        );
    try {
        const { version } = await until(
            'The server answers',
            () => {
                if (ended) throw new Error(`The program ended by itself: ${ended}`);
                if (readLog().includes('Posterrama does not start'))
                    throw new Error('The server does not start');
                // Only the port of this program itself: something else can be on the usual one
                const port = [...readLog().matchAll(/start on port (\d+)/g)].pop()?.[1];
                address = `http://127.0.0.1:${port}`;
                return port && health();
            },
            90
        );
        if (version !== wanted) throw new Error(`This is version ${version}, not ${wanted}`);

        // sharp and bcrypt have parts that are compiled for this system. Setting up uses the second.
        const picture = execFileSync(
            command,
            [
                '-e',
                "require(process.argv[1])({ create: { width: 9, height: 9, channels: 3, background: 'red' } }).webp().toBuffer().then(b => console.log(b.length))",
                path.join(resources, 'server', 'node_modules', 'sharp'),
            ],
            { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8' }
        );
        if (!(Number(picture) > 0)) throw new Error('Pictures cannot be made');
        const answer = await fetch(`${address}/admin/setup`, {
            method: 'POST',
            headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: 'tester', password: 'made-up-password' }),
        });
        if (!answer.ok) throw new Error(`Setting up gives ${answer.status}`);

        program.kill();
        await until('The program closes', () => ended, 20);
        await until('The server stops with it', async () => !(await health()), 20);
        console.log(`Posterrama ${version} opened, was set up and closed`);
    } catch (error) {
        console.error(`${error.message}\n\n${readLog().split('\n').slice(-40).join('\n')}`);
        process.exitCode = 1;
    } finally {
        if (!ended) program.kill('SIGKILL');
        await wait(500);
        fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    }
})();
