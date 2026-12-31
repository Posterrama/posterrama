/** @jest-environment node */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

describe('public/ui/auto-loader.js', () => {
    const filePath = path.join(__dirname, '../../public/ui/auto-loader.js');

    function loadModuleIntoContext({ window, document }) {
        const src = fs.readFileSync(filePath, 'utf8');

        const context = {
            window,
            document,
            MutationObserver: window.MutationObserver,
            Event: window.Event,
            URL,
            // Timers (Jest fake timers patch these globals)
            setTimeout,
            clearTimeout,
            setInterval,
            clearInterval,
        };

        vm.createContext(context);

        // Prefer true ESM evaluation when available
        if (typeof vm.SourceTextModule === 'function') {
            const mod = new vm.SourceTextModule(src, {
                context,
                identifier: 'public/ui/auto-loader.js',
            });

            // No imports in this module currently, but keep a linker for safety.
            return mod
                .link(() => {
                    throw new Error('auto-loader.js should not import modules in tests');
                })
                .then(() => mod.evaluate())
                .then(() => mod.namespace);
        }

        // Fallback: strip `export` keyword (keeps behavior testable)
        const rewritten =
            src.replace(/\bexport\s+function\s+initAutoLoader\s*\(/, 'function initAutoLoader(') +
            '\nwindow.__autoLoaderTestExports = { initAutoLoader };\n';

        vm.runInContext(rewritten, context, { filename: 'public/ui/auto-loader.js' });
        return Promise.resolve(context.window.__autoLoaderTestExports);
    }

    // jsdom loads no pictures: this one arrives when the returned function is called
    function sizeOf(img) {
        const state = { complete: false, naturalWidth: 0 };
        for (const name of Object.keys(state))
            Object.defineProperty(img, name, { get: () => state[name] });
        return () => {
            Object.assign(state, { complete: true, naturalWidth: 400 });
            img.dispatchEvent(new img.ownerDocument.defaultView.Event('load'));
        };
    }

    test('does nothing when no data-mode is set', async () => {
        jest.useFakeTimers();

        const dom = new JSDOM(`<!doctype html><html><head></head><body></body></html>`, {
            url: 'https://example.test/',
            pretendToBeVisual: true,
        });

        const exportsNs = await loadModuleIntoContext({
            window: dom.window,
            document: dom.window.document,
        });

        expect(typeof exportsNs.initAutoLoader).toBe('function');

        exportsNs.initAutoLoader({ timeoutMs: 200 });

        // No mode => should not inject loader
        expect(dom.window.document.getElementById('posterrama-loader')).toBeNull();

        jest.runOnlyPendingTimers();
        expect(dom.window.document.getElementById('posterrama-loader')).toBeNull();
    });

    test('shows loader in screensaver mode and hides on content-ready event', async () => {
        jest.useFakeTimers();

        const dom = new JSDOM(
            `<!doctype html><html><head></head><body data-mode="screensaver"><div id="poster"></div></body></html>`,
            {
                url: 'https://example.test/screensaver',
                pretendToBeVisual: true,
            }
        );

        const exportsNs = await loadModuleIntoContext({
            window: dom.window,
            document: dom.window.document,
        });

        exportsNs.initAutoLoader({ timeoutMs: 2000, modes: ['screensaver'] });

        const loader = dom.window.document.getElementById('posterrama-loader');
        expect(loader).not.toBeNull();
        expect(loader.classList.contains('is-active')).toBe(true);

        dom.window.dispatchEvent(new dom.window.Event('posterrama:content-ready'));

        // It fades away first
        jest.advanceTimersByTime(800);

        expect(dom.window.document.getElementById('posterrama-loader')).toBeNull();
    });

    test('wallart mode: gradient backgrounds do not count as ready', async () => {
        jest.useFakeTimers();

        const dom = new JSDOM(
            `<!doctype html><html><head></head><body data-mode="wallart">
              <div id="layer-a" style="background-image: linear-gradient(135deg, #111, #222);"></div>
              <div id="layer-b" style="background-image: linear-gradient(135deg, #111, #222);"></div>
              <div id="poster-a"></div>
              <div id="poster-b"></div>
              <div id="poster"></div>
            </body></html>`,
            {
                url: 'https://example.test/wallart',
                pretendToBeVisual: true,
            }
        );

        const exportsNs = await loadModuleIntoContext({
            window: dom.window,
            document: dom.window.document,
        });

        exportsNs.initAutoLoader({
            timeoutMs: 2000,
            modes: ['wallart'],
            enableBusyDetector: false,
        });

        const loader = dom.window.document.getElementById('posterrama-loader');
        expect(loader).not.toBeNull();
        expect(loader.classList.contains('is-active')).toBe(true);
    });

    test('wallart mode: hides loader when the first picture on the wall has loaded', async () => {
        jest.useFakeTimers();

        const dom = new JSDOM(
            `<!doctype html><html><head></head><body data-mode="wallart">
              <div id="layer-a"></div>
              <div id="layer-b"></div>
              <div id="wallart-grid"></div>
            </body></html>`,
            {
                url: 'https://example.test/wallart',
                pretendToBeVisual: true,
            }
        );

        const exportsNs = await loadModuleIntoContext({
            window: dom.window,
            document: dom.window.document,
        });

        exportsNs.initAutoLoader({
            timeoutMs: 2000,
            modes: ['wallart'],
            enableBusyDetector: false,
        });

        // Loader starts visible
        expect(dom.window.document.getElementById('posterrama-loader')).not.toBeNull();

        // Simulate first wallart tile render
        const grid = dom.window.document.getElementById('wallart-grid');
        const tile = dom.window.document.createElement('div');
        tile.className = 'wallart-poster-item';
        const img = dom.window.document.createElement('img');
        const loaded = sizeOf(img);
        img.setAttribute('src', '/image/test.jpg');
        tile.appendChild(img);
        grid.appendChild(tile);
        dom.window.dispatchEvent(new dom.window.Event('posterrama:content-ready'));

        // Polling runs every 750ms; removal is delayed ~220ms
        jest.advanceTimersByTime(1100);
        expect(dom.window.document.getElementById('posterrama-loader')).not.toBeNull();

        loaded();
        jest.advanceTimersByTime(800);
        expect(dom.window.document.getElementById('posterrama-loader')).toBeNull();
    });

    test('cinema mode: hides loader when the poster has loaded, not when it is asked for', async () => {
        jest.useFakeTimers();
        const { window } = new JSDOM(
            '<!doctype html><body data-mode="cinema"><div id="poster"></div></body>',
            { url: 'https://example.test/cinema', pretendToBeVisual: true }
        );
        const asked = [];
        const create = window.document.createElement.bind(window.document);
        window.document.createElement = name => {
            const element = create(name);
            if (name === 'img') asked.push({ element, loaded: sizeOf(element) });
            return element;
        };
        const { initAutoLoader } = await loadModuleIntoContext({
            window,
            document: window.document,
        });
        initAutoLoader({ enableBusyDetector: false });
        const poster = window.document.getElementById('poster');
        poster.style.backgroundImage = 'url("/image?path=1&width=400")';
        jest.advanceTimersByTime(3000);
        expect(window.document.getElementById('posterrama-loader')).not.toBeNull();
        expect(asked).toHaveLength(1);
        expect(asked[0].element.getAttribute('src')).toBe('/image?path=1&width=400');

        asked[0].loaded();
        jest.advanceTimersByTime(800);
        expect(window.document.getElementById('posterrama-loader')).toBeNull();
    });

    test('wallart mode: a design says itself when there is something to see', async () => {
        jest.useFakeTimers();
        const { window } = new JSDOM(
            '<!doctype html><body data-mode="wallart"><div id="wallart-grid"><div class="wall-design"><canvas></canvas></div></div></body>',
            { url: 'https://example.test/wallart', pretendToBeVisual: true }
        );
        const { initAutoLoader } = await loadModuleIntoContext({
            window,
            document: window.document,
        });
        initAutoLoader({ enableBusyDetector: false });
        const loader = () => window.document.getElementById('posterrama-loader');
        // A drawn wall has no pictures. Never black: the sign stays, however long it takes.
        jest.advanceTimersByTime(60000);
        expect(loader()).not.toBeNull();
        window.document.querySelector('.wall-design').classList.add('is-in');
        jest.advanceTimersByTime(1000);
        expect(loader()).toBeNull();
    });

    test('wallart mode: hides loader when the preview says that nothing fits', async () => {
        jest.useFakeTimers();
        const { window } = new JSDOM(
            '<!doctype html><body data-mode="wallart"><div id="wallart-grid"></div></body>',
            { url: 'https://example.test/wallart?preview=1', pretendToBeVisual: true }
        );
        const { initAutoLoader } = await loadModuleIntoContext({
            window,
            document: window.document,
        });
        initAutoLoader({ enableBusyDetector: false });
        jest.advanceTimersByTime(3000);
        expect(window.document.getElementById('posterrama-loader')).not.toBeNull();
        const line = window.document.createElement('div');
        line.id = 'wallart-empty';
        window.document.body.appendChild(line);
        jest.advanceTimersByTime(1600);
        expect(window.document.getElementById('posterrama-loader')).toBeNull();
    });
});
