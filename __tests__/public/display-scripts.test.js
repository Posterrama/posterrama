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
        const own = new JSDOM(read('error.html')).window.document;
        const win = page(
            '<p id="message"></p>',
            `https://example.test/error.html?error=${encodeURIComponent(message)}`
        );
        win.eval([...own.querySelectorAll('body script:not([src])')].pop().textContent);
        const el = win.document.getElementById('message');
        expect(el.textContent).toBe(message);
        expect(el.children).toHaveLength(0);
    });
});

describe('burn-in prevention', () => {
    afterEach(() => jest.useRealTimers());

    // As the server delivers it: missing settings are filled in with the schema defaults
    const { burnInPrevention: schema } = JSON.parse(
        fs.readFileSync(path.join(__dirname, '../../config.schema.json'), 'utf8')
    ).properties;
    const defaults = section =>
        Object.fromEntries(
            Object.entries(schema.properties[section].properties).map(([k, v]) => [k, v.default])
        );
    const delivered = patch => ({
        enabled: true,
        pixelShift: { ...defaults('pixelShift'), ...patch.pixelShift },
        elementCycling: defaults('elementCycling'),
        screenRefresh: defaults('screenRefresh'),
        level: patch.level,
    });

    test.each([
        ['subtle', undefined, 1, 300000],
        ['moderate', undefined, 2, 180000],
        ['aggressive', undefined, 3, 60000],
        ['subtle', { amount: 8, intervalMs: 15000 }, 8, 15000],
    ])('level %s with %j shifts %ipx every %ims', (level, pixelShift, amount, interval) => {
        const win = page();
        const timers = [];
        win.setInterval = (fn, ms) => timers.push([fn.name, ms]);
        win.Math.random = () => 1;
        win.eval(read('burn-in-prevention.js'));
        win.PosterramaBurnInPrevention.init(delivered({ level, pixelShift }));
        expect(win.document.documentElement.style.transform).toContain(`${amount}.00px`);
        expect(timers).toContainEqual(['applyPixelShift', interval]);

        win.PosterramaBurnInPrevention.init({ enabled: false });
        expect(win.document.documentElement.style.transform).toBe('');
    });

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
test('files that are loaded later have the same address every time', () => {
    const win = page('<script src="/wall/core.js?v=4.2-abc"></script>');
    win.eval(read('core.js'));
    const load = async () => {
        await win.PosterramaCore.initBurnInPrevention({ burnInPrevention: { enabled: true } });
        win.__promoBoxInjected = false;
        win.PosterramaCore.loadPromoOverlay({ promoBoxEnabled: true });
    };
    return load()
        .then(load)
        .then(() => {
            const added = [...win.document.querySelectorAll('script, link')]
                .map(el => el.getAttribute('src') || el.getAttribute('href'))
                .filter(address => /burn-in|promo/.test(address));
            // Or the browser keeps another copy for offline of each load
            expect(added).toHaveLength(6);
            expect([...new Set(added)].sort()).toEqual([
                '/burn-in-prevention.js?v=4.2-abc',
                '/promo/promo-box-overlay.js?v=4.2-abc',
                '/promo/promo-box.css?v=4.2-abc',
            ]);
        });
});

