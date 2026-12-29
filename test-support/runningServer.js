/**
 * A real server process in a folder of its own, for what only shows in a started server: startup,
 * files on disk, a crash. Starts from a copy, so nothing in the project folder changes.
 */

const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const bcrypt = require('bcrypt');

const ROOT = path.join(__dirname, '..');
const CODE = [
    'config',
    'docs/openapi-latest.json',
    'lib',
    'middleware',
    'public',
    'routes',
    'services',
    'sources',
    'utils',
    'config.example.env',
    'config.example.json',
    'config.schema.json',
    'ecosystem.config.js',
    'package.json',
    'server.js',
    'swagger.js',
];

const ADMIN = {
    username: 'tester',
    password: 'made-up-password',
    token: 'made-up-token-for-tests',
};

const freePort = () =>
    new Promise((resolve, reject) => {
        const probe = net.createServer();
        probe.once('error', reject);
        probe.listen(0, () => {
            const { port } = /** @type {import('net').AddressInfo} */ (probe.address());
            probe.close(() => resolve(port));
        });
    });

/** A folder with everything the server needs, and settings without any media server */
function createAppFolder({ config = {}, env = {}, parent = os.tmpdir() } = {}) {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(parent, 'posterrama-server-')));
    for (const name of CODE) {
        fs.cpSync(path.join(ROOT, name), path.join(dir, name), {
            recursive: true,
            mode: fs.constants.COPYFILE_FICLONE,
        });
    }
    fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
    const example = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.example.json'), 'utf8'));
    fs.writeFileSync(
        path.join(dir, 'config.json'),
        JSON.stringify({
            ...example,
            siteServer: { enabled: false, port: 4001 },
            // Or apps on the network of who runs the tests would find this one
            announce: { enabled: false },
            ...config,
        })
    );
    const values = {
        ADMIN_USERNAME: ADMIN.username,
        ADMIN_PASSWORD_HASH: `'${bcrypt.hashSync(ADMIN.password, 4)}'`,
        API_ACCESS_TOKEN: ADMIN.token,
        SESSION_SECRET: 'made-up-session-secret-that-is-long-enough',
        DEBUG: 'false',
        ...env,
    };
    fs.writeFileSync(
        path.join(dir, '.env'),
        Object.entries(values)
            .map(([key, value]) => `${key}=${value}\n`)
            .join('')
    );
    return dir;
}

/**
 * Start the server in a folder and wait until it answers, or until it has stopped by itself.
 * @param {string} dir - From createAppFolder()
 * @param {{env?: Object<string, string>, port?: number, nodeArgs?: string[], outputFile?: string, cwd?: string}} [options]
 *   cwd: folder to start it from, when that is not the one of the app
 *   outputFile: for what the server prints, instead of keeping it in memory for output()
 */
async function startServer(dir, { env = {}, port, nodeArgs = [], outputFile, cwd = dir } = {}) {
    const usedPort = port || (await freePort());
    const {
        JEST_WORKER_ID: _worker,
        PM2_HOME: _pm2,
        pm_id: _pmId,
        QUIET_TEST_LOGS: _quiet,
        ...inherited
    } = process.env;
    const printed = outputFile ? fs.openSync(outputFile, 'a') : 'pipe';
    const child = spawn(process.execPath, [...nodeArgs, path.join(dir, 'server.js')], {
        cwd,
        env: { ...inherited, NODE_ENV: 'production', SERVER_PORT: String(usedPort), ...env },
        stdio: ['ignore', printed, printed],
    });
    if (typeof printed === 'number') fs.closeSync(printed);
    let output = '';
    child.stdout?.on('data', data => (output += data));
    child.stderr?.on('data', data => (output += data));
    const exited = new Promise(resolve => child.once('exit', code => resolve({ code })));
    const url = `http://127.0.0.1:${usedPort}`;

    let running = true;
    void exited.then(() => (running = false));
    const deadline = Date.now() + 25000;
    let ready = false;
    while (running && !ready && Date.now() < deadline) {
        ready = await fetch(`${url}/health`).then(
            r => r.ok,
            () => false
        );
        if (!ready) await new Promise(resolve => setTimeout(resolve, 100));
    }

    return {
        dir,
        pid: child.pid,
        url,
        port: usedPort,
        ready,
        exited,
        output: () => output,
        stop: (signal = /** @type {NodeJS.Signals} */ ('SIGTERM')) => {
            if (running) child.kill(signal);
            return exited;
        },
        /** Request as admin */
        admin: (route, { body, ...options } = /** @type {any} */ ({})) =>
            fetch(`${url}${route}`, {
                ...options,
                headers: {
                    Authorization: `Bearer ${ADMIN.token}`,
                    ...(body && { 'Content-Type': 'application/json' }),
                    ...options.headers,
                },
                body: body && JSON.stringify(body),
            }),
    };
}

module.exports = { ADMIN, createAppFolder, freePort, startServer };
