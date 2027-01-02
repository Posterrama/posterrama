#!/usr/bin/env node
/**
 * Makes the website ready to publish, so that nobody sees an old version after an update. Needs no packages.
 *
 *   node scripts/build-website.js <folder>      (changes the files in that folder)
 *
 * - Every file that a page, a style or a script asks for gets a mark of what is in it: style.css?v=1a2b3c4d.
 *   Another picture or style has another address, and one that stayed the same is not fetched again.
 * - Every page gets fresh.js, which looks in version.json whether the website changed since.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ENDS = 'css|js|mjs|webp|jpg|jpeg|png|svg|ico|mp4|woff2|pdf|json';
// These come from the program itself, with the version of Posterrama behind their files
const OWN_MARKS = ['demo', 'help'];
const FILE = `(?:/|(?:\\.{1,2}/)+)?[\\w@%-][\\w@%./-]*\\.(?:${ENDS})`;
const IN_PAGE = new RegExp(`(?<=["'(,=]\\s*)(${FILE})(?:\\?v=[\\w.]+)?(?=["')\\s])`, 'g');
const IN_SCRIPT = new RegExp(
    `((?:\\bfrom\\s*|\\bimport\\s*\\(?\\s*|new URL\\(\\s*)["'])(${FILE})(?:\\?v=[\\w.]+)?(?=["'])`,
    'g'
);

const hash = content => crypto.createHash('sha256').update(content).digest('hex').slice(0, 8);

const filesIn = folder =>
    fs
        .readdirSync(folder, { withFileTypes: true })
        .flatMap(one =>
            one.isDirectory() ? filesIn(path.join(folder, one.name)) : path.join(folder, one.name)
        );

function build(folder) {
    const root = path.resolve(folder);
    const files = filesIn(root).sort();
    const isOurs = file => !OWN_MARKS.includes(path.relative(root, file).split(path.sep)[0]);
    const done = new Map();

    /** The mark of a file. What it asks for itself counts too: that changes its address in there */
    function mark(file) {
        if (done.has(file)) return done.get(file);
        // Two files that ask for each other: the first one goes by what it was
        done.set(file, hash(fs.readFileSync(file)));
        if (/\.(html|css|js)$/.test(file) && isOurs(file)) {
            const text = fs.readFileSync(file, 'utf8');
            const marked = address => {
                const from = address.startsWith('/') ? root : path.dirname(file);
                const other = path.join(from, decodeURIComponent(address));
                const isThere = other.startsWith(root + path.sep) && fs.existsSync(other);
                return isThere && other !== file ? `${address}?v=${mark(other)}` : null;
            };
            const changed = file.endsWith('.js')
                ? text.replace(IN_SCRIPT, (all, start, address) => {
                      const to = marked(address);
                      return to ? start + to : all;
                  })
                : text.replace(IN_PAGE, (all, address) => marked(address) || all);
            if (changed !== text) fs.writeFileSync(file, changed);
            done.set(file, hash(changed));
        }
        return done.get(file);
    }

    const version = hash(
        files.map(file => `${path.relative(root, file)} ${mark(file)}`).join('\n')
    );
    const line = `<script src="/fresh.js?v=${mark(path.join(root, 'fresh.js'))}" data-version="${version}" defer></script>\n`;
    for (const file of files.filter(one => one.endsWith('.html'))) {
        const text = fs.readFileSync(file, 'utf8');
        if (text.includes('</head>'))
            fs.writeFileSync(
                file,
                text.replace('</head>', () => `${line}</head>`)
            );
    }
    fs.writeFileSync(path.join(root, 'version.json'), `${JSON.stringify({ version })}\n`);
    return version;
}

module.exports = { build };

if (require.main === module) {
    const [folder] = process.argv.slice(2);
    if (!folder) {
        console.error('Which folder? node scripts/build-website.js <folder>');
        process.exit(1);
    }
    console.log(`The website is version ${build(folder)}`);
}
