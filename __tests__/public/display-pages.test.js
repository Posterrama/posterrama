/**
 * The three display pages: which browsers can read them, and what holds up the first picture
 */
const fs = require('fs');
const path = require('path');
const acorn = require('acorn');
const { JSDOM } = require('jsdom');
const pageWithout = require('../../test-support/pageWithout');

const publicDir = path.join(__dirname, '../../public');
const read = file => fs.readFileSync(path.join(publicDir, file), 'utf8');
const canRead = (code, ecmaVersion, module) => {
    try {
        acorn.parse(code, { ecmaVersion, sourceType: module ? 'module' : 'script' });
        return true;
    } catch (_) {
        return false;
    }
};

describe.each(['cinema', 'wallart', 'screensaver'])('%s.html', mode => {
    const html = read(`${mode}.html`);
    const { document } = new JSDOM(html).window;
    const inline = [...document.querySelectorAll('script:not([src])')];

    test('every script can be read by a browser of 2020', () => {
        inline.forEach(script =>
            expect(canRead(script.textContent, 2020, script.type === 'module')).toBe(true)
        );
        const files = [
            ...[...html.matchAll(/<script[^>]* src="([^"?]+)/g)].map(m => m[1]),
            ...[...html.matchAll(/from '([^'?]+)/g)].map(m => m[1]),
        ];
        // Asked for by cinema-display.js itself
        if (mode === 'cinema')
            files.push(
                'cinema/timeline-border.js',
                'cinema/intermission.js',
                'cinema/scenes.js',
                'cinema/designs.js',
                'screensaver/designs.js',
                'pictures.js'
            );
        expect(files.length).toBeGreaterThan(4);
        files.forEach(file => {
            const code = read(file.replace(/^\.?\//, ''));
            const module = /^(import|export) /m.test(code);
            expect([file, canRead(code, 2020, module)]).toEqual([file, true]);
        });
    });

    test('an older browser says what it needs', async () => {
        // Such a browser skips every script it cannot read
        const old = pageWithout(
            html,
            'script',
            ({ src, type, textContent }) =>
                src || type === 'module' || !textContent.trim() || !canRead(textContent, 2019)
        );
        const { window } = new JSDOM(old, { runScripts: 'dangerously' });
        await new Promise(resolve => window.addEventListener('load', resolve));
        expect(window.document.body.textContent).toContain('too old for Posterrama');
        expect(window.document.body.textContent).toContain('up-to-date browser');
        window.close();
    });

    test('nothing of another site holds up the page', () => {
        const others = [...document.querySelectorAll('link[rel="stylesheet"]')].filter(link =>
            /^https?:/.test(link.getAttribute('href'))
        );
        // The screensaver has its letters on our own server
        expect(others.length > 0).toBe(mode !== 'screensaver');
        // Only read when printing, until it has arrived
        others.forEach(link => {
            expect(link.media).toBe('print');
            expect(link.getAttribute('onload')).toContain("this.media='all'");
        });
        expect(document.querySelectorAll('script[src^="http"]')).toHaveLength(0);
    });
});

describe('as an app', () => {
    const manifest = JSON.parse(read('manifest.json'));

    test.each(['index', 'cinema', 'wallart', 'screensaver'])('%s can be installed', name => {
        const { document } = new JSDOM(read(`${name}.html`)).window;
        expect(document.querySelector('link[rel="manifest"]').getAttribute('href')).toBe(
            '/manifest.json'
        );
    });

    test('its shortcuts open a page, and ask nothing that nobody reads', () => {
        expect(manifest.shortcuts.map(one => one.url)).toEqual(['/', '/admin']);
    });
});
