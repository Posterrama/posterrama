/**
 * Builds the online demo and opens every page of the admin in it, in a real browser, from a plain
 * web server in a folder like posterrama.app/demo/. Not part of the normal test run:
 * npm run test:browser
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const puppeteer = require('puppeteer');
const { build } = require('../../scripts/build-demo');

const CHROME = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].find(file => file && fs.existsSync(file));
const PICTURES = process.env.BROWSER_TEST_PICTURES; // A folder, to look at the pages yourself
const TYPES = {
    '.css': 'text/css',
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.svg': 'image/svg+xml',
    '.webp': 'image/webp',
    '.woff2': 'font/woff2',
};

let dir, server, origin, browser;

/** Only files, as GitHub Pages does it: nothing here knows what an API is */
function answer(req, res) {
    const { pathname, search } = new URL(req.url, 'http://demo');
    let file = path.join(dir, decodeURIComponent(pathname));
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
        if (!pathname.endsWith('/'))
            return res.writeHead(301, { Location: `${pathname}/${search}` }).end();
        file = path.join(file, 'index.html');
    }
    if (!fs.existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'text/plain' });
    fs.createReadStream(file).pipe(res);
}

before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-demo-'));
    build(path.join(dir, 'demo'));
    fs.writeFileSync(path.join(dir, 'index.html'), '<title>The website</title>');
    server = http.createServer(answer);
    await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve()));
    origin = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
    browser = await puppeteer.launch({
        executablePath: CHROME,
        args: process.env.CI ? ['--no-sandbox'] : [],
        protocolTimeout: 20000,
        defaultViewport: { width: 1280, height: 800 },
    });
});

