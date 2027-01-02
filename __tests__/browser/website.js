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

// WEBSITE: a folder as it is published, made by scripts/build-website.js
const SITE = path.resolve(process.env.WEBSITE || path.join(__dirname, '../../website'));
const TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript',
    '.mjs': 'text/javascript',
    '.wasm': 'application/wasm',
    '.css': 'text/css',
    '.svg': 'image/svg+xml',
    '.webp': 'image/webp',
    '.jpg': 'image/jpeg',
    '.mp4': 'video/mp4',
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
        const file = path.join(SITE, pathname, pathname.endsWith('/') ? 'index.html' : '');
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
async function openSite(width, height, { still = true, part = '/' } = {}) {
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
    await page.goto(url + part, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready.then(() => {}));
    return { page, problems };
}

/** The demo: what sticks out of its section, how high that is, and what can be chosen */
const lookAtWall = page =>
    page.evaluate(async () => {
        const $ = selector => document.querySelector(selector);
        $('#wall').scrollIntoView({ behavior: 'instant', block: 'start' });
        await new Promise(resolve => setTimeout(resolve, 150));
        // The change of the shape only starts with the next drawing, which can be late on a busy machine
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        for (const one of document.getAnimations())
            if (one instanceof window.CSSTransition) one.finish();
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
                assert.ok(choices.includes('pick-look'), name);
                assert.strictEqual(choices.includes('pick-programme'), mode === 'cinema', name);
            }
        }
        assert.deepStrictEqual(problems, []);
        await page.close();
    });
}

test('every look has its pictures', async () => {
    const { page, problems } = await openSite(1366, 768);
    await lookAtWall(page);
    const looksOf = async mode => {
        await page.click(`[name="mode"][value="${mode}"]`);
        return page.$$eval('#wall-look option', options => options.map(one => one.value));
    };
    const isThere = name => {
        const file = `img/looks/${name}.webp`;
        assert.ok(fs.existsSync(path.join(SITE, file)), file);
    };
    const wall = await looksOf('wallart');
    assert.strictEqual(wall.length, 4);
    for (const look of wall.filter(one => one !== 'gallery'))
        for (const wide of ['', '-wide'])
            for (const moment of ['', '-2', '-3']) isThere(`wallart-${look}${wide}${moment}`);
    const calm = await looksOf('screensaver');
    assert.strictEqual(calm.length, 4);
    for (const look of calm)
        for (const wide of ['', '-wide'])
            for (const second of ['', '-2']) isThere(`screensaver-${look}${wide}${second}`);
    const looks = await looksOf('cinema');
    assert.strictEqual(looks.length, 14);
    for (const look of looks)
        for (const wide of ['', '-wide'])
            for (const soon of ['', '-soon'])
                for (const second of ['', '-2']) isThere(`${look}${wide}${soon}${second}`);
    const shown = () =>
        page.waitForFunction(
            () => document.querySelector('.picture .layer.on:last-child img')?.getAttribute('src'),
            { timeout: 5000 }
        );
    await page.select('#wall-look', 'home');
    await page.click('.step[value="1"]');
    assert.strictEqual(await page.$eval('#wall-look', picker => picker.value), 'lightbox');
    await page.click('[name="programme"][value="soon"]');
    assert.strictEqual(await (await shown()).jsonValue(), 'img/looks/lightbox-soon.webp');
    const label = await page.$eval('.picture', picture => picture.getAttribute('aria-label'));
    assert.match(label, /portrait screen.*cinema.*Lit poster case.*Coming soon: Fathom/);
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
                file: /** @type {RegExpExecArray} */ (
                    /fonts\/[\w-]+\.woff2(\?v=\w+)?/.exec(rule.cssText)
                )[0],
            }))
    );
    assert.ok(fonts.length > 0);
    for (const { display, file } of fonts) {
        assert.equal(display, 'block', file);
        assert.ok(await page.$(`link[rel="preload"][href="${file}"]`), file);
    }
    await page.close();
});

for (const [width, height] of [
    [320, 568],
    [390, 844],
    [844, 390],
    [768, 1024],
    [1024, 768],
    [1440, 900],
]) {
    test(`all of the menu can be used in a window of ${width} by ${height}`, async () => {
        for (const part of ['/', '/front-row/']) {
            const { page, problems } = await openSite(width, height, { part });
            const isOpen = () => page.$eval('#menu', menu => menu.matches(':popover-open'));
            assert.equal(await isOpen(), false);
            await page.click('.menu-open');
            assert.equal(await isOpen(), true);
            const outside = await page.$$eval('#menu a', links =>
                links
                    .filter(link => {
                        const { left, right, top, bottom, height } = link.getBoundingClientRect();
                        const on = document.elementFromPoint(left + 5, top + height / 2);
                        return (
                            on !== link ||
                            left < 0 ||
                            right > window.innerWidth ||
                            top < 0 ||
                            bottom > window.innerHeight ||
                            height < 40
                        );
                    })
                    .map(link => link.textContent)
            );
            assert.deepEqual(outside, [], part);
            await page.click('.menu-close');
            assert.equal(await isOpen(), false);
            // Choosing a place on this page closes it too, and goes there
            await page.click('.menu-open');
            await page.click('#menu [href="#questions"]');
            assert.equal(await isOpen(), false);
            await page.waitForFunction(() => {
                const { top } = document.querySelector('#questions').getBoundingClientRect();
                return top > -5 && top < window.innerHeight / 2;
            });
            assert.deepEqual(problems, [], part);
            await page.close();
        }
    });
}

