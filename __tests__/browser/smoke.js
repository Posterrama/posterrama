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

let plex, server, browser, appDir, dataDir;

before(async () => {
    plex = await startFakePlex();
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
