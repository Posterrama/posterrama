const fs = require('fs');
const os = require('os');
const path = require('path');
const { build } = require('../../scripts/build-website');

const WEBSITE = path.join(__dirname, '../../website');
let dir;
beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-website-'));
    const files = {
        'index.html':
            '<head><link href="style.css?v=3" /></head><img src="img/a.webp"><a href="tv/">TV</a><img src="https://posterrama.app/img/a.webp"><img src="img/gone.webp">',
        'tv/privacy/index.html': '<head><script src="../../main.js"></script></head>',
        'style.css': "p { background: url('img/a.webp') }",
        'main.js':
            "import { a } from './part.js?v=2'; import('./part.js'); const b = `img/${a}.webp`;",
        'part.js': 'export const a = 1;',
        'img/a.webp': 'picture',
        'fresh.js': '// looks',
        'demo/index.html': '<head></head><script src="demo.js?v=5.0.0"></script>',
        'demo/demo.js': '',
    };
    for (const [name, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), text);
    }
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const read = name => fs.readFileSync(path.join(dir, name), 'utf8');
const markOf = (name, file) =>
    read(name).match(new RegExp(`${file.replace('.', '\\.')}\\?v=(\\w{8})`))?.[1];

test('every file that is asked for gets a mark of what is in it', () => {
    build(dir);
    const page = read('index.html');
    expect(page).toMatch(/href="style\.css\?v=\w{8}"/);
    expect(page).toMatch(/<img src="img\/a\.webp\?v=\w{8}">/);
    // The same file has one address everywhere, or it would be fetched twice
    expect(markOf('style.css', 'img/a.webp')).toBe(markOf('index.html', 'img/a.webp'));
    expect(read('main.js').match(/part\.js\?v=\w{8}/g)).toHaveLength(2);
    expect(read('tv/privacy/index.html')).toMatch(/src="\.\.\/\.\.\/main\.js\?v=\w{8}"/);
});

test('what is not here, and what has its own marks, stays as it was', () => {
    build(dir);
    expect(read('index.html')).toContain('<a href="tv/">');
    expect(read('index.html')).toContain('"https://posterrama.app/img/a.webp"');
    expect(read('index.html')).toContain('"img/gone.webp"');
    expect(read('demo/index.html')).toContain('"demo.js?v=5.0.0"');
});

test('a change deep down changes every address above it, and the version', () => {
    fs.cpSync(dir, `${dir}-2`, { recursive: true });
    const before = build(dir);
    const marks = [markOf('tv/privacy/index.html', 'main.js'), markOf('index.html', 'style.css')];
    fs.rmSync(dir, { recursive: true });
    fs.renameSync(`${dir}-2`, dir);
    fs.writeFileSync(path.join(dir, 'part.js'), 'export const a = 2;');
    const after = build(dir);
    expect(after).not.toBe(before);
    expect(markOf('tv/privacy/index.html', 'main.js')).not.toBe(marks[0]);
    expect(markOf('index.html', 'style.css')).toBe(marks[1]);
    expect(JSON.parse(read('version.json'))).toEqual({ version: after });
    for (const page of ['index.html', 'tv/privacy/index.html', 'demo/index.html'])
        expect(read(page)).toContain(`data-version="${after}"`);
});

test('the same website always gets the same version', () => {
    fs.cpSync(dir, `${dir}-2`, { recursive: true });
    expect(build(dir)).toBe(build(`${dir}-2`));
    fs.rmSync(`${dir}-2`, { recursive: true });
});

test('the real website: every style, script and picture of a page has a mark', () => {
    const site = path.join(dir, 'real');
    fs.cpSync(WEBSITE, site, { recursive: true });
    build(site);
    const pages = fs
        .readdirSync(site, { recursive: true })
        .map(String)
        .filter(one => one.endsWith('.html'));
    expect(pages.length).toBeGreaterThan(8);
    for (const page of pages) {
        const text = fs.readFileSync(path.join(site, page), 'utf8');
        const own = [
            ...text.matchAll(
                /\b(?:src|href|poster)="((?!https?:|data:)[^"]+\.(?:css|js|webp|jpg|png|svg|mp4|woff2)(?:\?[^"]*)?)"/g
            ),
        ];
        const without = own.map(one => one[1]).filter(one => !/\?v=\w{8}$/.test(one));
        expect({ page, without }).toEqual({ page, without: [] });
    }
});
