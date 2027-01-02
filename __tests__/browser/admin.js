/**
 * What only a real browser can tell about the admin and the pages around it: whether something can
 * be reached, seen and pressed, on a desktop and on a phone. With a made-up Plex. Not part of the
 * normal test run: npm run test:browser
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const puppeteer = require('puppeteer');
const speakeasy = require('speakeasy');
const { startFakePlex } = require('../../test-support/fakePlex');
const { startFakeKaleidescape } = require('../../test-support/fakeKaleidescape');
const { createAppFolder, startServer, ADMIN } = require('../../test-support/runningServer');

const CHROME = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].find(file => file && fs.existsSync(file));
const SECRET = speakeasy.generateSecret({ length: 20 }).base32;
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };
const DESKTOP = { width: 1440, height: 900 };

let plex, server, browser, page, hall;
const dirs = [];
const start = async options => {
    const dir = createAppFolder(options);
    dirs.push(dir);
    const one = await startServer(dir);
    assert.ok(one.ready, one.output());
    return one;
};
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
/** Every test has cookies and storage of its own */
const open = async (url, viewport = DESKTOP) => {
    const context = await browser.createBrowserContext();
    const one = await context.newPage();
    one.on('dialog', asked => asked.accept());
    await one.setViewport(viewport);
    await one.goto(url, { waitUntil: 'load' });
    return one;
};
const button = (one, text, inside = '') =>
    one.waitForFunction(
        (text, inside) =>
            /** @type {any[]} */ ([
                ...(document.querySelector(inside || 'dialog[open]') || document).querySelectorAll(
                    'button, a'
                ),
            ]).find(
                found =>
                    found.checkVisibility() &&
                    (found.getAttribute('aria-label') || found.textContent).trim() === text
            ),
        { timeout: 15000 },
        text,
        inside
    );
const press = async (one, text, inside) => {
    try {
        await (await button(one, text, inside)).click();
    } catch (error) {
        // The page was drawn again between finding the button and pressing it: press the new one
        if (!/detached|not clickable/.test(error.message)) throw error;
        await (await button(one, text, inside)).click();
    }
};
const go = (one, page, there) => {
    return Promise.all([
        one.waitForSelector(there, { timeout: 15000 }),
        one.evaluate(page => {
            location.hash = page;
        }, page),
    ]);
};
/** What lies on top in the middle of an element: itself, or the name of what covers it */
const onTop = element =>
    element.evaluate(node => {
        const { left, top, width, height } = node.getBoundingClientRect();
        const found = document.elementFromPoint(left + width / 2, top + height / 2);
        return node.contains(found) ? 'itself' : String(found?.className);
    });
const login = async (one, account = ADMIN) => {
    await one.type('#username', account.username);
    await one.type('#password', account.password);
    await Promise.all([one.waitForNavigation(), one.click('button[type=submit]')]);
};

before(async () => {
    plex = await startFakePlex();
    server = await start({ env: plex.env, config: { mediaServers: [plex.server] } });
    browser = await puppeteer.launch({
        executablePath: CHROME,
        args: process.env.CI ? ['--no-sandbox'] : [],
        protocolTimeout: 20000,
    });
    const made = await server.admin('/api/devices/register', {
        method: 'POST',
        body: { name: 'Hall', installId: 'made-up', hardwareId: 'made-up' },
    });
    const text = await made.text();
    assert.ok(made.ok, text);
    hall = JSON.parse(text);
    page = await open(`${server.url}/admin`);
    await login(page);
    await page.waitForSelector('.screen');
});

