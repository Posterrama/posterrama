/** Starting, stopping and bringing back the server, with a small server that does as it is told */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ServerKeeper } = require('../../desktop/src/server-keeper');
const { findPort } = require('../../desktop/src/ports');

const SERVER = `
const fs = require('fs');
const http = require('http');
if (fs.existsSync('broken')) { console.error('Error: the settings are broken'); process.exit(1); }
http.createServer((req, res) => {
    if (req.url === '/env') return res.end(JSON.stringify(process.env));
    res.end('ok');
    if (req.url === '/restart') setTimeout(() => process.exit(0), 20);
}).listen(process.env.SERVER_PORT);
process.on('message', message => {
    if (message !== 'stop' || fs.existsSync('deaf')) return;
    fs.writeFileSync('goodbye', '');
    process.exit(0);
});
`;

let dir, keeper, states;
beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-keeper-')));
    fs.writeFileSync(path.join(dir, 'server.js'), SERVER);
    states = [];
    keeper = new ServerKeeper({
        command: process.execPath,
        args: [path.join(dir, 'server.js')],
        dataDir: dir,
        logFile: path.join(dir, 'logs', 'program.log'),
        choosePort: () => findPort(46210),
        times: { pauses: [20, 20], poll: 20, stop: 300 },
    });
    keeper.on('state', state => states.push(state));
});
afterEach(async () => {
    await keeper.stop();
    fs.rmSync(dir, { recursive: true, force: true });
});

const has = name => fs.existsSync(path.join(dir, name));
const reaches = state =>
    new Promise(resolve => {
        const look = now => {
            if (now !== state) return;
            keeper.off('state', look);
            resolve(undefined);
        };
        keeper.on('state', look);
    });
const isAlive = pid => {
    try {
        return process.kill(pid, 0);
    } catch (_) {
        return false;
    }
};

test('starts, passes on the right surroundings, and stops in an orderly way', async () => {
    process.env.PM2_HOME = '/somewhere';
    await keeper.start();
    delete process.env.PM2_HOME;
    expect(keeper.state).toBe('running');
    const env = await (await fetch(`${keeper.address}/env`)).json();
    expect(env).toMatchObject({
        POSTERRAMA_DATA_DIR: dir,
        POSTERRAMA_IN_PROGRAM: 'true',
        SERVER_PORT: String(keeper.port),
    });
    expect(env.PM2_HOME).toBeUndefined();

    const { pid } = keeper.child;
    await keeper.stop();
    expect(has('goodbye')).toBe(true);
    expect(isAlive(pid)).toBe(false);
    expect(states).toEqual(['starting', 'running', 'stopping', 'stopped']);
});

test('a server that is killed comes back', async () => {
    await keeper.start();
    const { pid } = keeper.child;
    const back = reaches('running');
    process.kill(pid, 'SIGKILL');
    await back;
    expect(keeper.child.pid).not.toBe(pid);
    expect(keeper.failures).toBe(1);
});

test('the button in the admin to start again is no failure', async () => {
    await keeper.start();
    for (let i = 0; i < 4; i++) {
        const back = reaches('running');
        await fetch(`${keeper.address}/restart`);
        await back;
    }
    expect(keeper.failures).toBe(0);
});

test('gives up after repeated failure, and can say why', async () => {
    fs.writeFileSync(path.join(dir, 'broken'), '');
    const failed = new Promise(resolve => keeper.once('failed', () => resolve(undefined)));
    await keeper.start();
    await failed;
    expect(keeper.state).toBe('failed');
    // Once, although it said so three times
    expect(keeper.lastAttempt()).toEqual(['Error: the settings are broken']);
    expect(fs.readFileSync(path.join(dir, 'logs', 'program.log'), 'utf8')).toContain('broken');
    expect(states.filter(state => state === 'starting')).toHaveLength(1);

    // After somebody solved it
    fs.rmSync(path.join(dir, 'broken'));
    await keeper.start();
    expect(keeper.state).toBe('running');
});

test('a server that does not listen any more is ended anyway', async () => {
    fs.writeFileSync(path.join(dir, 'deaf'), '');
    await keeper.start();
    const { pid } = keeper.child;
    await keeper.stop();
    expect(isAlive(pid)).toBe(false);
});

test('stopping while it starts leaves nothing behind', async () => {
    const start = keeper.start();
    // The moment that the process is there, but does not answer yet
    while (!keeper.child) await new Promise(resolve => setTimeout(resolve, 1));
    await keeper.stop();
    await start;
    expect(keeper.child).toBeNull();
    expect(keeper.state).toBe('stopped');
});

test('the log stays small while the server runs for months', () => {
    const log = path.join(dir, 'logs', 'program.log');
    const line = `${'x'.repeat(1023)}\n`;
    for (let i = 0; i < 5000; i++) keeper.keep(line);
    expect(fs.readdirSync(path.dirname(log)).sort()).toEqual(['program.log', 'program.log.1']);
    expect(fs.statSync(log).size).toBeLessThan(2.1 * 1024 * 1024);
    expect(fs.statSync(`${log}.1`).size).toBeLessThan(2.1 * 1024 * 1024);
});
