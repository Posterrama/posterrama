/** Saving settings in a started server: several at once, and ports that are taken */
const fs = require('fs');
const net = require('net');
const path = require('path');
const { createAppFolder, freePort, startServer } = require('../../test-support/runningServer');

let dir, server, taken, takenPort;
beforeAll(async () => {
    dir = createAppFolder({ config: { clockFormat: '24h', transitionIntervalSeconds: 10 } });
    server = await startServer(dir);
    taken = net.createServer();
    await new Promise(resolve => taken.listen(0, () => resolve(null)));
    takenPort = /** @type {import('net').AddressInfo} */ (taken.address()).port;
}, 60000);
afterAll(async () => {
    taken?.close();
    await server?.stop('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
});

const file = name => fs.readFileSync(path.join(dir, name), 'utf8');
const stored = () => JSON.parse(file('config.json'));
const save = async (config, env = {}) => {
    const answer = await server.admin('/api/admin/config', {
        method: 'POST',
        body: { config, env },
    });
    return { status: answer.status, ...(await answer.json()) };
};

test('changes that are saved at the same moment are all kept', async () => {
    const schedule = body =>
        server.admin('/api/admin/config-backups/schedule', { method: 'POST', body });
    for (let round = 1; round <= 5; round++) {
        const answers = await Promise.all([
            save({ clockFormat: round % 2 ? '12h' : '24h' }, { MADE_UP_ONE: round }),
            save({ transitionIntervalSeconds: 20 + round }, { MADE_UP_TWO: round }),
            schedule({ enabled: true, time: `0${round}:15`, retention: round }),
            save({ wallartMode: { itemsPerScreen: 10 + round } }),
        ]);
        expect(answers.map(one => one.status)).toEqual([200, 200, 200, 200]);
        expect(stored()).toMatchObject({
            clockFormat: round % 2 ? '12h' : '24h',
            transitionIntervalSeconds: 20 + round,
            backups: { time: `0${round}:15`, retention: round },
            wallartMode: { itemsPerScreen: 10 + round },
        });
        expect(file('.env')).toContain(`MADE_UP_ONE=${round}\n`);
        expect(file('.env')).toMatch(new RegExp(`MADE_UP_TWO=${round}$`, 'm'));
    }
});

test('a port that is taken is refused and nothing is saved', async () => {
    const before = [file('config.json'), file('.env')];
    const cases = /** @type {any[]} */ ([
        ['serverPort', { serverPort: takenPort }, { SERVER_PORT: String(takenPort) }],
        ['serverPort', { serverPort: takenPort }],
        ['serverPort', {}, { SERVER_PORT: String(takenPort) }],
        ['serverPort', {}, { SERVER_PORT: '70000' }],
        ['siteServer.port', { siteServer: { enabled: true, port: takenPort } }],
        ['siteServer.port', { siteServer: { enabled: true, port: server.port } }],
    ]);
    for (const [field, config, env] of cases) {
        const answer = await save({ ...config, clockFormat: '24h' }, env);
        expect(answer).toMatchObject({ status: 400, code: 'port_unusable', field });
        expect(answer.error).toMatch(/^Port \d+ is /);
    }
    expect([file('config.json'), file('.env')]).toEqual(before);
});

test('a free port, the own port and a page that is off are fine', async () => {
    expect(await save({ serverPort: server.port })).toMatchObject({ status: 200 });
    expect(await save({ siteServer: { enabled: false, port: takenPort } })).toMatchObject({
        status: 200,
    });
    // The stored port of the page is taken, but this save is about something else
    expect(await save({ clockFormat: '12h' })).toMatchObject({ status: 200 });
    const port = await freePort();
    expect(await save({ serverPort: port }, { SERVER_PORT: String(port) })).toMatchObject({
        status: 200,
        restartRequired: true,
    });
    expect(stored().serverPort).toBe(port);
    expect(file('.env')).toContain(`SERVER_PORT=${port}`);
});
