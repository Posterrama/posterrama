/** A real server: whatever goes wrong with the extras, or without them, the posters go on */
const fs = require('fs');
const http = require('http');
const path = require('path');
const { createAppFolder, startServer } = require('../../test-support/runningServer');
const { BUYER, makeKeys, makeLicence, makePackage } = require('../../test-support/frontRow');

const keys = makeKeys();
let dir, server, other;

const install = code => {
    dir = createAppFolder();
    const { packageKeys, licenceKeys } = keys.trusted;
    const put = (name, data) => fs.writeFileSync(path.join(dir, name), data);
    put('front-row-keys.local.json', JSON.stringify({ packageKeys, licenceKeys }));
    put('front-row.json', JSON.stringify({ licence: makeLicence(keys.sale), owner: BUYER }));
    put('front-row.prpack', makePackage(keys.pack, { server: code }));
};
const start = async options => (server = await startServer(dir, options));
const status = async () => (await server.admin('/api/admin/front-row')).json();

afterEach(async () => {
    await server?.stop('SIGKILL');
    other?.closeAllConnections();
    other?.close();
    server = other = null;
    fs.rmSync(dir, { recursive: true, force: true });
});

test.each([
    [
        'two at the same moment',
        `Promise.reject(new Error('one')); Promise.reject(new Error('two'));`,
    ],
    [
        'one of fetch(), that only says where it is from in its cause',
        `fetch('http://127.0.0.1:1/');`,
    ],
])('errors that nobody caught: %s', async (_, mistake) => {
    install(`exports.start = () => { setTimeout(() => { ${mistake} }, 300); };`);
    await start();
    const end = Date.now() + 10000;
    let now;
    do {
        await new Promise(resolve => setTimeout(resolve, 100));
        now = await status();
    } while (now.state === 'on' && Date.now() < end);
    expect(now).toMatchObject({ state: 'off', problem: 'Front Row stopped after an error' });
    await new Promise(resolve => setTimeout(resolve, 300));
    expect((await fetch(`${server.url}/health`)).status).toBe(200);
});

test('extras that end the process are off after three times', async () => {
    install('exports.start = () => { setTimeout(() => process.exit(0), 1000); };');
    for (let i = 0; i < 3; i++) {
        await start();
        await server.exited;
    }
    await start();
    expect(await status()).toMatchObject({
        state: 'off',
        problem: 'This version went wrong three times in an hour, so it stays off',
    });
}, 60000);

test('a port that is taken, and restarts from the admin, are not the fault of the extras', async () => {
    install('exports.start = () => {};');
    other = http.createServer((req, res) => res.writeHead(503).end());
    await new Promise(resolve => other.listen(0, resolve));
    for (let i = 0; i < 2; i++) {
        await start({ port: other.address().port });
        expect((await server.exited).code).toBe(1);
    }
    for (let i = 0; i < 2; i++) {
        await start();
        await server.admin('/api/admin/restart-app', { method: 'POST' });
        await server.exited;
    }
    await start();
    expect(await status()).toMatchObject({ state: 'on', version: '1.0.0' });
}, 60000);