after(async () => {
    await browser?.close();
    server?.closeAllConnections?.();
    server?.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

/** The demo in a page that remembers everything that went wrong in it, or went outside */
async function openDemo(at = '') {
    const page = await browser.newPage();
    const problems = [];
    page.on('console', message => {
        if (message.type() === 'error')
            problems.push(`${message.text()} ${message.location().url || ''}`);
    });
    page.on('pageerror', error => problems.push(String(error)));
    page.on('request', request => {
        const url = request.url();
        if (/^(http|ws)/.test(url) && !url.startsWith(`${origin}/demo/`))
            problems.push(`leaves the demo: ${url}`);
        if (request.method() !== 'GET') problems.push(`sends something: ${url}`);
    });
    page.on('response', response => {
        if (response.status() >= 400) problems.push(`${response.status()} ${response.url()}`);
    });
    await page.goto(`${origin}/demo/${at}`);
    return { page, problems };
}

const sees = (page, words, where = 'body') =>
    page.waitForFunction(
        (text, selector) =>
            [...document.querySelectorAll(selector)].some(node => node.innerText.includes(text)),
        { timeout: 15000 },
        words,
        where
    );

/** Click on what somebody would call by this name */
async function press(page, name, where = 'body') {
    const find = (text, selector) =>
        [...document.querySelectorAll(selector)]
            .flatMap(node => [...node.querySelectorAll('button, a, [role=switch]')])
            .find(
                node =>
                    (node.innerText.trim().split('\n')[0] === text ||
                        node.getAttribute('aria-label') === text) &&
                    !node.disabled &&
                    node.getClientRects().length
            );
    const found = await page.waitForFunction(find, { timeout: 15000 }, name, where);
    await found.evaluate(node => node.click());
}

/** Pages that no link leads to */
const OTHERS = [
    '#screens/film-night',
    '#screens/profiles',
    '#look/content/wallart',
    '#look/content/cinema',
    '#look/content/screensaver',
    '#library/local/make',
    '#library/local/settings',
    '#system/storage/pictures',
];

test('every page of the admin opens in the demo', { timeout: 180000 }, async () => {
    const { page, problems } = await openDemo();
    const todo = new Set(['#screens', ...OTHERS]);
    for (const hash of todo) {
        await page.evaluate(to => (window.location.hash = to), hash);
        const [id] = hash.slice(1).split('/');
        // A link to a mode chose that mode: going to one screen asks about that change first
        if (hash.startsWith('#look/screen/') || hash.startsWith('#look/profile/'))
            await page
                .waitForFunction(
                    () => {
                        const yes = [
                            ...document.querySelectorAll('dialog button, [role=dialog] button'),
                        ];
                        const leave = yes.find(one => one.innerText.trim() === 'Leave them');
                        leave?.click();
                        return leave;
                    },
                    { timeout: 2500 }
                )
                .catch(() => null);
        await page.waitForFunction(
            name =>
                document.querySelector(`.nav [aria-current]`)?.getAttribute('href') ===
                    `#${name}` && document.querySelector('.main h1')?.innerText,
            { timeout: 15000 },
            id
        );
        // Everything that it asks for has been answered, and what it draws after that too
        await new Promise(resolve => setTimeout(resolve, id === 'look' ? 3500 : 700));
        const { text, links } = await page.evaluate(() => ({
            text: document.body.innerText,
            links: [...document.querySelectorAll('.nav a, .main a')]
                .map(link => link.getAttribute('href'))
                .filter(href => /^#\w/.test(href)),
        }));
        if (PICTURES)
            await page.screenshot({
                path: path.join(PICTURES, `demo${hash.replace(/\W+/g, '-')}.png`),
            });
        assert.match(text, /This is a demo with made-up films/);
        assert.doesNotMatch(
            text,
            /could not be (opened|read)|server answered|not part of the demo|does not answer|undefined|NaN/,
            hash
        );
        for (const link of links) todo.add(link);
        assert.deepStrictEqual(problems, [], hash);
    }
    // All parts of Library and System were found
    assert.ok(todo.size > 25, [...todo].join(' '));
    await page.close();
});

test('a visitor changes things, and loading the page again starts over', async () => {
    const { page, problems } = await openDemo('#look');
    const preview = async mode => {
        const frame = await page.waitForSelector(`iframe[data-mode="${mode}"]`);
        const inside = await frame.contentFrame();
        await inside.waitForFunction(
            () =>
                [...document.querySelectorAll('img, div')].some(
                    node =>
                        /\/demo\/posters\//.test(node.src || node.style.backgroundImage) &&
                        node.getBoundingClientRect().width > 50
                ),
            { timeout: 15000 }
        );
    };
    await preview('wallart');
    await press(page, 'Cinema', '.look-panel');
    await preview('cinema');
    await press(page, 'Save');
    await sees(page, 'Everything is saved');

    // The screens follow the settings, except the one with a look of its own
    await press(page, 'Screens', '.nav');
    await page.waitForFunction(
        () => document.querySelectorAll('.screens .pic.cinema').length >= 2,
        { timeout: 15000 }
    );

    await page.evaluate(() => (window.location.hash = '#library'));
    await sees(page, '17 titles');
    // This needs a restart, which is not the same as loading the page again
    await press(page, 'Use Jellyfin');
    const restarted = page.waitForNavigation({ timeout: 20000 });
    await press(page, 'Continue', 'dialog');
    await restarted;
    await sees(page, '13 titles');

    await page.reload();
    await sees(page, '17 titles');
    assert.deepStrictEqual(problems, []);

    // Nothing stays behind, and the website is still the website
    await page.goto(`${origin}/`);
    const left = await page.evaluate(async () => [
        window.localStorage.length + window.sessionStorage.length,
        document.cookie,
        (await window.navigator.serviceWorker.getRegistrations()).length,
        document.title,
    ]);
    assert.deepStrictEqual(left, [0, '', 0, 'The website']);
    await page.close();
});

test('screens, film night and your own files work in the demo', { timeout: 90000 }, async () => {
    const { page, problems } = await openDemo('#screens');
    await press(page, 'Add a screen');
    await page.waitForSelector('dialog input[name=name]');
    await page.type('dialog input[name=name]', 'Garage');
    await press(page, 'Continue', 'dialog');
    await page.waitForSelector('dialog img.qr');
    await sees(page, 'Garage is connected');

    await page.evaluate(() => (window.location.hash = '#screens/film-night'));
    await press(page, 'Start now');
    // Somebody is watching already, and that goes before the clock
    await sees(page, 'Film night is on: Fathom');
    await press(page, 'End film night');
    await sees(page, 'The evening in order');

    await page.evaluate(() => (window.location.hash = '#library/local'));
    await sees(page, 'Posterpacks');
    const file = path.join(dir, 'Garden Party (2024).svg.png');
    fs.copyFileSync(path.join(dir, 'demo', 'icons', 'icon-192x192.png'), file);
    const picker = await page.waitForSelector('.drop input[type=file]');
    await /** @type {any} */ (picker).uploadFile(file);
    await press(page, 'Upload', 'dialog');
    await sees(page, '18 titles');

    // What only a server can do says so
    await page.evaluate(() => (window.location.hash = '#system/logs'));
    await press(page, 'Download', '.main');
    await sees(page, 'Downloading is not part of this demo');
    assert.strictEqual(new URL(page.url()).pathname, '/demo/');
    assert.deepStrictEqual(problems, []);
    await page.close();
});

test('an address without an answer is noticed', async () => {
    const { page, problems } = await openDemo();
    const status = await page.evaluate(() =>
        fetch('/api/does-not-exist').then(response => response.status)
    );
    assert.strictEqual(status, 501);
    assert.match(problems.join(), /has no answer for GET \/api\/does-not-exist/);
    await page.close();
});

for (const mode of ['wallart', 'cinema', 'screensaver'])
    test(`the preview of ${mode} also opens on its own`, async () => {
        const { page, problems } = await openDemo(`${mode}?preview=1`);
        await page.waitForFunction(
            () =>
                [...document.querySelectorAll('img, div')].some(
                    node =>
                        /\/demo\/posters\//.test(node.src || node.style.backgroundImage) &&
                        node.getBoundingClientRect().width > 50
                ),
            { timeout: 15000 }
        );
        assert.deepStrictEqual(problems, []);
        await page.close();
    });
