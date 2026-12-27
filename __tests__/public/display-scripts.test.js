/**
 * Small display scripts: debug logger, burn-in prevention, service worker and static pages
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const read = file => fs.readFileSync(path.join(__dirname, '../../public', file), 'utf8');

function page(html = '', url = 'https://example.test/') {
    const dom = new JSDOM(`<!DOCTYPE html><body>${html}</body>`, {
        runScripts: 'outside-only',
        url,
    });
    dom.window.console = { log() {}, debug() {}, warn() {}, error() {}, table() {} };
    return dom.window;
}

describe('debug logger', () => {
    test('stores nothing unless debugging is on', () => {
        const win = page();
        win.eval(read('debug-logger.js'));
        win.debugLog('A');
        expect(win.debugLogView()).toHaveLength(0);

        win.enableDebug();
        win.debugLog('B');
        expect(win.debugLogView().map(l => l.message)).toEqual(['B']);

        win.disableDebug();
        win.debugLog('C');
        expect(win.debugLogView()).toHaveLength(1);
    });
});

describe('error page', () => {
    test('shows the message as text, never as HTML', () => {
        const message = '100% <img src=x onerror=alert(1)>';
        const win = page(
            '<div id="error-message"></div>',
            `https://example.test/error.html?error=${encodeURIComponent(message)}`
        );
        win.eval(/<script>([\s\S]*?)<\/script>/.exec(read('error.html'))[1]);
        const el = win.document.getElementById('error-message');
        expect(el.textContent).toBe(message);
        expect(el.children).toHaveLength(0);
    });
});

describe('burn-in prevention', () => {
    afterEach(() => jest.useRealTimers());

    test('moves the clock but leaves a hidden logo hidden', () => {
        jest.useFakeTimers();
        const win = page(
            '<div id="time-widget"></div><img id="clearlogo" style="opacity: 0; transform: scale(2)">'
        );
        ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'].forEach(name => {
            win[name] = (...args) => global[name](...args);
        });
        win.eval(read('burn-in-prevention.js'));
        const api = win.PosterramaBurnInPrevention || win.BurnInPrevention;
        api.init({
            enabled: true,
            elementCycling: { enabled: true, intervalMs: 60000, fadeMs: 500 },
        });
        jest.advanceTimersByTime(62000);
        const logo = win.document.getElementById('clearlogo');
        expect(win.document.getElementById('time-widget').style.transform).toMatch(/^translate\(/);
        expect(logo.style.opacity).toBe('0');
        expect(logo.style.transform).toMatch(/^translate\(.*scale\(2\)$/);
        api.destroy();
    });
});

describe('service worker', () => {
    const source = read('sw.js');
    const isDisplayPage = new Function(
        `${/function isDisplayPage[\s\S]*?\n}/.exec(source)[0]}; return isDisplayPage;`
    )();

    test('only caches the pages a display shows', () => {
        ['/', '/cinema', '/cinema.html', '/wallart', '/screensaver.html'].forEach(p =>
            expect(isDisplayPage(p)).toBe(true)
        );
        ['/admin', '/admin.html', '/admin/login', '/login.html', '/logs.html'].forEach(p =>
            expect(isDisplayPage(p)).toBe(false)
        );
    });
});