after(async () => {
    await browser?.close();
    await server?.stop('SIGKILL');
    await plex?.stop();
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

test('on a phone Save is above the menu at the bottom', async () => {
    await page.setViewport(PHONE);
    await go(page, 'system/behaviour', '#main [data-key=syncEnabled]');
    await page.click('#main [data-key=syncEnabled] button');
    await page.evaluate(() => window.scrollTo(0, 0));
    await pause(200);
    assert.equal(await onTop(await button(page, 'Save', '.savebar')), 'itself');
    await press(page, 'Undo', '.savebar');
    await page.setViewport(DESKTOP);
});

test('on a phone on its side all of the menu is in view', async () => {
    await go(page, 'screens', '.screen');
    await page.setViewport({ width: 844, height: 390, isMobile: true, hasTouch: true });
    const cut = await page.$$eval('#nav a, #nav button', all =>
        all
            .filter(one => one.checkVisibility())
            .filter(one => {
                const { top, bottom } = one.getBoundingClientRect();
                return top < 0 || bottom > window.innerHeight;
            })
            .map(one => one.textContent)
    );
    assert.deepEqual(cut, []);
    await page.setViewport(DESKTOP);
});

test('all of a menu is in view when the window has room for it', async () => {
    const cut = () =>
        page.evaluate(() => {
            const menu = document.querySelector('.menu:popover-open');
            const { top, bottom } = menu.getBoundingClientRect();
            return {
                hidden: menu.scrollHeight - menu.clientHeight,
                inside: top >= 0 && bottom <= window.innerHeight,
            };
        });
    await go(page, 'screens', '.screen');
    await press(page, 'Account', '#nav');
    await page.waitForSelector('.menu:popover-open');
    assert.deepEqual(await cut(), { hidden: 0, inside: true });
    await page.keyboard.press('Escape');

    await page.click('.screen');
    await page.waitForSelector('.control [data-key=more]');
    await page.click('.control [data-key=more]');
    await page.waitForSelector('.menu:popover-open');
    assert.deepEqual(await cut(), { hidden: 0, inside: true });
});

test('a dialog starts at its first control, and says in view what is wrong', async () => {
    await press(page, 'Only for this screen', '.menu:popover-open');
    await page.waitForSelector('dialog[open]');
    const at = await page.evaluate(() => [
        document.activeElement === document.querySelector('.sheet-body [role=combobox]'),
        document.activeElement.textContent,
    ]);
    assert.deepEqual(at, [true, 'As under Look']);

    // Make it scroll, whatever is in it
    await page.setViewport({ width: 1280, height: 600 });
    const viewers = await page.evaluateHandle(() =>
        [...document.querySelectorAll('dialog .field')]
            .find(one => one.textContent.startsWith('With more than one viewer'))
            .querySelector('button')
    );
    await viewers.asElement().click();
    await (
        await page.waitForFunction(() =>
            /** @type {any[]} */ ([...document.querySelectorAll('[role=option]')]).find(one =>
                one.textContent.includes('One particular person')
            )
        )
    ).click();
    await press(page, 'Save');
    const error = await page.waitForSelector('dialog .error:not([hidden])');
    assert.equal(await onTop(error), 'itself');
    await page.keyboard.press('Escape');
    await page.setViewport(DESKTOP);
});

test('Back closes a dialog', async () => {
    await go(page, 'system/help', '.side-content');
    await go(page, 'system/access', '.side-content');
    await press(page, 'Account', '#nav');
    await press(page, 'Log out', '.menu:popover-open');
    await page.waitForSelector('dialog[open]');
    await page.goBack();
    await page.waitForFunction(() => !document.querySelector('dialog'));
    assert.equal(new URL(page.url()).hash, '#system/help');
});

test('Look: messages leave the buttons free, and Large is in the middle', async () => {
    await go(page, 'look', '.preview-screen iframe');
    for (const viewport of [DESKTOP, PHONE]) {
        await page.setViewport(viewport);
        await page.evaluate(async () => {
            const { toast } = await import(/** @type {any} */ ('/admin-ui/ui.js'));
            toast('A made-up message');
        });
        await pause(400);
        for (const name of ['Undo', 'Save'])
            assert.equal(await onTop(await button(page, name, '.head')), 'itself', name);
        if (viewport === DESKTOP)
            for (const name of ['Screensaver', 'Cinema'])
                assert.equal(await onTop(await button(page, name, '.look-panel')), 'itself', name);
    }
    await page.setViewport(DESKTOP);
    await press(page, 'Cinema', '.look-panel');
    await press(page, 'Large');
    await page.waitForFunction(() => document.fullscreenElement);
    await pause(500);
    const { left, right } = await page.$eval('.preview-screen iframe', frame => {
        const box = frame.getBoundingClientRect();
        return { left: box.left, right: window.innerWidth - box.right };
    });
    assert.ok(left > 50 && Math.abs(left - right) < 2, `${left} left, ${right} right`);
    await page.evaluate(() => document.exitFullscreen());
});

test('the film of tonight can be searched, and is shown when it is chosen', async () => {
    await go(page, 'screens/film-night', '.film-picker');
    const input = await page.waitForSelector('.film-picker input', { visible: true });
    const title = 'Seven Quiet Trains';
    await input.type('quiet');
    await (await page.waitForSelector('.film-picker .pick button', { visible: true })).click();
    const chosen = await page.waitForSelector('.film-picker .chip', { visible: true });
    assert.equal(await chosen.evaluate(node => node.textContent.trim()), title);
    await chosen.click();
    await go(page, 'screens', '.screen');
});

test('the search finds a screen by its name, and goes to it', async () => {
    await go(page, 'system', '#main');
    await press(page, 'Search', '#nav');
    await page.waitForSelector('dialog[open] input[type=search]');
    await page.type('dialog[open] input[type=search]', 'hall');
    await page.waitForFunction(() =>
        document.querySelector('dialog[open] [role=option]')?.textContent.includes('Your screens')
    );
    await page.keyboard.press('Enter');
    // The page can draw itself again right after it came
    await page.waitForFunction(() => document.querySelector('.control h2')?.textContent === 'Hall');
});

test('two profiles cannot have the same name', async () => {
    const make = async name => {
        await go(page, 'screens', '.screen');
        await go(page, 'screens/profiles', '.lead');
        await press(page, 'New profile', '#main');
        await page.waitForSelector('dialog[open] .input');
        await page.type('dialog[open] .input', name);
        await press(page, 'Create');
    };
    await make('Kids room');
    await page.waitForFunction(() => location.hash.startsWith('#look/profile/'));
    await make('kids ROOM');
    await page.waitForFunction(
        () => /already/.test(document.querySelector('dialog[open] .error')?.textContent || ''),
        { timeout: 10000 }
    );
    await page.keyboard.press('Escape');
    const all = await (await server.admin('/api/profiles')).json();
    assert.equal(all.length, 1);
});

test('a double click on a screen opens all its settings, and changes only that screen', async () => {
    const stored = async route => (await server.admin(route)).json();
    const settings = async () => {
        const { config } = await stored('/api/admin/config');
        return JSON.stringify([config.cinemaMode, config.wallartMode, config.cinema]);
    };
    const own = async () =>
        (await stored(`/api/devices/${hall.deviceId || hall.id}`)).settingsOverride || {};
    const isFor = name =>
        page.waitForFunction(
            name => document.querySelector('.look-title .btn')?.textContent.trim() === name,
            { timeout: 10000 },
            `For: ${name}`
        );
    await go(page, 'screens', '.screen');
    // Another test can have left several screens chosen
    await page.reload();
    const before = await settings();
    await (await page.waitForSelector('.screen')).click({ count: 2 });
    await isFor('Hall');
    await press(page, 'Cinema', '.look-panel');
    await press(page, 'Noir', '.look-panel');
    await press(page, 'Save', '.look-title + .actions');
    await page.waitForFunction(() => /only for “Hall”/.test(document.body.textContent), {
        timeout: 10000,
    });
    const now = await own();
    assert.equal(now.mode, 'cinema');
    assert.equal(now.cinemaMode, true);
    assert.equal(now.wallartMode.enabled, false);
    assert.ok(Object.keys(now.cinema).length, 'the look is there');
    assert.equal(await settings(), before, 'the other screens stay as they were');

    // What is chosen on the screen itself is not lost, and shown here
    await server.admin(`/api/devices/${hall.deviceId || hall.id}`, {
        method: 'PATCH',
        body: { settingsOverride: { ...now, transitionIntervalSeconds: 33 } },
    });
    await press(page, 'Wallart', '.look-panel');
    await press(page, 'Save', '.look-title + .actions');
    await page.waitForFunction(() => /Everything is saved/.test(document.body.textContent));
    assert.equal((await own()).transitionIntervalSeconds, 33);
    assert.equal((await own()).mode, 'wallart');

    // What is not saved yet asks first, also from another page
    await press(page, 'Cinema', '.look-panel');
    await go(page, 'screens', '.screen');
    await (await page.waitForSelector('.screen')).click({ count: 2 });
    await isFor('Hall');
    await press(page, 'For: Hall', '.look-title');
    await press(page, 'All screens', '.menu');
    await press(page, 'Leave them');
    await isFor('all screens');
    await press(page, 'Cinema', '.look-panel');
    await go(page, 'screens', '.screen');
    await (await page.waitForSelector('.screen')).click({ count: 2 });
    await press(page, 'Leave them');
    await isFor('Hall');

    // And back, by the button at the screen and the menu above
    await go(page, 'screens', '.screen');
    await (await page.waitForSelector('.screen')).click();
    await press(page, 'Settings', '.control');
    await isFor('Hall');
    await press(page, 'For: Hall', '.look-title');
    await press(page, 'Same as the other screens', '.menu');
    await press(page, 'Reset');
    for (let i = 0; i < 50 && Object.keys(await own()).length; i++) await pause(100);
    assert.deepEqual(await own(), {});
    await isFor('Hall');
    await press(page, 'For: Hall', '.look-title');
    await press(page, 'All screens', '.menu');
    await isFor('all screens');
});

test('a very long name of a screen or a place stays on a phone', async () => {
    const long = 'W'.repeat(100);
    const change = body => server.admin(`/api/devices/${hall.deviceId}`, { method: 'PATCH', body });
    assert.ok((await change({ name: long, location: long })).ok);
    const other = await server.admin('/api/devices/register', {
        method: 'POST',
        body: { name: 'Attic', location: 'Upstairs', installId: 'second', hardwareId: 'second' },
    });
    assert.ok(other.ok, await other.text());
    await page.evaluate(() => localStorage.setItem('posterrama-screens-by-place', 'yes'));
    await page.setViewport(PHONE);
    await go(page, 'screens', '.screen');
    await page.waitForFunction(
        long => [...document.querySelectorAll('.place h2')].some(one => one.textContent === long),
        { timeout: 10000 },
        long
    );
    const wide = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(wide <= PHONE.width, `${wide} wide`);
    await page.setViewport(DESKTOP);
    assert.ok((await change({ name: 'Hall', location: '' })).ok);
});

test('a chosen mode stays chosen while the screen is still busy with it', async () => {
    const reports = async mode => {
        const answer = await fetch(`${server.url}/api/devices/heartbeat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...hall, installId: 'made-up', hardwareId: 'made-up', mode }),
        });
        assert.ok(answer.ok, await answer.text());
    };
    const chosen = () =>
        page.$eval('.control .seg [aria-pressed=true]', one => /** @type {any} */ (one).value);
    const until = mode =>
        page.waitForFunction(
            mode =>
                /** @type {any} */ (document.querySelector('.control .seg [aria-pressed=true]'))
                    ?.value === mode,
            { timeout: 20000 },
            mode
        );
    await reports('wallart');
    await go(page, 'screens', '.screen');
    await page.reload();
    await page.waitForSelector('.screen');
    if (!(await page.$('.control .seg'))) await page.click('.screen');
    await until('wallart');
    await (await button(page, 'Cinema', '.control')).focus();
    await page.keyboard.press('Enter');
    // A real screen needs a few seconds, and tells the old mode until then
    for (let i = 0; i < 6; i++) {
        assert.equal(await chosen(), 'cinema');
        if (i % 2) await reports('wallart');
        await pause(500);
    }
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Cinema');
    await reports('cinema');
    await pause(2500);
    assert.equal(await chosen(), 'cinema');
    // What it does later is shown again
    await reports('wallart');
    await until('wallart');
    // And its name can be read with the mouse on it
    await page.hover('.control .seg [aria-pressed=true]');
    await pause(300);
    const [ink, ground] = await page.$eval('.control .seg [aria-pressed=true]', one => {
        const { color, backgroundColor } = getComputedStyle(one);
        return [color, backgroundColor];
    });
    assert.notEqual(ink, ground);
});

test('the start page tells once when the posters start', async () => {
    const one = await open(server.url);
    await one.waitForSelector('#soon:not([hidden])');
    const told = await one.evaluate(async () => {
        const said = [];
        for (const node of document.querySelectorAll('[role=status]')) {
            said.push(node.textContent);
            new MutationObserver(() => said.push(node.textContent)).observe(node, {
                childList: true,
                subtree: true,
                characterData: true,
            });
        }
        await new Promise(resolve => setTimeout(resolve, 2500));
        return said;
    });
    assert.equal(told.length, 1);
    assert.match(told[0], /^The posters start in \d seconds\.$/);
});

test('a player that is added in the admin: its film is on a screen at once, and off it', async () => {
    const player = await startFakeKaleidescape({ mode: 0, handle: '' });
    const cinema = await start({
        env: plex.env,
        config: {
            mediaServers: [plex.server],
            cinemaMode: true,
            deviceMgmt: { enabled: true, bypass: { ipAllowList: [] } },
            // A screen that waits for its next look would be far too late
            cinema: { nowPlaying: { enabled: true, updateIntervalSeconds: 300 } },
        },
    });
    try {
        const one = await open(`${cinema.url}/admin`);
        await login(one);
        await go(one, 'library/players', '#main .rows');
        await press(one, 'Add a player', '#main');
        await one.type('dialog[open] [name=hostname]', '127.0.0.1');
        await one.type('dialog[open] [name=port]', String(player.settings.port));
        await press(one, 'Connect');
        await one.waitForSelector('#main [aria-label="Use Kaleidescape"][aria-checked=true]');

        const ask = async (route, body = {}) =>
            (await cinema.admin(route, { method: 'POST', body })).json();
        const { deviceId } = await ask('/api/devices/register', {
            name: 'Film room',
            installId: 'made-up',
            hardwareId: 'made-up',
        });
        const { code } = await ask(`/api/devices/${deviceId}/pairing-code`);
        const screen = await open(`${cinema.url}/cinema?pair=${code}`);
        const until = (text, isThere) =>
            screen.waitForFunction(
                (text, isThere) => {
                    const { backgroundImage = '' } = document.getElementById('poster')?.style || {};
                    return decodeURIComponent(backgroundImage).includes(text) === isThere;
                },
                { timeout: 15000 },
                text,
                isThere
            );
        await until('/library/metadata', true);
        const isConnected = async () => {
            const [device] = await (await cinema.admin('/api/devices')).json();
            return !!device?.wsConnected;
        };
        for (let i = 0; i < 75 && !(await isConnected()); i++) await pause(200);
        assert.ok(await isConnected());
        // With the cover of the player, and then one that it has no cover of
        player.start(player.FILMS.lantern.Title, '26-0.0-S_c44f01');
        await until('/playing/', true);
        assert.ok(player.covers.length);
        player.start('Seven Quiet Trains', '');
        await until('/library/metadata/102/', true);
        player.end();
        await until('/playing/', false);
        assert.deepEqual(player.forbidden, []);
    } finally {
        await cinema.stop('SIGKILL');
        await player.stop();
    }
});

test('the page that was asked for stays, past the password and a wrong code', async () => {
    const safe = await start({ env: { ADMIN_2FA_SECRET: SECRET } });
    try {
        const one = await open(`${safe.url}/admin#system/backups`);
        await login(one);
        const code = token => Promise.all([one.waitForNavigation(), one.type('#totp_code', token)]);
        await code('000000');
        await one.waitForSelector('.error:not([hidden])');
        await code(speakeasy.totp({ secret: SECRET, encoding: 'base32' }));
        await one.waitForSelector('#nav a');
        assert.equal(new URL(one.url()).hash, '#system/backups');
    } finally {
        await safe.stop('SIGKILL');
    }
});

test('who is second to set up is shown to the login', async () => {
    const empty = await start({
        env: {
            ADMIN_USERNAME: '',
            ADMIN_PASSWORD_HASH: '',
            API_ACCESS_TOKEN: '',
            SESSION_SECRET: '',
        },
    });
    try {
        const [first, second] = [await open(empty.url), await open(empty.url)];
        for (const one of [first, second]) {
            await one.type('#username', 'ada');
            await one.type('#password', ADMIN.password);
            await press(one, 'Continue', '#account');
        }
        await press(first, 'Not now', '#choice');
        await first.waitForSelector('#ready:not([hidden])');
        await press(second, 'Not now', '#choice');
        await Promise.all([second.waitForNavigation(), press(second, 'Log in', '#choice')]);
        assert.equal(new URL(second.url()).pathname, '/admin/login');
    } finally {
        await empty.stop('SIGKILL');
    }
});
