/**
 * What the extras of Front Row draw on a screen lies above the page. Whatever goes wrong in there,
 * the poster is back. With a made-up file and licence. Not part of the normal test run:
 * npm run test:browser
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const puppeteer = require('puppeteer');
const { startFakePlex } = require('../../test-support/fakePlex');
const { createAppFolder, startServer, ADMIN } = require('../../test-support/runningServer');
const {
    BUYER,
    makeKeys,
    makeLicence,
    makePackage,
    downloadOf,
    makeFolder,
} = require('../../test-support/frontRow');

const CHROME = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].find(file => file && fs.existsSync(file));

const keys = makeKeys();
let plex, server, browser, dir, page, web;
/** What can be fetched from the internet; nothing until a test puts something there */
let folder = {};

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
    web = http.createServer((req, res) => {
        const body = folder[req.url.slice(1)];
        res.writeHead(body ? 200 : 404).end(body);
    });
    await new Promise(resolve => web.listen(0, '127.0.0.1', resolve));
    const { packageKeys, licenceKeys, indexKeys } = keys.trusted;
    const downloadUrl = `http://127.0.0.1:${web.address().port}/`;
    fs.writeFileSync(
        path.join(dir, 'front-row-keys.local.json'),
        JSON.stringify({ packageKeys, licenceKeys, indexKeys, downloadUrl })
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
    web?.close();
    web?.closeAllConnections();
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

test('a part that did not come over the network is fetched again', async () => {
    const asked = [];
    await page.setCacheEnabled(false);
    await page.setBypassServiceWorker(true);
    const network = await page.createCDPSession();
    // The first address never works, as in a browser that remembers that it did not
    network.on('Fetch.requestPaused', ({ requestId, request }) => {
        asked.push(request.url.split('?')[1]);
        return /&try=1/.test(request.url)
            ? network.send('Fetch.continueRequest', { requestId })
            : network.send('Fetch.failRequest', { requestId, errorReason: 'ConnectionReset' });
    });
    await network.send('Fetch.enable', { patterns: [{ urlPattern: '*/front-row/display.js*' }] });
    await show();
    await poster();
    await page.evaluate(() => window.PosterramaCore.fetchConfig());
    await sees('one');
    assert.deepEqual(asked, ['v=1.0.0', 'v=1.0.0&try=1']);
    await network.detach();
    await page.setCacheEnabled(true);
    await page.setBypassServiceWorker(false);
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

test('an error in the server that nobody caught gives the version of before back', async () => {
    const answer = await use('1.0.5', covers('five'), {
        server: `exports.start = () => { setTimeout(() => { throw new Error('nobody caught this'); }, 1500); };`,
    });
    assert.equal(answer.state, 'on');
    await new Promise(resolve => setTimeout(resolve, 2500));
    const now = await (await send('/api/admin/front-row', {})).json();
    assert.equal(now.version, '1.0.0');
    assert.match(now.problem, /^Version 1\.0\.5 did not work/);
    assert.equal((await fetch(`${server.url}/health`)).status, 200);
    await show();
    await poster();
    await sees('one');
});

test('in the admin: fill in the licence and the extras come by themselves, newer ones too', async () => {
    const file = (version, built) => ({
        version,
        built,
        bytes: makePackage(keys.pack, {
            version,
            built,
            files: {
                'public/display.js': covers(version),
                'public/admin.js': `export const draw = place => { place.textContent = 'Choices of ${version}'; };`,
            },
        }),
    });
    const ONE = file('2.0.0', '2027-01-10');
    await send('/api/admin/front-row/licence', { method: 'DELETE' });
    fs.rmSync(path.join(dir, 'front-row.prpack'), { force: true });
    const admin = await browser.newPage();
    await admin.setViewport({ width: 1280, height: 1200 });
    await admin.goto(`${server.url}/admin`, { waitUntil: 'load' });
    await admin.type('#username', ADMIN.username);
    await admin.type('#password', ADMIN.password);
    await Promise.all([admin.waitForNavigation(), admin.click('button[type=submit]')]);
    const reads = text =>
        admin.waitForFunction(
            text => document.body.innerText.includes(text),
            // This tab can be behind the screen, where nothing is drawn
            { polling: 200 },
            text
        );
    const press = text =>
        admin.evaluate(
            text =>
                [...document.querySelectorAll('button')]
                    .find(one => one.textContent.trim() === text)
                    .click(),
            text
        );
    await admin.evaluate(() => (location.hash = 'system/front-row'));
    await reads('Order number');
    const licence = makeLicence(keys.sale, { download: downloadOf(keys) });
    await admin.evaluate(
        values => {
            const inputs = document.querySelectorAll('.form textarea, .form input');
            inputs.forEach((input, i) => (input.value = values[i]));
        },
        [licence, BUYER.name, BUYER.mail, BUYER.order]
    );
    // Nothing is there yet
    await press('Turn on Front Row');
    await reads('The extras could not be downloaded');
    folder = makeFolder(keys, [ONE]);
    await press('Try again');
    await reads('Choices of 2.0.0');
    await reads('They come by themselves');
    await press('Look now');
    await reads('You have the newest version');
    await page.bringToFront();
    await show();
    await sees('2.0.0');
    folder = makeFolder(keys, [ONE, file('2.1.0', '2027-02-10')]);
    await press('Look now');
    await reads('Choices of 2.1.0');
    // The screen that is on takes the newer one
    await sees('2.1.0');
    if (process.env.PICTURES)
        await admin.screenshot({ path: path.join(process.env.PICTURES, 'front-row-licence.png') });
    folder = {};
    await press('Look now');
    await reads('The extras could not be downloaded');
    await sees('2.1.0');
    await admin.close();
});