test('the admin page can be tried from here, also straight from the menu', async () => {
    const { page } = await openSite(390, 844);
    await page.tap('.menu-open');
    for (const link of ['.bar .live', '.try-admin a']) {
        assert.equal(await page.$eval(link, one => one.getAttribute('href')), 'demo/');
        assert.ok(await page.$eval(link, one => one.checkVisibility()), link);
    }
    await page.close();
});

test('the arrow keys move the line between light and dark', async () => {
    const { page, problems } = await openSite(1280, 720, { still: false });
    await page.$eval('.stage', part => part.scrollIntoView({ behavior: 'instant' }));
    await page.focus('#day-night');
    const at = () =>
        page.evaluate(() => {
            const value = Number(/** @type {any} */ (document.querySelector('#day-night')).value);
            const line = document.querySelector('.stage').style.getPropertyValue('--line');
            return { value, line: parseFloat(line) };
        });
    await page.keyboard.press('ArrowRight');
    const { value: start } = await at();
    for (const [key, step] of /** @type {[any, number][]} */ ([
        ['ArrowLeft', -5],
        ['ArrowDown', -10],
        ['ArrowUp', -5],
        ['ArrowRight', 0],
    ])) {
        await page.keyboard.press(key);
        const { value, line } = await at();
        assert.ok(Math.abs(value - start - step) < 0.11, `${key}: from ${start} to ${value}`);
        assert.ok(Math.abs(value - line) < 0.11, `${key}: the line is at ${line}`);
    }
    // It stays where it was put, also after scrolling, and within its ends
    await page.evaluate(() => window.scrollBy({ top: 120, behavior: 'instant' }));
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.ok(Math.abs((await at()).value - start) < 0.11);
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowRight');
    assert.strictEqual((await at()).value, 100);
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowLeft');
    assert.strictEqual((await at()).value, 0);
    assert.deepStrictEqual(problems, []);
    await page.close();
});

for (const [width, height] of [...SIZES, [1024, 768], [900, 700]]) {
    test(`the ticket for film night fits in a window of ${width} by ${height}`, async () => {
        const { page, problems } = await openSite(width, height);
        await page.evaluate(() =>
            /** @type {any} */ (document.querySelector('.bar [href="#film-night"]')).click()
        );
        await page.waitForFunction(() => {
            const { top } = document.querySelector('.ticket').getBoundingClientRect();
            return top >= 0 && top < window.innerHeight / 2;
        });
        const seen = await page.evaluate(() => {
            const all = selector => [...document.querySelectorAll(`.ticket ${selector}`)];
            const box = document.querySelector('.ticket').getBoundingClientRect();
            const [main, stub] = all('.ticket-main, .ticket-stub');
            return {
                inside: box.left >= 0 && box.right <= window.innerWidth,
                height: box.height,
                cut: [main, stub].filter(one => one.scrollHeight > one.clientHeight + 1).length,
                wide: [main, stub, ...all('dd')].filter(
                    one => one.scrollWidth > one.clientWidth + 1
                ).length,
                sideways: document.documentElement.scrollWidth > window.innerWidth,
            };
        });
        assert.ok(seen.inside && !seen.sideways);
        assert.deepEqual([seen.cut, seen.wide], [0, 0]);
        // Small on purpose: a part of the page, not a page of its own
        assert.ok(seen.height < (width > 768 ? 460 : 640), `${seen.height} high`);
        assert.deepEqual(problems, []);
        await page.close();
    });
}

for (const [width, height] of SIZES) {
    test(`the pages of Front Row fit in a window of ${width} by ${height}`, async () => {
        for (const part of ['/front-row/', '/thanks/', '/press/']) {
            const { page, problems } = await openSite(width, height, { part });
            const seen = await page.evaluate(async () => {
                for (const picture of document.images) picture.loading = 'eager';
                await Promise.all([...document.images].map(one => one.decode()));
                const inside = one => {
                    const { left, right } = one.getBoundingClientRect();
                    return left >= -1 && right <= window.innerWidth + 1;
                };
                const words = [...document.querySelectorAll('h1, h2, h3, p, .button, summary')];
                return {
                    sideways: document.documentElement.scrollWidth > window.innerWidth,
                    cutOff: words.filter(one => !inside(one)).map(one => one.textContent),
                    // Nothing plays for who does not want movement
                    playing: [...document.querySelectorAll('video')].filter(one => !one.paused)
                        .length,
                };
            });
            assert.deepEqual(seen, { sideways: false, cutOff: [], playing: 0 }, part);
            assert.deepEqual(problems, [], part);
            await page.close();
        }
    });
}

