/**
 * The first use, as a new user goes through it: an account, a library, a screen, and the first
 * poster on it. With a made-up Plex and an empty installation. Not part of the normal test run:
 * npm run test:browser
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');
const { startFakePlex } = require('../../test-support/fakePlex');
const { createAppFolder, startServer } = require('../../test-support/runningServer');

const CHROME = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].find(file => file && fs.existsSync(file));
const PICTURES = process.env.BROWSER_TEST_PICTURES; // A folder, to look at the pages yourself
const NOBODY = {
    ADMIN_USERNAME: '',
    ADMIN_PASSWORD_HASH: '',
    API_ACCESS_TOKEN: '',
    SESSION_SECRET: '',
};

let plex, server, browser, dir;
let isOver = false;

/** Starts the server again when it stops by itself, as Docker and PM2 do */
async function keepRunning(one) {
    await one.exited;
    if (isOver) return;
    server = await startServer(dir, { port: one.port });
    keepRunning(server);
}

before(async () => {
    plex = await startFakePlex();
    dir = createAppFolder({ env: NOBODY });
    server = await startServer(dir);
    assert.ok(server.ready, server.output());
    keepRunning(server);
    browser = await puppeteer.launch({
        executablePath: CHROME,
        args: process.env.CI ? ['--no-sandbox'] : [],
        protocolTimeout: 20000,
        defaultViewport: { width: 1280, height: 800 },
    });
});

after(async () => {
    isOver = true;
    await browser?.close();
    await server?.stop('SIGKILL');
    await plex?.stop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

/** Looks again and again, also while the page goes to another address or the server restarts */
async function until(page, what, look, ...args) {
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
        if (await page.evaluate(look, ...args).catch(() => false)) return;
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    const seen = await page.evaluate(() => document.body.innerText.slice(0, 600)).catch(String);
    assert.fail(`${what}, but ${page.url()} says: ${seen}`);
}

/** Presses what a person sees with this text, as soon as it is there */
const press = (page, text) =>
    until(
        page,
        `“${text}” can be pressed`,
        text => {
            const place = document.querySelector('dialog[open]') || document;
            const found = /** @type {HTMLButtonElement[]} */ ([
                ...place.querySelectorAll('button, a'),
            ]).find(
                one =>
                    one.checkVisibility() &&
                    !one.disabled &&
                    [one.textContent.trim(), one.querySelector('b')?.textContent].includes(text)
            );
            found?.click();
            return !!found;
        },
        text
    );

const reads = (page, text) =>
    until(
        page,
        `The page says “${text}”`,
        text => document.body.innerText.toLowerCase().includes(text.toLowerCase()),
        text
    );

async function type(page, label, value) {
    await until(
        page,
        `“${label}” can be filled in`,
        label => {
            const place = document.querySelector('dialog[open]') || document;
            const field = [...place.querySelectorAll('input')].find(
                one =>
                    one.checkVisibility() &&
                    (one.getAttribute('aria-label') || one.labels?.[0]?.textContent || '')
                        .trim()
                        .startsWith(label)
            );
            field?.focus();
            field?.select();
            return !!field;
        },
        label
    );
    await page.keyboard.type(String(value));
}

const picture = (page, name) =>
    PICTURES && page.screenshot({ path: path.join(PICTURES, `first-${name}.png`) });

test('from an empty installation to a poster on a screen', async () => {
    const page = await browser.newPage();
    const problems = [];
    page.on('pageerror', error => problems.push(String(error)));

    // The account, and logged in with it at once
    await page.goto(server.url, { waitUntil: 'load' });
    await type(page, 'Name', 'ada');
    await type(page, 'Password', 'made-up-password');
    await press(page, 'Continue');
    await press(page, 'Not now');
    await press(page, 'Connect your library');
    await reads(page, 'No posters yet');
    assert.equal(new URL(page.url()).hash, '#library');

    // Who goes to the screens first is sent to the library, as a screen has nothing to show yet
    await press(page, 'Screens');
    await reads(page, 'First, your posters');
    const text = await page.$eval('main', main => /** @type {HTMLElement} */ (main).innerText);
    assert.ok(!text.includes('Everything is fine'), text);
    await picture(page, 'screens');
    await press(page, 'Choose where posters come from');

    await press(page, 'Plex');
    await type(page, 'Address', plex.server.hostname);
    await type(page, 'Port', plex.server.port);
    await type(page, 'Token', plex.env.PLEX_TOKEN);
    await press(page, 'Connect');
    await press(page, 'Save and restart');

    // The next step comes by itself
    await reads(page, 'Now hang up your first screen');
    await picture(page, 'library');
    await press(page, 'Add a screen');
    await type(page, 'Name', 'Hall');
    await press(page, 'Continue');
    await reads(page, 'Waiting for the screen');
    const address = await page.$eval(
        'dialog[open] input[aria-label="Address"]',
        field => /** @type {HTMLInputElement} */ (field).value
    );

    // On the computer of Posterrama itself, which needs no registration: the code counts all the same
    const wall = await (await browser.createBrowserContext()).newPage();
    await wall.goto(address, { waitUntil: 'load' });
    await until(wall, 'There is a poster on the screen', () =>
        /image\?/.test(document.querySelector('#poster-wrapper')?.innerHTML || '')
    );
    await reads(page, 'Your screen is on');
    assert.ok(await page.$('.screen .pic'));
    await picture(page, 'done');

    // It stays connected after the page is loaded again
    await wall.reload({ waitUntil: 'load' });
    await until(
        wall,
        'The screen is still connected',
        () => /** @type {any} */ (window).PosterramaDevice?.getState?.()?.deviceId
    );
    assert.deepEqual(problems, []);
});
