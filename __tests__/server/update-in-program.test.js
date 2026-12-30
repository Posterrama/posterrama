/** As a program for macOS or Windows: no updates of its own files, and it stops with the program */
const { fork } = require('child_process');
const fs = require('fs');
const http = require('http');
const path = require('path');
const {
    BUYER,
    makeKeys,
    makeLicence,
    makePackage,
    downloadOf,
    makeFolder,
} = require('../../test-support/frontRow');
const {
    ADMIN,
    createAppFolder,
    freePort,
    startServer,
} = require('../../test-support/runningServer');

let dir, server, child, web;
afterEach(async () => {
    await server?.stop('SIGKILL');
    child?.kill('SIGKILL');
    web?.close();
    web?.closeAllConnections();
    server = child = web = undefined;
    fs.rmSync(dir, { recursive: true, force: true });
});

test('the admin page hears that this is a program, and no update starts', async () => {
    dir = createAppFolder();
    // No questions to GitHub from a test
    fs.writeFileSync(
        `${dir}/no-github.js`,
        "require('./utils/github').getLatestRelease = async () => ({ tag_name: 'v99.0.0', assets: [] });"
    );
    server = await startServer(dir, {
        env: { POSTERRAMA_IN_PROGRAM: 'true', NODE_OPTIONS: `--require=${dir}/no-github.js` },
    });
    expect(server.ready).toBe(true);
    const answer = await (await server.admin('/api/admin/update-check')).json();
    expect(answer).toMatchObject({ hasUpdate: true, container: false, program: true });
    for (const route of ['/api/admin/update/start', '/api/admin/update/rollback']) {
        const refused = await server.admin(route, { method: 'POST', body: {} });
        expect(refused.status).toBe(409);
        expect((await refused.json()).error).toContain('Check for a newer version');
    }
}, 60000);

test('Front Row lives in the folder of the user, renews itself there and is still there after an update', async () => {
    dir = createAppFolder();
    const data = path.join(dir, 'of-the-user');
    fs.mkdirSync(data);
    for (const name of ['config.json', '.env'])
        fs.renameSync(path.join(dir, name), path.join(data, name));

    const keys = makeKeys();
    const file = (version, built) => ({
        version,
        built,
        bytes: makePackage(keys.pack, { version, built }),
    });
    const files = [file('1.0.0', '2027-01-10')];
    let folder = makeFolder(keys, files);
    web = http.createServer((req, res) => {
        const body = folder[req.url.slice(1)];
        res.writeHead(body ? 200 : 404).end(body);
    });
    await new Promise(resolve => web.listen(0, '127.0.0.1', () => resolve(undefined)));
    const { port } = /** @type {import('net').AddressInfo} */ (web.address());
    fs.writeFileSync(
        path.join(data, 'front-row-keys.local.json'),
        JSON.stringify({ ...keys.trusted, downloadUrl: `http://127.0.0.1:${port}/` })
    );

    const start = async () => {
        server = await startServer(dir, {
            env: { POSTERRAMA_IN_PROGRAM: 'true', POSTERRAMA_DATA_DIR: data },
        });
        expect(server.ready).toBe(true);
    };
    const now = async () => {
        for (;;) {
            const answer = await (await server.admin('/api/admin/front-row')).json();
            if (!answer.busy) return answer;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    };
    await start();
    const licence = makeLicence(keys.sale, { download: downloadOf(keys) });
    const taken = await server.admin('/api/admin/front-row/licence', {
        method: 'PUT',
        body: { licence, ...BUYER },
    });
    expect(taken.status).toBe(200);
    expect(await now()).toMatchObject({ state: 'on', version: '1.0.0' });

    // The updater of Posterrama itself is off; this is something else
    files.push(file('1.1.0', '2027-02-10'));
    folder = makeFolder(keys, files);
    const looked = await server.admin('/api/admin/front-row/look', { method: 'POST' });
    expect(await looked.json()).toMatchObject({ state: 'on', version: '1.1.0' });
    expect(fs.readFileSync(path.join(data, 'front-row.prpack'))).toEqual(files[1].bytes);
    expect(fs.readdirSync(dir).filter(name => name.startsWith('front-row'))).toEqual([]);

    // Another copy of the program, without anything to fetch: all of it comes from the folder
    await server.stop('SIGTERM');
    folder = {};
    const next = createAppFolder();
    fs.renameSync(data, path.join(next, 'of-the-user'));
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(next, dir);
    await start();
    expect(await now()).toMatchObject({ state: 'on', version: '1.1.0' });
}, 60000);

test.each([
    ['the message to stop', () => child.send('stop')],
    ['the end of the program', () => child.disconnect()],
])(
    'stops in an orderly way after %s',
    async (_name, end) => {
        dir = createAppFolder();
        const port = await freePort();
        const { JEST_WORKER_ID: _worker, ...env } = process.env;
        child = fork(path.join(dir, 'server.js'), [], {
            cwd: dir,
            env: {
                ...env,
                NODE_ENV: 'production',
                SERVER_PORT: String(port),
                POSTERRAMA_IN_PROGRAM: 'true',
            },
            silent: true,
        });
        let output = '';
        child.stdout.on('data', data => (output += data));
        const exited = new Promise(resolve => child.once('exit', code => resolve(code)));
        const ask = () =>
            fetch(`http://127.0.0.1:${port}/health`, {
                headers: { Authorization: `Bearer ${ADMIN.token}` },
            }).then(
                answer => answer.ok,
                () => false
            );
        while (!(await ask())) await new Promise(resolve => setTimeout(resolve, 100));
        end();
        expect(await exited).toBe(0);
        expect(output).toContain('Server cleanup completed');
    },
    60000
);

test('saves and stops in an orderly way when the program is killed, with nobody left to read', async () => {
    dir = createAppFolder();
    const port = await freePort();
    fs.writeFileSync(
        `${dir}/note-exit.js`,
        "process.on('exit', code => require('fs').writeFileSync(__dirname + '/exit-code', String(code)));"
    );
    fs.writeFileSync(
        `${dir}/program.js`,
        "const { spawn } = require('child_process');" +
            "const server = spawn(process.execPath, ['--require', './note-exit.js', 'server.js'], { cwd: __dirname, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });" +
            'server.stdout.resume(); server.stderr.resume();'
    );
    const { JEST_WORKER_ID: _worker, ...env } = process.env;
    child = fork(path.join(dir, 'program.js'), [], {
        env: {
            ...env,
            NODE_ENV: 'production',
            SERVER_PORT: String(port),
            POSTERRAMA_IN_PROGRAM: 'true',
        },
    });
    const answers = () =>
        fetch(`http://127.0.0.1:${port}/health`).then(
            () => true,
            () => false
        );
    const until = async done => {
        while (!(await done())) await new Promise(resolve => setTimeout(resolve, 100));
    };
    await until(answers);
    child.kill('SIGKILL');
    await until(async () => !(await answers()));
    // Windows ends what a program started together with that program, without asking
    if (process.platform === 'win32') return;
    await until(() => fs.existsSync(`${dir}/exit-code`));
    expect(fs.readFileSync(`${dir}/exit-code`, 'utf8')).toBe('0');
}, 60000);