for (const [width, height] of [
    [1440, 900],
    [390, 844],
]) {
    test(`the hallway of Front Row is there at once in a window of ${width} by ${height}`, async () => {
        // As long as walk.js is not there: what somebody with a slow connection sees
        const page = await browser.newPage();
        await page.setViewport({ width, height });
        await page.setRequestInterception(true);
        page.on('request', one => /walk\.js/.test(one.url()) || one.continue());
        page.goto(`${url}/front-row/`).catch(() => {});
        await page.waitForSelector('footer');
        const seen = await page.evaluate(async () => {
            const stage = document.querySelector('.stage');
            stage.scrollIntoView({ behavior: 'instant', block: 'start' });
            const picture = getComputedStyle(stage).backgroundImage.match(/"(.+)"/)[1];
            const { top, bottom } = document.querySelector('.hero h2').getBoundingClientRect();
            return {
                picture: new URL(picture).pathname.split('/').at(-1),
                isThere: (await fetch(picture)).ok,
                fills: stage.clientHeight === window.innerHeight,
                // The words lie over it, where they stay when it comes to life
                words: top > window.innerHeight * 0.2 && bottom < window.innerHeight,
                clips: [...document.querySelectorAll('.walk video')].filter(one =>
                    one.checkVisibility()
                ).length,
            };
        });
        assert.deepEqual(seen, {
            picture: width > height ? 'hall.webp' : 'hall-tall.webp',
            isThere: true,
            fills: true,
            words: true,
            clips: 0,
        });
        await page.close();
    });
}

test('a film night plays when somebody asks for it, and stops when it is closed', async () => {
    const { page, problems } = await openSite(1280, 720, { part: '/front-row/' });
    const state = () =>
        page.$eval('.night', one => {
            const film = one.querySelector('video');
            return { open: one.open, playing: !film.paused, begun: film.networkState > 1 };
        });
    // Nothing of it is fetched before
    assert.deepEqual(await state(), { open: false, playing: false, begun: false });
    await page.click('.watch');
    await page.waitForFunction(() => document.querySelector('.night video').currentTime > 0.3, {
        timeout: 10000,
    });
    assert.equal((await state()).playing, true);
    await page.click('.night button');
    await page.waitForFunction(() => {
        const night = document.querySelector('.night');
        return !night.open && night.querySelector('video').paused;
    });
    assert.deepEqual(problems, []);
    await page.close();
});

test('what is free stands beside what Front Row adds, and who wants a mail can ask for it', async () => {
    const { page } = await openSite(1280, 720, { part: '/front-row/' });
    const rows = await page.$$eval('.compare tbody tr', all =>
        all.map(row => [...row.children].map(one => one.textContent.trim()).filter(Boolean).length)
    );
    assert.ok(rows.length >= 6);
    assert.ok(rows.every(filled => filled === 3));
    const mail = new URL(await page.$eval('.ticket-stub a', one => one.href));
    assert.equal(mail.protocol + mail.pathname, 'mailto:support@posterrama.app');
    assert.ok(mail.searchParams.get('subject') && mail.searchParams.get('body'));
    await page.close();
});

const LEGAL = ['/terms/', '/refunds/', '/privacy/'];

for (const [width, height] of [...SIZES, [320, 568]]) {
    test(`the terms, refunds and privacy can be read in a window of ${width} by ${height}`, async () => {
        for (const part of LEGAL) {
            const { page, problems } = await openSite(width, height, { part });
            const seen = await page.evaluate(() => ({
                sideways: document.documentElement.scrollWidth > window.innerWidth,
                cutOff: [...document.querySelectorAll('h1, h2, p, li, td, footer a')]
                    .filter(one => one.checkVisibility() && !one.closest('#menu'))
                    .filter(one => {
                        const { left, right } = one.getBoundingClientRect();
                        return left < -1 || right > window.innerWidth + 1;
                    })
                    .map(one => one.textContent),
                nowhere: [...document.querySelectorAll('.contents a')]
                    .map(one => one.getAttribute('href'))
                    .filter(href => !document.querySelector(href)),
            }));
            assert.deepEqual(seen, { sideways: false, cutOff: [], nowhere: [] }, part);
            assert.deepEqual(problems, [], part);
            await page.close();
        }
    });
}

