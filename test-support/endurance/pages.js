/**
 * Real display pages in an installed Chrome without a window, as a page can leak memory as well.
 */
const fs = require('fs');
const puppeteer = require('puppeteer');
const sharp = require('sharp');
const { createChecks } = require('./checks');

const CHROME = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].find(file => file && fs.existsSync(file));

const CELL = 16;
// A display changes something at least this often
const FROZEN_MS = 2 * 60 * 1000;

/** Which part of a picture of the page shows our posters, from 0 to 1: only those are noisy */
async function posterShare(picture) {
    const { data, info } = await sharp(picture).greyscale().raw().toBuffer({
        resolveWithObject: true,
    });
    let noisy = 0;
    let cells = 0;
    for (let top = 0; top + CELL <= info.height; top += CELL) {
        for (let left = 0; left + CELL <= info.width; left += CELL) {
            let difference = 0;
            for (let y = top; y < top + CELL; y++) {
                const start = (y * info.width + left) * info.channels;
                for (let x = 1; x < CELL; x++) {
                    const at = start + x * info.channels;
                    difference += Math.abs(data[at] - data[at - info.channels]);
                }
            }
            cells++;
            if (difference / (CELL * (CELL - 1)) > 0.8) noisy++;
        }
    }
    return cells ? noisy / cells : 0;
}

async function startBrowser(profileDir) {
    return puppeteer.launch({
        executablePath: CHROME,
        userDataDir: profileDir,
        // Chrome stops by itself when this process is gone
        pipe: true,
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false,
        protocolTimeout: 60000,
        defaultViewport: { width: 960, height: 540 },
        args: [
            // The displays ask Google for their letter types; the test asks nobody anything
            '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
            '--disable-background-timer-throttling',
            '--disable-backgrounding-occluded-windows',
            '--disable-renderer-backgrounding',
            '--mute-audio',
            ...(process.env.CI ? ['--no-sandbox'] : []),
        ],
    });
}

/**
 * @param {import('puppeteer').Browser} browser
 * @param {{name: string, mode: string, url: string, deviceId: string, newCode: () => Promise<string>,
 *   isGone: (item: any) => boolean, onProblem: (text: string) => void}} options
 */
async function openDisplay(browser, { name, mode, url, deviceId, newCode, isGone, onProblem }) {
    const checks = createChecks(['heartbeat', 'titles', 'poster', 'changing']);
    let context = await browser.createBrowserContext();
    let page, session;
    let isConnected = false;
    let loads = 0;
    let errors = 0;
    let replacements = 0;
    let shown = '';
    let shownSince = 0;

    async function open() {
        page = await context.newPage();
        session = await page.createCDPSession();
        await session.send('Performance.enable');
        page.on('framenavigated', frame => {
            if (frame === page.mainFrame()) loads++;
        });
        page.on('pageerror', error => {
            errors++;
            onProblem(
                `${name}: ${String(/** @type {any} */ (error)?.stack || error).slice(0, 500)}`
            );
        });
        page.on('response', response => {
            if (/fallback-poster/.test(response.url())) replacements++;
        });
        page.on('error', error => onProblem(`${name}: the page crashed: ${error.message}`));
        shownSince = Date.now();
        const opened = loads;
        const code = isConnected ? '' : `?pair=${await newCode()}`;
        await page.goto(`${url}/${mode}${code}`, { waitUntil: 'domcontentloaded' });
        if (isConnected) return;
        // Like a new screen: it connects with the code, and then loads itself again
        const deadline = Date.now() + 30000;
        while (!isConnected) {
            if (Date.now() > deadline) throw new Error(`${name} did not connect with its code`);
            await new Promise(resolve => setTimeout(resolve, 200));
            isConnected = await page
                .evaluate(
                    id =>
                        !location.search.includes('pair=') &&
                        localStorage.getItem('posterrama.device.id') === id,
                    deviceId
                )
                .catch(() => false);
        }
        loads = opened + 1;
    }

    /**
     * Look at the page. Fills the checks; gives what it showed
     * @param {number} [since] - Only a heartbeat after this moment counts
     */
    async function look(since) {
        if (page.isClosed()) throw new Error('the page is gone');
        const seen = await page.evaluate(() => {
            const w = /** @type {any} */ (window);
            const tiles = [...document.querySelectorAll('.wallart-poster-item img')];
            const list = Array.isArray(w.mediaQueue) ? w.mediaQueue : [];
            return {
                beatAt: w.__posterramaLastHeartbeatTime || 0,
                shown: tiles.length
                    ? tiles.map(tile => /** @type {HTMLImageElement} */ (tile).src).join()
                    : String(w.__posterramaCurrentMediaId || ''),
                keys: list.map(item => ({ key: item.key, posterUrl: item.posterUrl })),
                path: location.pathname,
            };
        });
        const now = Date.now();
        checks.note('heartbeat', seen.beatAt > (since || now - 45000), 'no recent heartbeat');
        const old = seen.keys.filter(isGone).length;
        checks.note(
            'titles',
            seen.keys.length > 0 && !old,
            old ? `${old} titles that are gone` : `no titles, on ${seen.path}`
        );
        if (seen.shown && seen.shown !== shown) {
            shown = seen.shown;
            shownSince = now;
        }
        checks.note('changing', !!shown && now - shownSince < FROZEN_MS, 'shows the same for long');
        const picture = await page.screenshot({ type: 'jpeg', quality: 80 });
        const share = await posterShare(picture);
        checks.note('poster', share > 0.1, `posters fill ${Math.round(share * 100)}% of the page`);
        return { share: Math.round(share * 100) / 100, picture };
    }

    /** Memory of the page, after cleaning up, so that only what is really in use counts */
    async function measure() {
        await session.send('HeapProfiler.collectGarbage');
        const { metrics } = await session.send('Performance.getMetrics');
        const value = wanted => metrics.find(metric => metric.name === wanted)?.value ?? null;
        return {
            heapMb: Math.round((value('JSHeapUsedSize') / 1024 / 1024) * 100) / 100,
            nodes: value('Nodes'),
            listeners: value('JSEventListeners'),
            documents: value('Documents'),
            loads,
            errors,
            replacements,
        };
    }

    await open();
    return {
        name,
        mode,
        checks,
        look,
        measure,
        isOn: () => true,
        deviceId: () => deviceId,
        setNetwork: on => page.setOfflineMode(!on),
        /**
         * After a crash: like somebody who starts the screen again
         * @param {import('puppeteer').Browser} current - Another one when Chrome itself stopped
         */
        async reopen(current) {
            await page.close().catch(() => {});
            if (current !== browser) {
                context = await current.createBrowserContext();
                isConnected = false;
            }
            browser = current;
            await open();
        },
    };
}

module.exports = { openDisplay, posterShare, startBrowser };
