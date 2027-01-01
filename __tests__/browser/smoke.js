/**
 * Opens the login, the admin and the three displays in a real browser, against a started server and
 * a made-up Plex. Not part of the normal test run: npm run test:browser
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const puppeteer = require('puppeteer');
const sharp = require('sharp');
const { startFakeRadarr } = require('../../test-support/fakeRadarr');
const { startFakePlex, FILMS, posterColor } = require('../../test-support/fakePlex');
const { createAppFolder, startServer, ADMIN } = require('../../test-support/runningServer');

const CHROME = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].find(file => file && fs.existsSync(file));
const PICTURES = process.env.BROWSER_TEST_PICTURES; // A folder, to look at the pages yourself

let plex, radarr, server, browser, appDir, dataDir;

before(async () => {
    plex = await startFakePlex();
    radarr = await startFakeRadarr();
    appDir = createAppFolder({ env: plex.env, config: { mediaServers: [plex.server] } });
    // Like the Docker image: the settings are not beside the code
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-browser-'));
    for (const name of ['config.json', '.env'])
        fs.renameSync(path.join(appDir, name), path.join(dataDir, name));
    server = await startServer(appDir, { env: { POSTERRAMA_DATA_DIR: dataDir } });
    assert.ok(server.ready, server.output());
    browser = await puppeteer.launch({
        // Without one of these, puppeteer looks for the browser that it downloaded itself
        executablePath: CHROME,
        // The sandbox of Chrome does not work for the user of GitHub's machines
        args: process.env.CI ? ['--no-sandbox'] : [],
        protocolTimeout: 20000,
        defaultViewport: { width: 1280, height: 720 },
    });
});

after(async () => {
    await browser?.close();
    await server?.stop('SIGKILL');
    await plex?.stop();
    await radarr?.stop();
    for (const dir of [appDir, dataDir]) if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

/** A page that remembers everything that went wrong in it */
async function openPage(context = browser) {
    const page = await context.newPage();
    const problems = [];
    page.on('console', message => {
        if (message.type() === 'error')
            problems.push(`${message.text()} ${message.location().url || ''}`);
    });
    page.on('pageerror', error => problems.push(String(error)));
    // The displays ask Google for their letter types. Answer that here: the test needs no internet
    await page.setRequestInterception(true);
    page.on('request', request => {
        const { protocol, origin } = new URL(request.url());
        if (!protocol.startsWith('http') || origin === server.url) return request.continue();
        if (origin === 'https://fonts.googleapis.com')
            return request.respond({ contentType: 'text/css', body: '' });
        problems.push(`asks another server: ${request.url()}`);
        return request.abort('aborted');
    });
    page.on('requestfailed', request => {
        // A page that moves on drops what it was still loading
        if (request.failure()?.errorText !== 'net::ERR_ABORTED')
            problems.push(`${request.failure()?.errorText} ${request.url()}`);
    });
    page.on('response', answer => {
        if (answer.status() >= 400) problems.push(`${answer.status()} ${answer.url()}`);
    });
    return { page, problems };
}

/** How much of the picture has the plain colour of one of the made-up posters, from 0 to 1 */
async function posterShare(picture) {
    const { data, info } = await sharp(picture).removeAlpha().raw().toBuffer({
        resolveWithObject: true,
    });
    const colors = FILMS.map(film => posterColor(film.ratingKey));
    let found = 0;
    for (let i = 0; i < data.length; i += 3) {
        if (
            colors.some(
                ({ r, g, b }) =>
                    Math.abs(data[i] - r) < 12 &&
                    Math.abs(data[i + 1] - g) < 12 &&
                    Math.abs(data[i + 2] - b) < 12
            )
        )
            found++;
    }
    return found / (info.width * info.height);
}