test('the terms, refunds and privacy are found at the bottom of every page that sells', async () => {
    for (const part of ['/', '/front-row/', ...LEGAL]) {
        const { page } = await openSite(1280, 720, { part });
        const links = await page.$$eval('footer a', all => all.map(one => one.href));
        for (const legal of LEGAL) assert.ok(links.includes(url + legal), `${part} to ${legal}`);
        await page.close();
    }
});

test('the Living Posters change with a click, a key and a finger, and go on by themselves', async () => {
    const { page, problems } = await openSite(1280, 800, { still: false, part: '/front-row/' });
    const inFront = () =>
        page.$eval('.alive-row .is-front video', one => one.poster.match(/living-(.+)\.webp/)[1]);
    // Until it hangs still in its place, in full light
    const isThere = name =>
        page.waitForFunction(
            wanted => {
                const one = document.querySelector('.alive-row .is-front');
                return (
                    one.querySelector('video').poster.includes(wanted) &&
                    /scale\(1(\.0+)?\)/.test(one.style.transform)
                );
            },
            { timeout: 8000 },
            name
        );
    assert.equal(await inFront(), 'crow-season');
    await page.click('[data-step="1"]');
    await isThere('far-side');
    await page.click('[data-step="-1"]');
    await isThere('crow-season');
    await page.click('[data-step="-1"]');
    await isThere('the-way-in');
    await page.keyboard.press('ArrowRight');
    await isThere('crow-season');
    // The one behind it, which can be seen at its right
    const { right, top, width } = await page.$eval('.alive-row .is-front', one => {
        const box = one.getBoundingClientRect();
        return { right: box.right, top: box.top, width: box.width };
    });
    await page.mouse.click(right + 30, top + width * 0.7);
    await isThere('far-side');
    // Pushed to the left
    await page.mouse.move(right - width / 2, top + width);
    await page.mouse.down();
    await page.mouse.move(right - width * 1.2, top + width, { steps: 6 });
    await page.mouse.up();
    await isThere('no-umbrella');
    // Only the one in front plays
    await page.waitForFunction(
        () =>
            [...document.querySelectorAll('.alive-row video')]
                .filter(one => !one.paused)
                .map(one => one.closest('li').className)
                .join() === 'is-front',
        { timeout: 5000 }
    );
    assert.deepEqual(problems, []);
    await page.close();

    // Nobody touches it: after the great moment comes the next one
    const other = await openSite(1280, 800, { still: false, part: '/front-row/' });
    await other.page.waitForFunction(
        () =>
            document.querySelector('.alive-row .is-front video').poster.includes('living-far-side'),
        { timeout: 20000 }
    );
    assert.deepEqual(other.problems, []);
    await other.page.close();
});

test('the clips of Front Row play while they are seen, and can be stopped', async () => {
    const { page, problems } = await openSite(1280, 720, { still: false, part: '/front-row/' });
    const playing = () =>
        page.$$eval('video', all => all.filter(one => !one.paused).map(one => one.poster));
    const until = many =>
        page.waitForFunction(
            wanted =>
                [...document.querySelectorAll('video')].filter(one => !one.paused).length > 0 ===
                wanted,
            { timeout: 5000 },
            many
        );
    await until(true);
    assert.match((await playing())[0], /living-crow-season\.webp/);
    await page.click('.still');
    await until(false);
    await page.click('.still');
    await until(true);
    assert.deepEqual(problems, []);
    await page.close();
});

for (const [width, height] of SIZES) {
    test(`the looks of Front Row can be turned in a window of ${width} by ${height}`, async () => {
        const { page, problems } = await openSite(width, height, { part: '/front-row/' });
        // Which one is in the middle, whether it is whole, and whether nothing is squeezed
        const middle = () =>
            page.evaluate(() => {
                const looks = [...document.querySelectorAll('.looks li')];
                const place = one => one.getBoundingClientRect();
                const off = one =>
                    Math.abs((place(one).left + place(one).right) / 2 - window.innerWidth / 2);
                const best = looks.reduce((a, b) => (off(b) < off(a) ? b : a));
                const { left, right } = place(best);
                return {
                    nr: looks.indexOf(best),
                    off: Math.round(off(best)),
                    whole: left >= 0 && right <= window.innerWidth,
                    squeezed: looks.filter(one => {
                        const { width, height } = place(one.querySelector('video'));
                        return Math.abs(width / height - 720 / 1280) > 0.02;
                    }).length,
                };
            });
        await page.$eval('.looks', part => part.scrollIntoView({ behavior: 'instant' }));
        const first = await middle();
        assert.ok(first.off < 4, `${first.off} beside the middle`);
        assert.deepEqual([first.whole, first.squeezed], [true, 0]);
        await page.$eval('.turn [data-step="1"]', one => one.click());
        await page.waitForFunction(
            nr => {
                const { left, right } = document
                    .querySelectorAll('.looks li')
                    [nr].getBoundingClientRect();
                return Math.abs((left + right) / 2 - window.innerWidth / 2) < 4;
            },
            { timeout: 5000 },
            first.nr + 1
        );
        assert.deepEqual(problems, []);
        await page.close();
    });
}

