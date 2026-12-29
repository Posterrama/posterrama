/**
 * What the extras of Front Row draw on a screen lies above the page. Whatever goes wrong in there,
 * the poster is back. With a made-up file and licence. Not part of the normal test run:
 * npm run test:browser
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');
const { startFakePlex } = require('../../test-support/fakePlex');
const { createAppFolder, startServer, ADMIN } = require('../../test-support/runningServer');
const { BUYER, makeKeys, makeLicence, makePackage } = require('../../test-support/frontRow');

const CHROME = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].find(file => file && fs.existsSync(file));

const keys = makeKeys();
let plex, server, browser, dir, page;

const send = (route, options) =>
    fetch(`${server.url}${route}`, {
        ...options,
        headers: { Authorization: `Bearer ${ADMIN.token}`, ...options.headers },
    });
/** Another version of the extras, with this for the screens */
const use = async (version, display, more = {}) => {
    const answer = await send('/api/admin/front-row/file', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: makePackage(keys.pack, { version, files: { 'public/display.js': display }, ...more }),
    });
    return { status: answer.status, ...(await answer.json()) };
};
const covers = text => `export const start = ({ layer }) => {
    layer.innerHTML = '<div style="position:absolute;inset:0;background:#000;color:#fff">${text}</div>';
    return { stop() { window.stopped = '${text}'; }, update() { window.updated = true; } };
};`;
const show = () => page.goto(`${server.url}/cinema`, { waitUntil: 'load' });
const layer = () => page.evaluate(() => document.getElementById('front-row')?.innerText ?? null);
const sees = text =>
    page.waitForFunction(
        text => (document.getElementById('front-row')?.innerText ?? null) === text,
        { timeout: 20000 },
        text
    );
const poster = () =>
    page.waitForFunction(
        () => /image\?/.test(document.getElementById('poster')?.style.backgroundImage || ''),
        { timeout: 20000 }
    );

before(async () => {
    plex = await startFakePlex();
    dir = createAppFolder({
        env: plex.env,
        config: { mediaServers: [plex.server], cinemaMode: true },
    });
    const { packageKeys, licenceKeys } = keys.trusted;
    fs.writeFileSync(
        path.join(dir, 'front-row-keys.local.json'),
        JSON.stringify({ packageKeys, licenceKeys })
    );
    server = await startServer(dir);
    assert.ok(server.ready, server.output());
    const answer = await send('/api/admin/front-row/licence', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ licence: makeLicence(keys.sale), ...BUYER }),
    });
    assert.equal(answer.status, 200, await answer.text());
    browser = await puppeteer.launch({
        executablePath: CHROME,
        args: process.env.CI ? ['--no-sandbox'] : [],
        protocolTimeout: 30000,
    });
    page = await browser.newPage();
});

after(async () => {
    await browser?.close();
    await server?.stop('SIGKILL');
    await plex?.stop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

test('without the file there are only posters', async () => {
    await show();
    await poster();
    assert.equal(await layer(), null);
});

test('the extras draw above the page, and a mouse goes through', async () => {
    assert.equal((await use('1.0.0', covers('one'))).status, 200);
    await show();
    await sees('one');
    await poster();
    const under = await page.evaluate(
        () => !document.elementFromPoint(50, 50)?.closest('#front-row')
    );
    assert.ok(under);
});

test('a mistake while drawing, or later, gives the poster back', async () => {
    const later = `export const start = ({ layer }) => {
        layer.innerHTML = '<div style="position:absolute;inset:0;background:#000">black</div>';
        setTimeout(() => { throw new Error('later'); }, 1500);
        return {};
    };`;
    await use('1.0.1', later);
    await show();
    await sees('black');
    await sees(null);
    await poster();
    for (const [version, code] of [
        ['1.0.2', `export const start = () => { throw new Error('at once'); };`],
        ['1.0.3', 'this is not a script'],
        [
            '1.0.4',
            `export const start = ({ layer }) => { layer.textContent = 'x'; Promise.reject(new Error('nobody caught it')); return {}; };`,
        ],
    ]) {
        await use(version, code);
        await show();
        await poster();
        await sees(null);
    }
});

test('an error in the server that nobody caught stops the extras, not Posterrama', async () => {
    const answer = await use('1.0.5', covers('five'), {
        server: `exports.start = () => { setTimeout(() => { throw new Error('nobody caught this'); }, 1500); };`,
    });
    assert.equal(answer.state, 'on');
    await new Promise(resolve => setTimeout(resolve, 2500));
    const now = await (await send('/api/admin/front-row', {})).json();
    assert.equal(now.state, 'off');
    assert.equal((await fetch(`${server.url}/health`)).status, 200);
    await show();
    await poster();
    assert.equal(await layer(), null);
});
