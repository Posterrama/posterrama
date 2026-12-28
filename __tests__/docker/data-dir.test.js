/**
 * Starts the real server the way the container image does: from a copy with only the files that
 * .dockerignore lets through, which may not be changed, with everything of the user in another folder.
 */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const root = path.resolve(__dirname, '..', '..');
let dir;
let app;
let data;
let child;
let output;

const freePort = () =>
    new Promise(resolve => {
        const server = net.createServer().listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            server.close(() => resolve(port));
        });
    });

function everything(folder, base = folder) {
    return fs.readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
        const file = path.join(folder, entry.name);
        if (entry.isSymbolicLink()) return [];
        const { mtimeMs } = fs.statSync(file);
        const name = path.relative(base, file);
        return entry.isDirectory() ? [name, ...everything(file, base)] : [`${name} ${mtimeMs}`];
    });
}

async function start(port) {
    output = '';
    const env = { ...process.env, POSTERRAMA_DATA_DIR: data, POSTERRAMA_IN_CONTAINER: 'true' };
    Object.assign(env, { SERVER_PORT: String(port), NODE_ENV: 'production' });
    for (const name of ['JEST_WORKER_ID', 'SESSION_SECRET', 'PM2_HOME', 'pm_id']) delete env[name];
    child = spawn(process.execPath, ['server.js'], { cwd: app, env });
    for (const stream of [child.stdout, child.stderr]) stream.on('data', text => (output += text));
    for (let tries = 0; tries < 200; tries++) {
        if (child.exitCode !== null) break;
        const answer = await fetch(`http://127.0.0.1:${port}/health`).catch(() => null);
        if (answer?.ok) return answer.json();
        await new Promise(resolve => setTimeout(resolve, 150));
    }
    throw new Error(`The server did not start:\n${output}`);
}

async function stop() {
    if (!child || child.exitCode !== null || child.signalCode) return;
    const gone = new Promise(resolve => child.once('exit', resolve));
    child.kill('SIGKILL');
    await gone;
}

beforeAll(async () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-image-')));
    app = path.join(dir, 'app');
    data = path.join(dir, 'data');
    fs.mkdirSync(app);
    const allowed = fs
        .readFileSync(path.join(root, '.dockerignore'), 'utf8')
        .split('\n')
        .filter(line => line.startsWith('!'))
        .map(line => line.slice(1));
    for (const name of allowed)
        fs.cpSync(path.join(root, name), path.join(app, name), { recursive: true });
    fs.symlinkSync(path.join(root, 'node_modules'), path.join(app, 'node_modules'));

    // The public page would take a fixed port
    fs.mkdirSync(data);
    const config = JSON.parse(fs.readFileSync(path.join(root, 'config.example.json'), 'utf8'));
    config.siteServer.enabled = false;
    fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify(config));
    spawnSync('chmod', ['-R', 'a-w', app]);
}, 60000);

afterAll(async () => {
    await stop();
    spawnSync('chmod', ['-R', 'u+w', app]);
    fs.rmSync(dir, { recursive: true, force: true });
});

test('keeps everything in the data folder, and finds it again in a new container', async () => {
    const before = everything(app);
    const port = await freePort();
    // The health check of the image: a command that succeeds only while the server answers
    const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
    const [, ...check] = JSON.parse(/^HEALTHCHECK.*\n\s+CMD (.*)$/m.exec(dockerfile)[1]);
    const healthy = () =>
        spawnSync(process.execPath, check, { env: { SERVER_PORT: String(port) } }).status;
    expect(healthy()).toBe(1);
    expect(await start(port)).toMatchObject({ status: 'ok' });
    expect(healthy()).toBe(0);
    await stop();

    expect(everything(app)).toEqual(before);
    for (const name of ['.env', 'config.json', 'sessions', 'cache', 'image_cache', 'logs'])
        expect(fs.existsSync(path.join(data, name))).toBe(true);
    const settings = fs.readFileSync(path.join(data, '.env'), 'utf8');
    expect(settings).toMatch(/^SESSION_SECRET=\S{32,}$/m);
    expect(fs.statSync(path.join(data, '.env')).mode & 0o777).toBe(0o600);

    await start(await freePort());
    await stop();
    expect(fs.readFileSync(path.join(data, '.env'), 'utf8')).toBe(settings);
}, 90000);

test('says it when the data folder cannot be used', () => {
    const result = spawnSync(process.execPath, ['server.js'], {
        cwd: app,
        env: { ...process.env, POSTERRAMA_DATA_DIR: path.join(app, 'package.json', 'data') },
        encoding: 'utf8',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('the folder of POSTERRAMA_DATA_DIR');
});