test('no picture or clip of Front Row is missing, cut off or left over', async () => {
    const folder = path.join(SITE, 'front-row');
    const texts = [
        'thanks/index.html',
        'index.html',
        'front-row/index.html',
        'front-row/walk.js',
        'front-row/front-row.css',
    ].map(file => fs.readFileSync(path.join(SITE, file), 'utf8'));
    const names = fs.readdirSync(folder).filter(file => /\.(jpg|webp|mp4)$/.test(file));
    const isUsed = file =>
        // The hallway asks for a screen by its name, and then for its clip and its picture
        texts.some(text => text.includes(file)) ||
        texts[3].includes(`'${file.replace(/\.\w+$/, '')}'`);
    assert.deepEqual(
        names.filter(file => !isUsed(file)),
        []
    );
    for (const [part, query] of [
        ['/', '.front-row :is(.wide, .tall)'],
        ['/front-row/', '.act.hung, .looks li'],
    ]) {
        const { page, problems } = await openSite(1440, 936, { part });
        const cut = await page.$$eval(`:is(${query}) :is(video, img)`, all =>
            all
                .filter(one => {
                    const { width, height } = one.getBoundingClientRect();
                    const own =
                        Number(one.getAttribute('width')) / Number(one.getAttribute('height'));
                    return Math.abs(width / height / own - 1) > 0.1;
                })
                .map(one => one.getAttribute('src'))
        );
        assert.deepEqual(cut, [], part);
        assert.deepEqual(problems, [], part);
        await page.close();
    }
});

test('without 3D a film of the hallway plays on the landing page', async () => {
    const { page, problems } = await openSite(1280, 720, { still: false });
    await page.$eval('.trailer', part => part.scrollIntoView({ behavior: 'instant' }));
    await page.waitForFunction(() => !document.querySelector('.trailer video').paused, {
        timeout: 8000,
    });
    assert.equal(await page.$('.trailer canvas'), null);
    // And it rests when nobody sees it
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.waitForFunction(() => document.querySelector('.trailer video').paused, {
        timeout: 8000,
    });
    assert.deepEqual(problems, []);
    await page.close();
});

for (const [width, height] of [...SIZES, [703, 860], [820, 1180], [1180, 820], [844, 390]]) {
    test(`you see at once that you can scroll in a window of ${width} by ${height}`, async () => {
        const { page, problems } = await openSite(width, height);
        const cue = await page.$eval('.hero .cue', one => {
            const { left, right, top, bottom } = one.getBoundingClientRect();
            const inside =
                left >= 0 && right <= window.innerWidth && top > 0 && bottom <= window.innerHeight;
            // In the corner on the right, away from the buttons
            const clear = [...document.querySelectorAll('.hero .actions a')].every(
                button => button.getBoundingClientRect().right + 40 < left
            );
            // Halfway the height of the button, without words that you can see, but with a name
            const button = document.querySelector('.hero .actions a').getBoundingClientRect();
            const off = Math.abs((button.top + button.bottom) / 2 - (top + bottom) / 2);
            const named = !one.textContent.trim() && Boolean(one.getAttribute('aria-label'));
            return {
                inside,
                clear,
                corner: right > window.innerWidth * 0.9,
                level: off < 2,
                named,
            };
        });
        assert.deepEqual(cue, {
            inside: true,
            clear: true,
            corner: true,
            level: true,
            named: true,
        });
        await page.click('.hero .cue');
        await page.waitForFunction(() => window.scrollY > window.innerHeight / 2, {
            timeout: 5000,
        });
        assert.deepEqual(problems, []);
        await page.close();
    });
}

for (const [width, height] of [
    [390, 664],
    [703, 860],
    [820, 1180],
    [1440, 900],
]) {
    test(`the three Living Posters hang side by side in a window of ${width} by ${height}`, async () => {
        const { page } = await openSite(width, height);
        const found = await page.evaluate(() => {
            const boxes = [...document.querySelectorAll('.living h2, .living video')].map(one =>
                one.getBoundingClientRect()
            );
            const posters = boxes.slice(1);
            const high =
                Math.max(...boxes.map(one => one.bottom)) - Math.min(...boxes.map(one => one.top));
            return {
                posters: posters.length,
                row: posters.every(one => Math.abs(one.top - posters[0].top) < 1),
                fits: high < window.innerHeight * 0.95,
            };
        });
        assert.deepEqual(found, { posters: 3, row: true, fits: true });
        await page.close();
    });
}

