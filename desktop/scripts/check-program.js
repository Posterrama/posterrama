#!/usr/bin/env node
/**
 * Does the server in a program that was just built really run? Starts it as the program does, in an
 * empty folder and on a free port, uses it for the first time and stops it.
 *   node desktop/scripts/check-program.js [folder with the program]
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ServerKeeper } = require('../src/server-keeper');
const { findPort } = require('../src/ports');

const out =
    process.argv[2] || process.env.POSTERRAMA_BUILD_DIR || path.join(__dirname, '../dist/out');
const mac = path.join(out, 'mac-universal', 'Posterrama.app', 'Contents');
const [command, resources] = fs.existsSync(mac)
    ? [path.join(mac, 'MacOS', 'Posterrama'), path.join(mac, 'Resources')]
    : [
          path.join(out, 'win-unpacked', 'Posterrama.exe'),
          path.join(out, 'win-unpacked', 'resources'),
      ];

(async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-program-'));
    const keeper = new ServerKeeper({
        command,
        args: [path.join(resources, 'server', 'server.js')],
        dataDir,
        logFile: path.join(dataDir, 'logs', 'program.log'),
        env: { ELECTRON_RUN_AS_NODE: '1' },
        choosePort: () => findPort(46300),
        times: { pauses: [] },
    });
    try {
        await keeper.start();
        if (keeper.state !== 'running') throw new Error('The server does not start');
        const { version } = await (await fetch(`${keeper.address}/health`)).json();
        const { version: wanted } = require('../../package.json');
        if (version !== wanted) throw new Error(`This is version ${version}, not ${wanted}`);
        // sharp and bcrypt have parts that are compiled for this system. The setup uses the second one.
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
        const answer = await fetch(`${keeper.address}/admin/setup`, {
            method: 'POST',
            headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: 'tester', password: 'made-up-password' }),
        });
        if (!answer.ok) throw new Error(`Setting up gives ${answer.status}`);
        const { pid } = /** @type {import('child_process').ChildProcess} */ (keeper.child);
        await keeper.stop();
        if (!keeper.lines.some(line => line.includes('Server cleanup completed')))
            throw new Error('The server did not stop in an orderly way');
        console.log(`Version ${version} started, was set up and stopped (process ${pid})`);
    } catch (error) {
        console.error(`${error.message}\n\n${keeper.lines.slice(-40).join('\n')}`);
        process.exitCode = 1;
    } finally {
        await keeper.stop();
        fs.rmSync(dataDir, { recursive: true, force: true });
    }
})();
