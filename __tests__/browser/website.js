/**
 * Opens the website (website/) in a real browser, in windows of common sizes. Not part of the normal
 * test run: npm run test:browser
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const puppeteer = require('puppeteer');

const SITE = path.join(__dirname, '../../website');
const TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.svg': 'image/svg+xml',
    '.webp': 'image/webp',
    '.png': 'image/png',
    '.woff2': 'font/woff2',
};
const SIZES = [
    [1440, 936],
    [1366, 768],
    [1920, 1080],
    [1280, 720],
    [768, 1024],
    [390, 844],
    [360, 640],
];
const CHROME = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].find(file => file && fs.existsSync(file));

let server, url, browser;

before(async () => {
    server = http.createServer((req, res) => {
        const { pathname } = new URL(String(req.url), 'http://site');
        const file = path.join(SITE, pathname === '/' ? 'index.html' : pathname);
        if (!file.startsWith(SITE) || !fs.existsSync(file)) return res.writeHead(404).end();
        res.setHeader('content-type', TYPES[path.extname(file)] || 'application/octet-stream');
        fs.createReadStream(file).pipe(res);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
    url = `http://127.0.0.1:${/** @type {import('net').AddressInfo} */ (server.address()).port}`;
    browser = await puppeteer.launch({
        executablePath: CHROME,
        // Without the 3D room behind the page: drawing that takes too long on a machine without GPU
        args: ['--disable-3d-apis', ...(process.env.CI ? ['--no-sandbox'] : [])],
        protocolTimeout: 20000,
    });
});

after(async () => {
    await browser?.close();
    server?.closeAllConnections();
    await new Promise(resolve => server?.close(resolve));
});

/** The site in a window, and everything that went wrong in it */
async function openSite(width, height, { still = true } = {}) {
    const page = await browser.newPage();
    const problems = [];
    page.on('console', message => {
        if (message.type() === 'error') problems.push(message.text());
    });
    page.on('pageerror', error => problems.push(String(error)));
    page.on('response', answer => {
        if (answer.status() >= 400) problems.push(`${answer.status()} ${answer.url()}`);
    });
    page.on('request', request => {
        const { protocol, origin } = new URL(request.url());
        if (protocol.startsWith('http') && origin !== url)
            problems.push(`asks another server: ${request.url()}`);
    });
    if (still)
        await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    await page.setViewport({ width, height, isMobile: width < 800, hasTouch: width < 800 });
    await page.goto(url, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready.then(() => {}));
    return { page, problems };
}

/** The demo: what sticks out of its section, how high that is, and what can be chosen */
const lookAtWall = page =>
    page.evaluate(async () => {
        const $ = selector => document.querySelector(selector);
        $('#wall').scrollIntoView({ behavior: 'instant', block: 'start' });
        await new Promise(resolve => setTimeout(resolve, 150));
        const section = $('#wall').getBoundingClientRect();
        const controls = [
            ...document.querySelectorAll('.controls input, .controls :is(select, button)'),
        ];
        const seen = controls.filter(one => one.checkVisibility());
        const parts = [$('#wall-title'), $('#wall .wall'), $('#wall .screen'), ...seen];
        const cutOff = parts.filter(part => {
            const box = part.getBoundingClientRect();
            return (
                box.width < 1 ||
                box.top < Math.max(0, section.top) - 1 ||
                box.bottom > Math.min(window.innerHeight, section.bottom) + 1 ||
                box.left < -1 ||
                box.right > window.innerWidth + 1
            );
        });
        const picture = $('#wall .picture').getBoundingClientRect();
        return {
            share: section.height / window.innerHeight,
            cutOff: cutOff.map(part => part.id || part.className || `${part.name} ${part.value}`),
            sideways: document.documentElement.scrollWidth > window.innerWidth,
            shape: picture.width / picture.height,
            choices: [...document.querySelectorAll('.controls > :not([hidden])')].map(
                one => one.id
            ),
        };
    });

for (const [width, height] of SIZES) {
    test(`the demo fits in a window of ${width} by ${height}`, async () => {
        const { page, problems } = await openSite(width, height);
        for (const mode of ['cinema', 'wallart', 'screensaver']) {
            for (const screen of ['portrait', 'landscape']) {
                await page.$eval(`[name="mode"][value="${mode}"]`, input => input.click());
                await page.$eval(`[name="screen"][value="${screen}"]`, input => input.click());
                const { share, cutOff, sideways, shape, choices } = await lookAtWall(page);
                const name = `${mode}, ${screen}`;
                assert.ok(share <= 0.905, `${name}: ${Math.round(share * 100)}% of the window`);
                assert.deepStrictEqual(cutOff, [], name);
                assert.strictEqual(sideways, false, name);
                const wanted = screen === 'portrait' ? 9 / 16 : 16 / 9;
                assert.ok(Math.abs(shape - wanted) < 0.02, `${name}: a shape of ${shape}`);
                // Only what does something in this mode
                assert.strictEqual(choices.includes('pick-look'), mode === 'cinema', name);
                assert.strictEqual(choices.includes('pick-programme'), mode !== 'wallart', name);
            }
        }
        assert.deepStrictEqual(problems, []);
        await page.close();
    });
}

test('every look has its pictures', async () => {
    const { page, problems } = await openSite(1366, 768);
    await lookAtWall(page);
    const looks = await page.$$eval('#wall-look option', options => options.map(one => one.value));
    assert.strictEqual(looks.length, 12);
    for (const look of looks)
        for (const wide of ['', '-wide'])
            for (const soon of ['', '-soon'])
                for (const second of ['', '-2']) {
                    const file = `img/looks/${look}${wide}${soon}${second}.webp`;
                    assert.ok(fs.existsSync(path.join(SITE, file)), file);
                }
    const shown = () =>
        page.waitForFunction(
            () => document.querySelector('.picture .layer.on:last-child img')?.getAttribute('src'),
            { timeout: 5000 }
        );
    await page.select('#wall-look', 'home');
    await page.click('.step[value="1"]');
    assert.strictEqual(await page.$eval('#wall-look', picker => picker.value), 'classic');
    await page.click('[name="programme"][value="soon"]');
    assert.strictEqual(await (await shown()).jsonValue(), 'img/looks/classic-soon.webp');
    const label = await page.$eval('.picture', picture => picture.getAttribute('aria-label'));
    assert.match(label, /portrait screen.*cinema.*Classic cinema.*Coming soon: Fathom/);
    assert.deepStrictEqual(problems, []);
    await page.close();
});

test('full screen fills the display, and leaves again', async () => {
    const { page, problems } = await openSite(1280, 720);
    await lookAtWall(page);
    await page.click('#full');
    await page.waitForFunction(() => document.fullscreenElement?.matches('.screen'));
    // This display lies down, whatever hangs on the wall
    await page.waitForFunction(() => {
        const { width, height } = document.querySelector('.picture').getBoundingClientRect();
        return width === window.innerWidth && height === window.innerHeight;
    });
    await page.hover('.leave');
    await page.click('.leave');
    await page.waitForFunction(() => !document.fullscreenElement);
    await page.waitForFunction(() => document.activeElement?.id === 'full');

    await page.click('#full');
    await page.waitForFunction(() => document.fullscreenElement);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.fullscreenElement);
    assert.deepStrictEqual(problems, []);
    await page.close();
});

test('the letters are there at once, so that the menu does not jump', async () => {
    const { page } = await openSite(1440, 900);
    const fonts = await page.evaluate(() =>
        [...document.styleSheets]
            .flatMap(sheet => [...sheet.cssRules])
            .filter(rule => rule.constructor.name === 'CSSFontFaceRule')
            .map(rule => ({
                display: rule.style.getPropertyValue('font-display'),
                file: /** @type {RegExpExecArray} */ (/fonts\/[\w-]+\.woff2/.exec(rule.cssText))[0],
            }))
    );
    assert.ok(fonts.length > 0);
    for (const { display, file } of fonts) {
        assert.equal(display, 'block', file);
        assert.ok(await page.$(`link[rel="preload"][href="${file}"]`), file);
    }
    await page.close();
});

test('the admin page can be tried from here, also straight from the menu', async () => {
    const { page } = await openSite(390, 844);
    for (const link of ['.bar .live', '.try-admin a']) {
        assert.equal(await page.$eval(link, one => one.getAttribute('href')), 'demo/');
        assert.ok(await page.$eval(link, one => one.checkVisibility()), link);
    }
    await page.close();
});

for (const [width, height] of SIZES) {
    test(`an evening of film night in a window of ${width} by ${height}`, async () => {
        const { page, problems } = await openSite(width, height);
        await page.$eval('#film-night', part => part.scrollIntoView({ behavior: 'instant' }));
        const steps = await page.$$eval('#film-night button', all => all.map(one => one.value));
        assert.equal(steps.length, 7);
        for (const step of steps) {
            await page.$eval(`#film-night [value="${step}"]`, one => one.click());
            const seen = await page.evaluate(() => {
                const all = selector => [...document.querySelectorAll(`#film-night ${selector}`)];
                const box = all('.foyer-screen')[0].getBoundingClientRect();
                return {
                    pressed: all('[aria-pressed="true"]').map(one => one.value),
                    pictures: all('img.on').map(one => one.dataset.step),
                    shape: box.width / box.height,
                    fits: box.height < window.innerHeight,
                    sideways: document.documentElement.scrollWidth > window.innerWidth,
                };
            });
            assert.deepEqual(seen.pressed, [step]);
            // At night the screen is dark
            assert.deepEqual(seen.pictures, step === 'night' ? [] : [step]);
            assert.ok(Math.abs(seen.shape - 9 / 16) < 0.02, `a shape of ${seen.shape}`);
            assert.ok(seen.fits && !seen.sideways, step);
        }
        assert.deepEqual(problems, []);
        await page.close();
    });
}