for (const [width, height] of [
    ...SIZES,
    [375, 553],
    [703, 860],
    [820, 1180],
    [844, 390],
    [667, 375],
]) {
    test(`a Living Poster and its words fit on one screen of ${width} by ${height}`, async () => {
        const { page, problems } = await openSite(width, height, { part: '/front-row/' });
        const found = await page.evaluate(() => {
            const shown = [
                '.alive-row .is-front',
                '.alive-switch',
                '[data-step="-1"]',
                '[data-step="1"]',
                '.brand',
                '.alive-words h1',
                '.alive-words .button',
                '.alive-words .cue',
                '.still',
            ]
                .map(name => [name, document.querySelector(name).getBoundingClientRect()])
                .filter(([, box]) => box.width);
            const outside = shown.filter(
                ([, { left, right, top, bottom }]) =>
                    left < 0 || right > window.innerWidth || top < 0 || bottom > window.innerHeight
            );
            const touching = shown.flatMap(([name, a], i) =>
                shown
                    .slice(i + 1)
                    .filter(
                        ([, b]) =>
                            a.left < b.right &&
                            b.left < a.right &&
                            a.top < b.bottom &&
                            b.top < a.bottom
                    )
                    .map(([other]) => `${name} and ${other}`)
            );
            const poster = shown[0][1];
            return {
                outside: outside.map(([name]) => name),
                touching,
                large: poster.height > window.innerHeight * 0.38,
                whole: Math.abs(poster.height / poster.width - 1.5) < 0.02,
            };
        });
        assert.deepEqual(found, { outside: [], touching: [], large: true, whole: true });
        assert.deepEqual(problems, []);
        await page.close();
    });
}

for (const [width, height] of [...SIZES, [844, 390], [667, 375], [1180, 820]]) {
    test(`the text beside the scene fits in a window of ${width} by ${height}`, async () => {
        const { page, problems } = await openSite(width, height);
        const cut = await page.$$eval('.act:not(.finale) .copy', all =>
            all
                .filter(copy => {
                    const box = copy.getBoundingClientRect();
                    return [...copy.children].some(one => {
                        const { top, bottom, height } = one.getBoundingClientRect();
                        return height && (top < box.top - 1 || bottom > box.bottom + 1);
                    });
                })
                .map(copy => copy.querySelector('h1, h2').textContent)
        );
        assert.deepEqual(cut, []);
        assert.deepEqual(problems, []);
        await page.close();
    });
}

