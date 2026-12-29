/** Settings that people change in the files themselves, and an own way of starting the server */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createAppFolder, freePort, startServer } = require('../../test-support/runningServer');

let dir, server;

afterEach(async () => {
    await server?.stop('SIGKILL');
    server = null;
    fs.rmSync(dir, { recursive: true, force: true });
});

const levelNow = async () =>
    (await (await server.admin('/api/admin/logs/level')).json()).currentLevel;

describe('the level of the log', () => {
    const start = async env => {
        dir = createAppFolder({ env });
        server = await startServer(dir);
        // The level is looked at again shortly after the start
        await new Promise(resolve => setTimeout(resolve, 200));
    };

    test.each([
        [{ LOG_LEVEL: 'warn' }, 'warn'],
        [{ LOG_LEVEL: 'everything' }, 'info'],
        [{ LOG_LEVEL: 'warn', DEBUG: 'true' }, 'debug'],
    ])(
        '%j gives %s',
        async (env, level) => {
            await start(env);
            expect(await levelNow()).toBe(level);
        },
        60000
    );

    test('at debug level the log names the real time between clean-ups', async () => {
        await start({ DEBUG: 'true' });
        await server.admin('/api/admin/status');
        expect(server.output()).toContain('cache cleanup scheduled every 15 minutes');
    }, 60000);

    test('chosen in the admin stays after a restart, and is in the report', async () => {
        await start({});
        const answer = await server.admin('/api/admin/logs/level', {
            method: 'POST',
            body: { level: 'debug' },
        });
        expect(await answer.json()).toMatchObject({ newLevel: 'debug', stored: true });

        await server.stop();
        server = await startServer(dir);
        expect(await levelNow()).toBe('debug');
        const report = await (await server.admin('/api/admin/logs/download')).text();
        expect(report).toMatch(/^Log Level: +debug$/m);
    }, 60000);
});

test('serverPort in config.json counts when .env has no SERVER_PORT', async () => {
    const port = await freePort();
    dir = createAppFolder({ config: { serverPort: port } });
    server = await startServer(dir, { port, env: { SERVER_PORT: '' } });
    expect(server.ready).toBe(true);
}, 60000);

test('started from another folder it still works in its own', async () => {
    dir = createAppFolder({
        config: { localDirectory: { enabled: true, rootPath: 'media' } },
    });
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-elsewhere-'));
    try {
        server = await startServer(dir, { cwd: elsewhere });
        expect(server.ready).toBe(true);
        for (let i = 0; i < 50 && !fs.existsSync(path.join(dir, 'media')); i++)
            await new Promise(resolve => setTimeout(resolve, 100));
        expect(fs.existsSync(path.join(dir, 'media'))).toBe(true);
        expect(fs.readdirSync(elsewhere)).toEqual([]);
    } finally {
        fs.rmSync(elsewhere, { recursive: true, force: true });
    }
}, 60000);

test.each([
    ['mediaServers', 'x'],
    ['mediaServers', { a: 1 }],
    ['mediaServers', [null]],
    ['cinema', 'x'],
])(
    'a wrong %s in config.json gives a clear message: %j',
    async (key, value) => {
        dir = createAppFolder({ config: { [key]: value } });
        server = await startServer(dir);
        expect(server.ready).toBe(false);
        expect(server.output()).toContain('config.json is invalid');
        expect(server.output()).toContain(key);
        expect(server.output()).not.toContain('TypeError');
        // What was typed is still there to be corrected
        const now = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
        expect(now[key]).toEqual(value);
    },
    60000
);