test('the evening goes by itself, until somebody chooses a moment', async () => {
    const { page } = await openSite(1280, 720, { still: false });
    await page.$eval('#film-night', part => part.scrollIntoView({ behavior: 'instant' }));
    const now = () => page.$eval('#film-night', part => part.dataset.step);
    assert.equal(await now(), 'day');
    await page.waitForFunction(
        () => /** @type {any} */ (document.querySelector('#film-night')).dataset.step === 'coming',
        { timeout: 9000 }
    );
    await page.click('#film-night [value="film"]');
    await new Promise(resolve => setTimeout(resolve, 5000));
    assert.equal(await now(), 'film');
    await page.close();
});

test('installing shows one way at a time', async () => {
    const { page } = await openSite(390, 844);
    await page.$eval('#install', part => part.scrollIntoView({ behavior: 'instant' }));
    await page.waitForSelector('.finale .copy.lit');
    for (const way of ['docker', 'manual', 'linux']) {
        await page.click(`[name="install"][value="${way}"]`);
        await page.waitForFunction(
            wanted =>
                [...document.querySelectorAll('.way')].every(
                    one =>
                        (window.getComputedStyle(one).visibility === 'visible') ===
                        one.classList.contains(wanted)
                ),
            { timeout: 5000 },
            way
        );
    }
    await page.close();
});
