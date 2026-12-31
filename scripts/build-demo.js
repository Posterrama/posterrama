#!/usr/bin/env node
/**
 * Builds the online demo: the real admin and displays from public/, in one static folder, with a
 * layer in the browser that answers from made-up data (scripts/demo). Needs no packages.
 *
 *   node scripts/build-demo.js [folder]      (website/demo without a folder)
 *
 * All addresses in the result are relative, so it works in any folder of any web server.
 */
const fs = require('fs');
const path = require('path');
const { CD_COVERS, GAMES, draw } = require('./demo/covers');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const { version } = require('../package.json');
const withFrontRow = require('./lib/frontRowForSale')();

const MODES = ['cinema', 'wallart', 'screensaver'];
/* What the admin and the displays use; not the login, the setup and the service worker */
const PARTS = [
    'admin-ui',
    ...MODES,
    'fonts',
    'help',
    'ui',
    'icons',
    'vendor',
    'app.css',
    'burn-in-prevention.js',
    'changes.css',
    'changes.js',
    'client-logger.js',
    'core.js',
    'debug-logger.js',
    'device-mgmt.js',
    'display-mode-init.js',
    'display-schedule.js',
    'entry.css',
    'entry.js',
    'error-handler.js',
    'favicon.ico',
    'lazy-loading.js',
    'mode-redirect.js',
    'no-media.js',
    'pictures.js',
    'screensaver-bootstrap.js',
    'style.css',
    'theme.js',
    'turn.js',
];
/* Pages that would be opened from a script */
const GO_TO = [
    ["'/admin/login'", "'./'"],
    ["'/admin#", "'./#"],
    ["'/no-media.html'", "'no-media.html'"],
    ["location.href = '/' + mode()", "location.href = mode() + '/'"],
];
const LINE = `<p class="demo-line"><b>This is a demo with made-up films.</b> <span>Nothing you change is saved or sent.</span> <a href="https://posterrama.app/">About Posterrama</a></p>`;
const NOT_FOR_SEARCH = '<meta name="robots" content="noindex" />';

const used = new Set();
const goTo = text =>
    GO_TO.reduce((all, [real, here]) => {
        if (all.includes(real)) used.add(real);
        return all.replaceAll(real, here);
    }, text);

/* What public/ and the server have for Front Row stays out until it is for sale: a part between
   “>>> Front Row” and “<<< Front Row”, and else every line that names it */
const FRONT_ROW = /front[ -]?row/i;
const MARKED = /^[ \t]*\/\/ >>> Front Row[^]*?\/\/ <<< Front Row.*\n/gm;
const withoutFrontRow = text =>
    withFrontRow || !FRONT_ROW.test(text)
        ? text
        : text
              .replace(MARKED, '')
              .split('\n')
              .filter(line => !FRONT_ROW.test(line))
              .join('\n');

// The help has a part of its own about it
const HELP_FRONT_ROW = /<section id="front-row"[^]*?<\/section>\s*/;

const read = file => fs.readFileSync(file, 'utf8');
const stamp = text =>
    text.replaceAll('{{ASSET_VERSION}}', version).replaceAll('{{APP_VERSION}}', version);

