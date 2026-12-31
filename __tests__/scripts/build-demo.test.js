const fs = require('fs');
const os = require('os');
const path = require('path');
const { JSDOM } = require('jsdom');
const { build } = require('../../scripts/build-demo');

const ROOT = path.join(__dirname, '../..');
let dir;
let folder;
const filesIn = at =>
    fs
        .readdirSync(at, { withFileTypes: true })
        .flatMap(one =>
            one.isDirectory() ? filesIn(path.join(at, one.name)) : path.join(at, one.name)
        );
const withEnd = (end, at = folder) => filesIn(at).filter(file => file.endsWith(end));
const read = file => fs.readFileSync(file, 'utf8');
// The text of the help is no page of its own: help.js makes pages of it, see help.test.js
const isText = file => path.relative(folder, file) === path.join('help', 'help.html');

beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-demo-'));
    folder = path.join(dir, 'demo');
    build(folder);
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Every address in the scripts that a server answers, with x for each part that differs */
function addressesIn(files) {
    const found = new Map();
    for (const file of files) {
        const text = read(file).replace(/\$\{api\([^}]*\)\}/g, '/api/devices/x');
        for (const [, address] of text.matchAll(/['"`](\/(?:api\/|get-|health\b)[^'"`\s]*)/g)) {
            const plain = address
                .replace(/\$\{[^}]*\}?/g, 'x')
                .replace(/[?#].*$/, '')
                .replace(/\/$/, '');
            found.set(plain, path.basename(file));
        }
    }
    return found;
}

describe('the online demo', () => {
    test('only has addresses that stay in its own folder', () => {
        for (const file of withEnd('.html')) {
            const { document } = new JSDOM(read(file)).window;
            for (const node of document.querySelectorAll('[href], [src]')) {
                const address = node.getAttribute('href') || node.getAttribute('src');
                if (node.tagName !== 'A') expect(address).not.toMatch(/^(\/|\w+:)/);
            }
            if (!isText(file))
                expect(document.querySelector('meta[name=robots]').content).toBe('noindex');
        }
        for (const file of withEnd('.css')) expect(read(file)).not.toMatch(/url\(['"]?\//);
        for (const file of [...withEnd('.html'), ...withEnd('.js')])
            expect(read(file)).not.toMatch(/\{\{(ASSET|APP)_VERSION\}\}/);
    });

    test('has every file that its pages and styles name', () => {
        const missing = [];
        for (const file of [...withEnd('.html'), ...withEnd('.css')]) {
            const isPage = file.endsWith('.html');
            const at = isPage && !isText(file) ? folder : path.dirname(file);
            const names = isPage
                ? read(file).matchAll(/<(?!a\b)[^>]*\b(?:href|src)="([^"#:]+)"/g)
                : read(file).matchAll(/url\(['"]?(?!data:|%23)([^'")#]+)/g);
            for (const [, name] of names)
                if (!fs.existsSync(path.join(at, name.split('?')[0])))
                    missing.push(`${path.relative(folder, file)}: ${name}`);
        }
        expect(missing).toEqual([]);
    });

    test('has an answer for every address that the admin and the displays use', () => {
        const page = new JSDOM('<!doctype html><script src="demo.js"></script>', {
            url: 'https://demo.example/demo/',
            runScripts: 'outside-only',
            beforeParse: window => {
                window.fetch = () => {};
                window.structuredClone = structuredClone;
            },
        });
        const { window } = page;
        Object.defineProperty(window.document, 'currentScript', {
            value: { src: 'https://demo.example/demo/demo.js' },
        });
        window.eval(read(path.join(folder, 'demo.js')));
        const demo = window.posterramaDemo;

        const publicFiles = path.join(ROOT, 'public');
        const addresses = addressesIn([
            ...withEnd('.js', path.join(publicFiles, 'admin-ui')).filter(
                // What the demo leaves out needs no answers
                file => fs.existsSync(path.join(folder, path.relative(publicFiles, file)))
            ),
            ...['cinema', 'wallart', 'screensaver'].flatMap(mode => [
                ...withEnd('.js', path.join(publicFiles, mode)),
                path.join(publicFiles, `${mode}.html`),
            ]),
            ...['core.js', 'device-mgmt.js', 'mode-redirect.js', 'screensaver-bootstrap.js'].map(
                name => path.join(publicFiles, name)
            ),
        ]);
        // Enough to know that they are found at all
        expect(addresses.size).toBeGreaterThan(80);
        // Only the address of a picture, a file to keep or a stream: see layer.js
        const others =
            /^\/api\/(qr|local\/download(-all)?|admin\/logs\/(download|stream)|admin\/events)$/;
        const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
        const isKnown = address =>
            methods.some(method => demo.find(method, address)) ||
            // “/api/film-night/${what}”: at least one of them
            (address.endsWith('/x') &&
                Object.keys(demo.routes).some(one => one.includes(` ${address.slice(0, -1)}`)));
        const without = [...addresses].filter(
            ([address]) => !others.test(address) && !isKnown(address)
        );
        expect(without).toEqual([]);
        expect(demo.find('GET', '/api/does-not-exist')).toBeNull();
        window.close();
    });

    test('is published again when one of its files changes', () => {
        const workflow = read(path.join(ROOT, '.github/workflows/website.yml'));
        const paths = [...workflow.matchAll(/^ +- '([^']+)'$/gm)].map(([, one]) => one);
        const files = [...read(path.join(folder, 'demo.js')).matchAll(/^"([^"]+)": function/gm)]
            .map(([, name]) => name)
            .filter(name => fs.existsSync(path.join(ROOT, name)))
            // These have a stand-in
            .filter(name => !read(path.join(folder, 'demo.js')).includes(`)["${name}"];`));
        expect(files).toContain('lib/film-night.js');
        for (const file of files)
            expect([file, paths.some(one => path.matchesGlob(file, one))]).toEqual([file, true]);
    });

    test('does not touch a folder with something else in it', () => {
        const other = path.join(dir, 'other');
        fs.mkdirSync(other);
        fs.writeFileSync(path.join(other, 'letter.txt'), 'Keep me');
        expect(() => build(other)).toThrow('is not empty');
        expect(read(path.join(other, 'letter.txt'))).toBe('Keep me');
        // An earlier demo is replaced
        fs.writeFileSync(path.join(folder, 'old.js'), '');
        build(folder);
        expect(fs.existsSync(path.join(folder, 'old.js'))).toBe(false);
    });
});
