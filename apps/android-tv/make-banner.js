/**
 * Draws the picture that a TV shows for the app: node apps/android-tv/make-banner.js
 * Only needed again when the sign or the name of Posterrama changes.
 */
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');

const root = path.join(__dirname, '..', '..');
const inline = (file, type) =>
    `data:${type};base64,${fs.readFileSync(path.join(root, 'public', file)).toString('base64')}`;
const page = `<style>
@font-face { font-family: G; src: url(${inline('fonts/league-gothic.woff2', 'font/woff2')}) }
body { margin: 0; width: 320px; height: 180px; background: #0c0a09; color: #f5eee1;
    display: flex; align-items: center; justify-content: center; gap: 18px }
img { width: 84px }
b { font: 400 60px/1 G }
</style><img src="${inline('icons/posterrama-icon.svg', 'image/svg+xml')}"><b>Posterrama</b>`;

(async () => {
    const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH });
    const tab = await browser.newPage();
    for (const { folder, scale } of [
        { folder: 'drawable-xhdpi', scale: 1 },
        { folder: 'drawable-xxxhdpi', scale: 2 },
    ]) {
        await tab.setViewport({ width: 320, height: 180, deviceScaleFactor: scale });
        await tab.setContent(page);
        await tab.evaluate(() => document.fonts.ready);
        const file = path.join(__dirname, 'app/src/main/res', folder, 'banner.png');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        await tab.screenshot({ path: /** @type {any} */ (file) });
    }
    await browser.close();
})();