/** Addresses from the root become relative; those of fonts elsewhere go */
const page = html =>
    stamp(html)
        .replace(
            /<link\b[^>]*(?:fonts\.g|rel="(?:manifest|preconnect|dns-prefetch)")[^>]*>\s*/g,
            ''
        )
        .replace(/\b(href|src)="\/(?!\/)/g, '$1="');

const css = (text, depth) => text.replace(/url\((['"]?)\/(?!\/)/g, `url($1${'../'.repeat(depth)}`);

function copy(from, to, depth = 0) {
    if (fs.statSync(from).isDirectory()) {
        fs.mkdirSync(to, { recursive: true });
        for (const name of fs.readdirSync(from))
            if (!name.startsWith('.') && (withFrontRow || !FRONT_ROW.test(name)))
                copy(path.join(from, name), path.join(to, name), depth + 1);
        return;
    }
    const kind = path.extname(from);
    if (kind === '.css') return fs.writeFileSync(to, css(read(from), depth));
    if (kind === '.html' && !withFrontRow)
        return fs.writeFileSync(to, read(from).replace(HELP_FRONT_ROW, ''));
    if (kind !== '.js') return fs.copyFileSync(from, to);
    fs.writeFileSync(to, goTo(stamp(withoutFrontRow(read(from)))));
}

/* ---- The layer: one script from scripts/demo and the parts of the server that it uses ---- */

/* These have another one in the demo, see scripts/demo/server-parts.js */
const REPLACED = [
    'express',
    'crypto',
    'net',
    'lru-cache',
    'utils/logger.js',
    'utils/fileLocks.js',
    'utils/wsHub.js',
    'utils/own-posters.js',
    'middleware/rateLimiter.js',
    'lib/config-helpers.js',
    'lib/device-operations.js',
    'lib/playlist-cache.js',
];

/** The name of what a file requires: its place from the root, or that of a package */
function nameOf(wanted, from) {
    if (!wanted.startsWith('.')) return wanted;
    const file = require.resolve(path.resolve(path.dirname(path.join(ROOT, from)), wanted));
    return path.relative(ROOT, file).split(path.sep).join('/');
}

function bundle(entry) {
    const parts = new Map();
    const add = name => {
        if (parts.has(name)) return;
        parts.set(name, ''); // Files may require each other
        if (REPLACED.includes(name)) {
            add('scripts/demo/server-parts.js');
            const own = JSON.stringify(name);
            parts.set(name, `module.exports = require('scripts/demo/server-parts.js')[${own}];`);
            return;
        }
        if (!/^[\w-]+\//.test(name) && !name.endsWith('.json'))
            throw new Error(
                `The demo needs “${name}”, which only a server has: add it to REPLACED`
            );
        let source = read(path.join(ROOT, name));
        if (name.endsWith('.json')) source = `module.exports = ${source.trim()};`;
        source = withoutFrontRow(source)
            .replace(/^export const (\w+) =/gm, 'const $1 = exports.$1 =')
            .replace(/\brequire\((\/\*.*?\*\/ )?\(?'([^']+)'\)?\)/g, (_all, _type, wanted) => {
                const found = nameOf(wanted, name);
                add(found);
                return `require('${found}')`;
            });
        parts.set(name, source);
    };
    add(entry);
    // The parts of the server must not think that they are on a page
    const wrap = ([name, source]) => {
        const isServer = !name.startsWith('scripts/demo/');
        const known = `module, exports, require, process, global${isServer ? ', window, document' : ''}`;
        return `${JSON.stringify(name)}: function (${known}) {\n${source}\n}`;
    };
    return stamp(`// Posterrama ${version}, the online demo. Made by scripts/build-demo.js.
(function () {
const parts = {
${[...parts].map(wrap).join(',\n')}
};
const ready = {};
function require(name) {
    if (!ready[name]) {
        const module = (ready[name] = { exports: {} });
        parts[name](module, module.exports, require, { env: {} }, window);
    }
    return ready[name].exports;
}
require(${JSON.stringify(entry)});
})();
`);
}

/* ---- Everything together ---- */

function sizeOf(at) {
    if (!fs.statSync(at).isDirectory()) return fs.statSync(at).size;
    return fs.readdirSync(at).reduce((sum, name) => sum + sizeOf(path.join(at, name)), 0);
}

/**
 * @param {string} to - The folder. What this script made there before goes first.
 * @returns {number} The size in bytes
 */
function build(to) {
    if (fs.existsSync(to) && fs.readdirSync(to).length && !fs.existsSync(path.join(to, 'demo.js')))
        throw new Error(`${to} is not empty, and not an earlier demo`);
    fs.rmSync(to, { recursive: true, force: true });
    fs.mkdirSync(to, { recursive: true });
    const write = (name, text) => {
        fs.mkdirSync(path.dirname(path.join(to, name)), { recursive: true });
        fs.writeFileSync(path.join(to, name), text);
    };

    for (const name of PARTS) copy(path.join(PUBLIC, name), path.join(to, name));
    const own = path.join(__dirname, 'demo');
    for (const name of ['demo.css', 'qr.svg'])
        fs.copyFileSync(path.join(own, name), path.join(to, name));

    // The large ones are for the website itself
    const posters = path.join(ROOT, 'website', 'posters');
    fs.mkdirSync(path.join(to, 'posters'));
    for (const name of fs.readdirSync(posters))
        if (!name.endsWith('-l.webp'))
            fs.copyFileSync(path.join(posters, name), path.join(to, 'posters', name));
    for (const cover of [...CD_COVERS, ...GAMES]) write(`covers/${cover.file}`, draw(cover));

    write('demo.js', bundle('scripts/demo/layer.js'));
    const layer = `<script src="demo.js?v=${version}"></script>`;
    const put = (html, before, what) => {
        if (!before.test(html)) throw new Error(`No place in the page for ${what.slice(0, 40)}`);
        return html.replace(before, found => found + what);
    };
    const first = /<meta charset="UTF-8" \/>/;
    let admin = put(page(read(path.join(PUBLIC, 'admin.html'))), first, NOT_FOR_SEARCH + layer);
    admin = put(admin, /admin-ui\/admin\.css[^>]*>/, '<link rel="stylesheet" href="demo.css" />');
    write('index.html', put(admin, /<body[^>]*>/, LINE));
    for (const mode of MODES)
        write(
            `${mode}/index.html`,
            put(
                page(read(path.join(PUBLIC, `${mode}.html`))),
                first,
                `<base href="../" />${NOT_FOR_SEARCH}${layer}`
            )
        );
    write(
        'no-media.html',
        put(page(read(path.join(PUBLIC, 'no-media.html'))), first, NOT_FOR_SEARCH + layer)
    );
    // Otherwise a page would leave the demo without anybody noticing here
    for (const [real] of GO_TO)
        if (!used.has(real)) throw new Error(`Nothing goes to ${real} any more: look at GO_TO`);
    return sizeOf(to);
}

if (require.main === module) {
    const to = path.resolve(process.argv[2] || path.join(ROOT, 'website', 'demo'));
    try {
        console.log(`Demo of ${version}: ${(build(to) / 1e6).toFixed(1)} MB in ${to}`);
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}

module.exports = { build };