test('installing shows one way at a time', async () => {
    const { page } = await openSite(390, 844);
    await page.$eval('#install', part => part.scrollIntoView({ behavior: 'instant' }));
    await page.waitForSelector('.finale .copy.lit');
    for (const way of ['docker', 'program', 'manual', 'tv', 'linux']) {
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

test('the text is there too when the scripts do not run', async () => {
    const invisible = page =>
        page.$$eval('.act .copy', all =>
            all
                .filter(one => window.getComputedStyle(one).opacity !== '1')
                .map(one => one.innerText)
        );
    // One of them did not arrive
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on('request', request =>
        request.url().includes('scene.js') ? request.abort() : request.continue()
    );
    await page.goto(url, { waitUntil: 'load' });
    assert.deepStrictEqual(await invisible(page), []);
    await page.close();
    // And else it waits for its turn
    const { page: usual } = await openSite(1280, 720);
    await usual.waitForFunction(
        () => window.getComputedStyle(document.querySelector('#modes .copy')).opacity === '0'
    );
    await usual.close();
});

for (const [width, height] of [...SIZES, [844, 390], [320, 568]]) {
    test(`the poster maker fits in a window of ${width} by ${height}`, async () => {
        const { page, problems } = await openSite(width, height, { part: '/poster/' });
        await page.waitForSelector('html[data-ready]');
        const seen = await page.evaluate(() => {
            const box = document.querySelector('#poster').getBoundingClientRect();
            const small = [
                ...document.querySelectorAll('.desk button, .choose, .desk input'),
            ].filter(one => one.id !== 'file' && one.getBoundingClientRect().height < 40);
            return {
                sideways: document.documentElement.scrollWidth > window.innerWidth,
                poster: [box.left >= 0, box.top >= 0, box.right <= window.innerWidth],
                high: box.height / window.innerHeight,
                small: small.filter(one => one.getAttribute('name') !== 'style').map(one => one.id),
                stars: document.querySelectorAll('.examples button').length,
                styles: document.querySelectorAll('.styles label').length,
            };
        });
        assert.deepStrictEqual(problems, []);
        assert.strictEqual(seen.sideways, false);
        assert.deepStrictEqual(seen.poster, [true, true, true]);
        assert.ok(seen.high > 0.4 && seen.high <= 1, `poster of ${seen.high} of the window`);
        assert.deepStrictEqual(seen.small, []);
        assert.deepStrictEqual([seen.stars, seen.styles], [6, 8]);
        await page.close();
    });
}

test('a poster and its film can be saved', async () => {
    const { page, problems } = await openSite(1280, 720, { part: '/poster/' });
    await page.waitForSelector('html[data-ready]');
    // What the page offers to the browser, instead of files in somebody's downloads
    await page.evaluate(() => {
        const all = /** @type {any} */ (window);
        all.saved = [];
        const make = URL.createObjectURL;
        URL.createObjectURL = blob => {
            all.saved.push({ type: blob.type, size: blob.size });
            return make(blob);
        };
        all.HTMLAnchorElement.prototype.click = function () {
            all.saved.at(-1).name = this.download;
        };
    });
    for (const [button, count] of [
        ['#save', 1],
        ['#move', 2],
    ]) {
        await page.click(String(button));
        await page.waitForFunction(
            wanted => /** @type {any} */ (window).saved.filter(one => one.name).length === wanted,
            { timeout: 25000 },
            count
        );
        await page.waitForFunction(() => !document.querySelector('.actions button[disabled]'));
    }
    const saved = await page.evaluate(() => /** @type {any} */ (window).saved);
    assert.deepStrictEqual([saved[0].name, saved[0].type], ['You Blinked.jpg', 'image/jpeg']);
    assert.match(saved[1].name, /^You Blinked\.(mp4|webm)$/);
    assert.ok(
        saved.every(one => one.size > 100000),
        JSON.stringify(saved)
    );
    assert.deepStrictEqual(problems, []);
    await page.close();
});

test('another star, style and title change the poster', async () => {
    const { page, problems } = await openSite(1280, 720, { part: '/poster/' });
    await page.waitForSelector('html[data-ready]');
    const label = () => page.$eval('#poster', one => one.getAttribute('aria-label'));
    assert.strictEqual(await label(), 'You Blinked, in the style Blockbuster');
    await page.click('.examples [data-id="robot"]');
    await page.waitForFunction(() =>
        document.querySelector('#poster').getAttribute('aria-label').startsWith('I Am Not a Robot')
    );
    await page.evaluate(() =>
        /** @type {any} */ (document.querySelector('[value="electric"]')).click()
    );
    await page.$eval('#title', one => /** @type {any} */ (one.value = ''));
    await page.type('#title', 'Mine');
    await page.waitForFunction(
        () =>
            document.querySelector('#poster').getAttribute('aria-label') ===
            'Mine, in the style Electric'
    );
    assert.deepStrictEqual(problems, []);
    await page.close();
});

test('who comes straight to a part of the page reads its text', async () => {
    const { page } = await openSite(1280, 720, { part: '/#install' });
    await page.waitForSelector('.finale .copy.lit', { timeout: 5000 });
    // And the other way round: what is out of sight cannot be reached with the keyboard
    assert.strictEqual(await page.$eval('.act .copy', one => 'inert' in one && one.inert), true);
    await page.close();
});

test('the text comes too when the page changed after it was loaded', async () => {
    const { page } = await openSite(1280, 600);
    await page.evaluate(async () => {
        const wall = /** @type {HTMLElement} */ (document.querySelector('#wall'));
        wall.style.marginBottom = '-120px';
        await new Promise(resolve => setTimeout(resolve, 300));
        /** @type {any} */ (document.querySelector('.bar [href="#install"]')).click();
    });
    await page.waitForSelector('.finale .copy.lit', { timeout: 5000 });
    await page.close();
});

for (const [width, height] of [
    [320, 568],
    [360, 640],
    [568, 320],
    [667, 375],
    [844, 390],
    [640, 400],
    [1280, 600],
    [1280, 720],
]) {
    test(`installing can be read in a window of ${width} by ${height}`, async () => {
        const { page } = await openSite(width, height);
        await page.evaluate(() =>
            /** @type {any} */ (document.querySelector('.bar [href="#install"]')).click()
        );
        await page.waitForSelector('.finale .copy.lit');
        await new Promise(resolve => setTimeout(resolve, 300));
        const { heading, bar, sideways, cutOff, lines } = await page.evaluate(() => ({
            heading: document.querySelector('.finale h2').getBoundingClientRect().toJSON(),
            bar: document.querySelector('.bar').getBoundingClientRect().toJSON(),
            sideways: document.documentElement.scrollWidth > window.innerWidth,
            cutOff: [...document.querySelectorAll('#pick-install span')].filter(one => {
                const { left, right } = one.getBoundingClientRect();
                return left < 0 || right > window.innerWidth;
            }).length,
            // Of the letters themselves: in two lines there are two of them
            lines: (() => {
                const range = document.createRange();
                range.selectNodeContents(document.querySelector('.bar .button'));
                return range.getClientRects().length;
            })(),
        }));
        const free = Math.max(0, bar.bottom);
        assert.ok(heading.top >= free - 1, `heading at ${heading.top}, bar until ${free}`);
        assert.ok(heading.bottom <= height, `heading until ${heading.bottom}`);
        // All of it comes by while scrolling
        for (const part of [
            '#pick-install',
            '.way.linux .command',
            '.finale .copy > :last-child',
        ]) {
            const box = await page.evaluate(async selector => {
                document.querySelector(selector).scrollIntoView({ block: 'nearest' });
                await new Promise(resolve => setTimeout(resolve, 150));
                const { top, bottom } = document.querySelector(selector).getBoundingClientRect();
                return { top, bottom, lit: !!document.querySelector('.finale .copy.lit') };
            }, part);
            assert.ok(box.lit && box.top >= 0 && box.bottom <= height + 1, `${part}: ${box.top}`);
        }
        assert.strictEqual(sideways, false);
        assert.strictEqual(cutOff, 0);
        assert.strictEqual(lines, 1);
        await page.close();
    });
}

for (const [width, height] of [
    [1440, 900],
    [820, 1180],
    [360, 640],
]) {
    test(`the help can be read and searched in a window of ${width} by ${height}`, async () => {
        require('../../scripts/build-help').build(path.join(SITE, 'help'));
        for (const part of ['/help/', '/help/tv-app/', '/help/remote/', '/tv/']) {
            const { page, problems } = await openSite(width, height, { part });
            const wide = await page.evaluate(
                () => document.documentElement.scrollWidth > window.innerWidth
            );
            assert.equal(wide, false, part);
            assert.deepEqual(problems, [], part);
            await page.close();
        }
        const { page, problems } = await openSite(width, height, { part: '/help/' });
        await page.type('.help-search input', 'remote control');
        await page.waitForFunction(() =>
            /** @type {HTMLAnchorElement} */ (
                [...document.querySelectorAll('main a')].find(one => one.checkVisibility())
            ).href.endsWith('/help/remote/')
        );
        assert.deepEqual(problems, []);
        await page.close();
    });
}

test('the page for a TV starts at its button, and that gets the app', async () => {
    const { page } = await openSite(960, 540, { part: '/tv/' });
    assert.equal(
        await page.evaluate(() => /** @type {any} */ (document.activeElement).href),
        'https://github.com/Posterrama/posterrama/releases/download/v5.3.0/posterrama-tv.apk'
    );
    await page.close();
});

test('a page that was open before an update loads itself again, once, and never while somebody makes a poster', async () => {
    const os = require('os');
    const { build } = require('../../scripts/build-website');
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-fresh-'));
    fs.mkdirSync(path.join(folder, 'poster'));
    fs.writeFileSync(path.join(folder, 'index.html'), '<html><head></head><body></body></html>');
    fs.copyFileSync(path.join(folder, 'index.html'), path.join(folder, 'poster/index.html'));
    fs.copyFileSync(path.join(__dirname, '../../website/fresh.js'), path.join(folder, 'fresh.js'));
    let now = build(folder);
    const first = now;
    const loads = [];
    const own = http.createServer((req, res) => {
        const { pathname } = new URL(String(req.url), 'http://site');
        if (pathname === '/version.json') return res.end(JSON.stringify({ version: now }));
        const file = path.join(folder, pathname, pathname.endsWith('/') ? 'index.html' : '');
        if (!fs.existsSync(file)) return res.writeHead(404).end();
        if (file.endsWith('.html')) loads.push(pathname);
        res.setHeader('content-type', TYPES[path.extname(file)]);
        res.end(fs.readFileSync(file));
    });
    await new Promise(resolve => own.listen(0, '127.0.0.1', () => resolve(undefined)));
    const at = `http://127.0.0.1:${/** @type {import('net').AddressInfo} */ (own.address()).port}`;
    const wait = time => new Promise(resolve => setTimeout(resolve, time));
    /** Somebody comes back to the page after a while */
    const comeBack = async page => {
        await page.evaluate(() => {
            const real = Date.now;
            Date.now = () => real() + 60000;
            document.dispatchEvent(new Event('visibilitychange'));
        });
        await wait(600);
    };
    try {
        for (const [part, expected] of [
            ['/', 2],
            ['/poster/', 1],
        ]) {
            now = first;
            loads.length = 0;
            const page = await browser.newPage();
            await page.goto(at + part, { waitUntil: 'load' });
            await wait(400);
            assert.equal(loads.length, 1, `${part}: nothing changed, so nothing loads again`);
            now = 'another1';
            await comeBack(page);
            await comeBack(page);
            assert.equal(loads.length, expected, part);
            await page.close();
        }
    } finally {
        own.closeAllConnections();
        own.close();
        fs.rmSync(folder, { recursive: true, force: true });
    }
});