/** Wait until posters fill a part of the page. Looks at the pixels, so a hidden one does not count */
async function seesPoster(page, name, share) {
    const deadline = Date.now() + 30000;
    let seen = 0;
    while (Date.now() < deadline) {
        const picture = await page.screenshot();
        if (PICTURES) fs.writeFileSync(path.join(PICTURES, `${name}.png`), picture);
        seen = await posterShare(picture);
        if (seen >= share) return;
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    assert.fail(`${name}: posters fill ${(seen * 100).toFixed(1)}% of the page`);
}

for (const [name, share, turn] of /** @type {[string, number, number][]} */ ([
    ['cinema', 0.1, 0],
    ['wallart', 0.3, 0],
    ['screensaver', 0.05, 0],
    ['cinema', 0.3, 90],
])) {
    test(`${name}${turn ? ' on its side' : ''} shows a poster`, async () => {
        const settings = {
            ...JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8')),
            cinemaMode: name === 'cinema',
            displayRotation: turn,
        };
        settings.wallartMode = { ...settings.wallartMode, enabled: name === 'wallart' };
        const saved = await server.admin('/api/admin/config', {
            method: 'POST',
            body: { config: settings, env: {} },
        });
        assert.strictEqual(saved.status, 200, await saved.text());

        // Its own cookies and storage, like another screen
        const context = await browser.createBrowserContext();
        const { page, problems } = await openPage(context);
        await page.goto(`${server.url}/${name}`);
        if (turn) await page.waitForSelector('#turned');
        await seesPoster(page, `${name}${turn || ''}`, share);
        if (turn) {
            const [around, picture, ...others] = page.frames();
            assert.deepStrictEqual(others, []);
            const width = frame => frame.evaluate(() => window.innerWidth);
            assert.strictEqual(await width(around), 1280);
            assert.strictEqual(await width(picture), 720);
            // The picture is the display: the page around it does nothing
            const known = frame => frame.evaluate(() => !!window.PosterramaCore);
            assert.deepStrictEqual([await known(around), await known(picture)], [false, true]);
        }
        // A display goes to another page when the settings ask for that
        assert.strictEqual(new URL(page.url()).pathname, `/${name}`);
        assert.deepStrictEqual(problems, []);
        await context.close();
    });
}

test('an admin logs in and sees the home page with a poster', async () => {
    const { page, problems } = await openPage();
    await page.goto(`${server.url}/admin`);
    await page.waitForSelector('#username');
    await page.type('#username', ADMIN.username);
    await page.type('#password', ADMIN.password);
    await Promise.all([page.waitForNavigation(), page.click('button[type="submit"]')]);
    assert.strictEqual(new URL(page.url()).pathname, '/admin');
    await page.waitForSelector('#nav a');
    await seesPoster(page, 'admin', 0.01);
    assert.deepStrictEqual(problems, []);
});

test('a screen goes through an evening of film night and back', { timeout: 150000 }, async () => {
    const admin = async (route, method, body) => {
        const answer = await server.admin(route, { method, body });
        const said = await answer.json();
        assert.ok(answer.ok, JSON.stringify(said));
        return said;
    };
    const file = path.join(dataDir, 'config.json');
    const stored = () => JSON.parse(fs.readFileSync(file, 'utf8'));
    const before = {
        ...stored(),
        cinemaMode: false,
        displayRotation: 0,
        wallartMode: { ...stored().wallartMode, enabled: true },
        comingSoon: radarr.settings,
        // This computer is a screen like any other
        deviceMgmt: { enabled: true, bypass: { ipAllowList: [] } },
        // Off now, by its own times: film night turns it on
        displaySchedule: { enabled: true, on: '08:00', off: '08:01', days: {} },
    };
    await server.stop('SIGKILL');
    fs.writeFileSync(file, JSON.stringify(before));
    server = await startServer(appDir, { env: { POSTERRAMA_DATA_DIR: dataDir } });
    assert.ok(server.ready, server.output());

    // A screen that somebody added in the admin
    const ids = { 'x-install-id': 'made-up-install', 'x-hardware-id': 'made-up-hardware' };
    const made = await fetch(`${server.url}/api/devices/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...ids },
        body: JSON.stringify({ name: 'Hall' }),
    });
    const { deviceId } = await made.json();
    const { code } = await admin(`/api/devices/${deviceId}/pairing-code`, 'POST', {});

    const context = await browser.createBrowserContext();
    const { page, problems } = await openPage(context);
    await page.goto(`${server.url}/wallart?pair=${code}`);
    const look = () =>
        page
            .evaluate(() => ({
                page: window.location.pathname,
                dark: document.documentElement.classList.contains('is-dark'),
                header: document.querySelector('.cinema-header')?.textContent.trim() || '',
                poster: document.getElementById('poster')?.style.backgroundImage || '',
                step: window.appConfig?.filmNight?.step,
            }))
            // Between two pages
            .catch(() => ({}));
    const sees = async (what, wanted) => {
        const deadline = Date.now() + 40000;
        let now;
        while (Date.now() < deadline) {
            now = await look();
            if (wanted(now)) {
                if (PICTURES) await page.screenshot({ path: path.join(PICTURES, `${what}.png`) });
                return;
            }
            await new Promise(resolve => setTimeout(resolve, 300));
        }
        assert.fail(`${what}: ${JSON.stringify(now)}`);
    };
    const shows = (header, film) => now =>
        now.page === '/cinema' &&
        !now.dark &&
        now.header.toLowerCase().includes(header) &&
        (!film || decodeURIComponent(now.poster).includes(`/metadata/${film.ratingKey}/`));
    const [film] = FILMS;

    await sees('dark by its own times', now => now.page === '/wallart' && now.dark);
    await admin('/api/film-night', 'PUT', { screens: [deviceId], before: false });
    await admin('/api/film-night/start', 'POST', {
        now: true,
        film: { key: `plex-Home-${film.ratingKey}`, title: film.title, year: film.year },
    });
    await sees('coming soon', shows('coming soon'));
    await admin('/api/film-night', 'PUT', { before: true });
    await sees('just before', shows('tonight', film));
    plex.play(film, { at: 60000 });
    await sees('the film', shows('now showing', film));
    plex.play(film, { at: 3000000, state: 'paused' });
    await sees('intermission', shows('intermission', film));
    // The curtain closes, with a sign and how long the film still takes
    await page.waitForSelector('.cinema-intermission', { timeout: 20000 });
    const stage = await page.evaluate(() => {
        const at = name => document.querySelector(`.intermission-${name}`);
        const [text, sign] = [at('text'), at('sign')].map(el => el.getBoundingClientRect());
        return {
            words: at('text').textContent,
            fits: text.width > 0 && text.left >= sign.left && text.right <= sign.right,
            bulbs: document.querySelectorAll('.intermission-bulbs circle').length > 20,
            rest: at('rest').textContent,
            ends: at('ends').textContent,
            poster: decodeURIComponent(at('poster').src).includes('/thumb/'),
        };
    });
    assert.match(stage.rest, /^(\d+ h ?)?(\d+ min )?to go$/);
    assert.match(stage.ends, /^Play now and it ends at \d{1,2}:\d{2}$/);
    assert.deepStrictEqual(
        [stage.words, stage.fits, stage.bulbs, stage.poster],
        ['Intermission', true, true, true]
    );
    plex.play(film, { at: 3000000 });
    await sees('the film again', shows('now showing', film));
    await page.waitForFunction(() => !document.querySelector('.cinema-intermission'), {
        timeout: 20000,
    });
    plex.play();
    await sees('afterwards', shows('from our collection'));
    await admin('/api/film-night/stop', 'POST', {});
    await sees('as before', now => now.page === '/wallart' && now.dark && !now.step);

    const { filmNight, ...after } = stored();
    assert.strictEqual(filmNight.evening, undefined);
    for (const key of ['cinemaMode', 'wallartMode', 'cinema', 'displaySchedule'])
        assert.deepStrictEqual(after[key], before[key], key);
    assert.deepStrictEqual(problems, []);
    await context.close();
});

test('the admin shows what is on a screen, and what moves there moves on', async () => {
    const context = await browser.createBrowserContext();
    const { page, problems } = await openPage(context);
    await page.goto(`${server.url}/admin/login`);
    const shown = await page.evaluate(async () => {
        const { take } = await import('/screen-picture.js');
        const { createMirror } = await import('/admin-ui/mirror.js');
        document.body.innerHTML =
            `<h1 onclick="alert(1)">On the wall</h1><p id="moves">Slow</p>
            <canvas width="80" height="40" style="width:80px;height:40px"></canvas>
            <script>window.tooFar = 1</` + `script>`;
        // A wall that stands still: the browser forgot it, and it draws once more when asked
        const wall = document.querySelector('canvas');
        wall.asItStands = () => {
            const pen = wall.getContext('2d');
            pen.fillStyle = 'red';
            pen.fillRect(0, 0, 80, 40);
            return wall;
        };
        document.querySelector('#moves').animate([{ opacity: 0 }, { opacity: 1 }], {
            duration: 60000,
            iterations: Infinity,
        }).currentTime = 30000;
        const picture = JSON.parse(JSON.stringify(await take()));
        const mirror = createMirror();
        mirror.node.style.cssText = 'position:fixed;inset:0';
        document.body.append(mirror.node);
        await mirror.show(picture);
        const there = mirror.node.querySelector('iframe').contentDocument;
        const opacity = () =>
            Number(there.defaultView.getComputedStyle(there.querySelector('#moves')).opacity);
        const first = opacity();
        await new Promise(resolve => setTimeout(resolve, 600));
        const painted = new Image();
        painted.src = there.querySelector('canvas').style.backgroundImage.slice(5, -2);
        await painted.decode();
        const paper = document.createElement('canvas').getContext('2d');
        paper.drawImage(painted, 0, 0);
        return {
            colour: [...paper.getImageData(40, 20, 1, 1).data],
            title: there.querySelector('h1').outerHTML,
            scripts: there.querySelectorAll('script').length,
            paint: there.querySelector('canvas').style.backgroundImage.slice(0, 16),
            first,
            goesOn: opacity() > first,
        };
    });
    assert.strictEqual(shown.title, '<h1>On the wall</h1>');
    assert.strictEqual(shown.scripts, 0);
    assert.match(shown.paint, /^url\("data:image/);
    const [red, green, , seen] = shown.colour;
    assert.ok(red > 200 && green < 60 && seen === 255, `red: ${shown.colour}`);
    assert.ok(Math.abs(shown.first - 0.5) < 0.05, `halfway: ${shown.first}`);
    assert.ok(shown.goesOn);
    assert.deepStrictEqual(problems, []);
    await context.close();
});

test('the menu on a screen is there again after its picture is turned, and the TV app knows it', async () => {
    const config = path.join(dataDir, 'config.json');
    const before = {
        ...JSON.parse(fs.readFileSync(config, 'utf8')),
        cinemaMode: true,
        displayRotation: 0,
        deviceMgmt: { enabled: true, bypass: { ipAllowList: [] } },
        displaySchedule: { enabled: false },
    };
    await server.stop('SIGKILL');
    fs.writeFileSync(config, JSON.stringify(before));
    server = await startServer(appDir, { env: { POSTERRAMA_DATA_DIR: dataDir } });
    assert.ok(server.ready, server.output());
    const made = await fetch(`${server.url}/api/devices/register`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-install-id': 'made-up-tv',
            'x-hardware-id': 'made-up-tv',
        },
        body: JSON.stringify({ name: 'TV' }),
    });
    const { deviceId } = await made.json();
    const pairing = await server.admin(`/api/devices/${deviceId}/pairing-code`, {
        method: 'POST',
        body: {},
    });
    const { code } = await pairing.json();

    const context = await browser.createBrowserContext();
    const { page } = await openPage(context);
    // What the TV app hears of the page
    const heard = [];
    await page.exposeFunction('tellApp', said => void heard.push(said));
    await page.evaluateOnNewDocument(() => {
        window.posterramaApp = { postMessage: said => window.tellApp(said) };
    });
    await page.goto(`${server.url}/cinema?pair=${code}`);
    const picture = () => page.frames().at(-1);
    const until = async (isSo, what) => {
        for (
            const end = Date.now() + 30000;
            Date.now() < end;
            await new Promise(resolve => setTimeout(resolve, 200))
        )
            if (await isSo().catch(() => false)) return;
        assert.fail(what);
    };
    const isOpen = () => picture().evaluate(() => !!document.querySelector('.tvm-menu.is-here'));
    await until(
        () => picture().evaluate(() => !!window.PosterramaDevice?.getState?.()?.deviceId),
        'this screen is connected'
    );
    await picture().evaluate(() => window.PosterramaCore.screenMenu.open());
    await until(isOpen, 'the menu opens');
    await server.admin(`/api/devices/${deviceId}`, {
        method: 'PATCH',
        body: { settingsOverride: { displayRotation: 90 } },
    });
    await until(async () => page.frames().length > 1 && (await isOpen()), 'the menu is back');
    assert.strictEqual(heard.at(-1), 'menu:open');
    assert.ok(heard.lastIndexOf('menu:closed') > heard.indexOf('menu:open'), heard.join());
    await picture().evaluate(() => window.PosterramaCore.screenMenu.close());
    await until(async () => heard.at(-1) === 'menu:closed', 'the app has the remote control again');
    await context.close();
});

test('a known TV that has the app anew stays in its own mode, also when it needs no connection', async () => {
    const config = path.join(dataDir, 'config.json');
    const settings = {
        ...JSON.parse(fs.readFileSync(config, 'utf8')),
        cinemaMode: true,
        deviceMgmt: { enabled: true, bypass: { ipAllowList: ['127.0.0.1'] } },
        displaySchedule: { enabled: false },
    };
    await server.stop('SIGKILL');
    fs.writeFileSync(config, JSON.stringify(settings));
    server = await startServer(appDir, { env: { POSTERRAMA_DATA_DIR: dataDir } });
    assert.ok(server.ready, server.output());
    const made = await fetch(`${server.url}/api/devices/register`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-install-id': 'made-up-old-app',
            'x-hardware-id': 'made-up-known-tv',
        },
        body: JSON.stringify({ name: 'Known TV' }),
    });
    const { deviceId } = await made.json();
    await server.admin(`/api/devices/${deviceId}`, {
        method: 'PATCH',
        body: { settingsOverride: { mode: 'screensaver', cinemaMode: false } },
    });

    const context = await browser.createBrowserContext();
    const { page } = await openPage(context);
    await page.evaluateOnNewDocument(() => {
        window.localStorage.setItem('posterrama.hardwareId', 'made-up-known-tv');
    });
    const opened = [];
    page.on('framenavigated', frame => {
        if (frame === page.mainFrame()) opened.push(new URL(frame.url()).pathname);
    });
    await page.goto(`${server.url}/screensaver`);
    // The first look at the settings is after 3 seconds, the second after 15 to 17
    await new Promise(resolve => setTimeout(resolve, 9000));
    assert.deepStrictEqual(opened, ['/screensaver']);

    // A TV is often 960 wide for a page. The drawings to turn the picture all fit, also their edge
    for (const [width, height] of [
        [960, 540],
        [540, 960],
    ]) {
        await page.setViewport({ width, height });
        const isCutOff = await page.evaluate(async () => {
            const menu = await import('/screen-menu.js');
            await menu.show({ topic: 'turn', group: '', time: Date.now() });
            const list = document.querySelector('.tvm-list').getBoundingClientRect();
            const cards = [...document.querySelectorAll('.tvm-turn')];
            const isWider = cards.some(card => card.getBoundingClientRect().right > list.right + 1);
            menu.hide();
            return cards.length === 4 ? isWider : 'no drawings';
        });
        assert.strictEqual(isCutOff, false, `${width} x ${height}`);
        await new Promise(resolve => setTimeout(resolve, 1000));
    }
    await context.close();
});

test('another layout of the wall: the old posters stay until the new ones are there', async () => {
    const config = path.join(dataDir, 'config.json');
    const settings = {
        ...JSON.parse(fs.readFileSync(config, 'utf8')),
        cinemaMode: false,
        wallartMode: { enabled: true, density: 'medium', layoutVariant: 'classic' },
        deviceMgmt: { enabled: true, bypass: { ipAllowList: ['127.0.0.1'] } },
        displaySchedule: { enabled: false },
    };
    await server.stop('SIGKILL');
    fs.writeFileSync(config, JSON.stringify(settings));
    server = await startServer(appDir, { env: { POSTERRAMA_DATA_DIR: dataDir } });
    assert.ok(server.ready, server.output());
    const context = await browser.createBrowserContext();
    const { page } = await openPage(context);
    await page.goto(`${server.url}/wallart`);
    const hangs = () =>
        [...document.querySelectorAll('#wallart-grid img, #wallart-grid-before img')].some(
            img => img.complete && img.naturalWidth
        );
    await page.waitForFunction(hangs, { timeout: 15000 });
    for (const layoutVariant of ['heroGrid', 'classic']) {
        const empty = await page.evaluate(
            async (layoutVariant, hangs) => {
                const isThere = new Function(`return (${hangs})()`);
                window.applySettings({ wallartMode: { layoutVariant } });
                let times = 0;
                for (const end = Date.now() + 2500; Date.now() < end;) {
                    await new Promise(resolve => setTimeout(resolve, 20));
                    if (!isThere()) times++;
                }
                return times;
            },
            layoutVariant,
            hangs.toString()
        );
        assert.strictEqual(empty, 0, `${layoutVariant}: the wall was empty for a moment`);
    }
    // And the old one is gone
    await page.waitForFunction(() => !document.getElementById('wallart-grid-before'), {
        timeout: 10000,
    });
    await context.close();
});
