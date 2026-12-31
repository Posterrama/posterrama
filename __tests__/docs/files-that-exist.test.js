/**
 * The documents, the example settings and package.json must not point to things that are not there.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const exists = file => fs.existsSync(path.join(ROOT, file));
const { scripts } = require('../../package.json');

function filesIn(folder, ending) {
    return fs.readdirSync(path.join(ROOT, folder), { withFileTypes: true }).flatMap(entry => {
        const file = path.join(folder, entry.name);
        if (entry.isDirectory()) return filesIn(file, ending);
        return entry.name.endsWith(ending) ? [file] : [];
    });
}

test('package scripts only use files and scripts that exist', () => {
    const missing = Object.entries(scripts).flatMap(([name, command]) =>
        [
            // private/ is the maintainer's own folder, which is not in the repository
            ...(command.match(/[\w./-]+\.(?:js|sh)\b/g) || []).filter(
                file => !file.startsWith('private/') && !exists(file)
            ),
            ...[...command.matchAll(/npm run ([\w:-]+)/g)]
                .map(match => match[1])
                .filter(other => !scripts[other]),
        ].map(what => `${name}: ${what}`)
    );
    expect(missing).toEqual([]);
});

test('every variable in config.example.env is read somewhere', () => {
    const environment = read('config/environment.js');
    const code = [
        'server.js',
        ...['lib', 'middleware', 'routes', 'services', 'sources', 'utils']
            .filter(exists)
            .flatMap(folder => filesIn(folder, '.js')),
    ]
        .map(read)
        .join('\n');
    const names = [...read('config.example.env').matchAll(/^#? ?([A-Z][A-Z0-9_]+)=/gm)].map(
        match => match[1]
    );
    expect(names.length).toBeGreaterThan(30);

    const unused = names.filter(name => {
        if (new RegExp(`\\b${name}\\b`).test(code)) return false;
        // config.json holds the name of the variable
        if (read('config.example.json').includes(`"${name}"`)) return false;
        // A client adds _RETRY to the name of its debug switch
        if (name.endsWith('_RETRY') && code.includes(`'${name.slice(0, -6)}'`)) return false;
        // Config.getTimeout() makes these from the name of the time to wait
        if (name.startsWith('TIMEOUT_')) {
            const wait = name
                .slice(8)
                .toLowerCase()
                .replace(/_(\w)/g, (_, letter) => letter.toUpperCase());
            return !new RegExp(`getTimeout(\\?\\.)?\\('${wait}'\\)`).test(code);
        }
        const property = new RegExp(`(\\w+): get\\w+\\('${name}'`).exec(environment)?.[1];
        return !property || !new RegExp(`\\benv\\.\\w+\\.${property}\\b`).test(code);
    });
    expect(unused).toEqual([]);
});

// What somebody who runs Posterrama can set. Switches for developing are not in there.
test('config.example.env has every variable that is read, except those for developing', () => {
    const files = ['config', 'lib', 'middleware', 'routes', 'sources', 'utils']
        .filter(exists)
        .flatMap(folder => filesIn(folder, '.js'));
    const known = read('config.example.env');
    // For developing and testing, or set by PM2 and npm
    const developing =
        /^(NODE_ENV|JEST_|TEST_|CI$|DEBUG|npm_|HOME$|PATH$|POSTERRAMA_|MEMORY_|FAST_|PRINT_|QUIET_TEST|RATE_LIMIT_TEST|PM2_HOME|pm_id|APP_VERSION)/;
    const missing = new Set();
    for (const file of files)
        for (const [, name] of read(file).matchAll(/process\.env\.([A-Za-z_][A-Za-z0-9_]*)/g))
            if (!developing.test(name) && !new RegExp(`\\b${name}\\b`).test(known))
                missing.add(`${name} (${file})`);
    expect([...missing]).toEqual([]);
});

test('links in the documents work', () => {
    const files = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', ...filesIn('docs', '.md')];
    const anchors = text =>
        [...text.replace(/```[\s\S]*?```/g, '').matchAll(/^#+ (.+)$/gm)].map(match =>
            match[1]
                .toLowerCase()
                .replace(/[^\p{L}\p{N}\s_-]/gu, '')
                .trim()
                .replace(/ /g, '-')
        );
    const dead = [];
    for (const file of files.filter(exists)) {
        const text = read(file);
        for (const [, link] of text.matchAll(/(?:\]\(|href=")([^)\s"]+)/g)) {
            if (/^[a-z]+:/i.test(link)) continue;
            const [name, anchor] = link.split('#');
            const target = name ? path.join(path.dirname(file), name) : file;
            const found = exists(target) && (!anchor || anchors(read(target)).includes(anchor));
            if (!found) dead.push(`${file}: ${link}`);
        }
    }
    expect(dead).toEqual([]);
});

test('documents only name npm commands that exist', () => {
    const files = [
        'README.md',
        'CONTRIBUTING.md',
        '.github/copilot-instructions.md',
        'scripts/validation/README.md',
        ...filesIn('docs', '.md'),
    ];
    const missing = files.filter(exists).flatMap(file =>
        [...read(file).matchAll(/npm run ([\w:-]+)/g)]
            .map(match => match[1])
            // Named to say that it is not there
            .filter(name => !scripts[name] && name !== 'build:prod')
            .map(name => `${file}: ${name}`)
    );
    expect(missing).toEqual([]);
});

test('the overview names every script, and no other ones', () => {
    const there = [
        ...fs.readdirSync(path.join(ROOT, 'scripts')),
        ...fs.readdirSync(path.join(ROOT, 'scripts/validation')).map(name => `validation/${name}`),
    ].filter(name => /\.(js|sh)$/.test(name));
    const named = [...read('docs/SCRIPTS-OVERVIEW.md').matchAll(/^\| `([\w./-]+)`/gm)].map(
        match => match[1]
    );
    expect(named.sort()).toEqual(there.sort());
});

test('the API documentation only links to documents that exist', () => {
    const spec = read('docs/openapi-latest.json');
    const links = [...spec.matchAll(/posterrama\/(?:blob|tree)\/main\/([\w./-]+)/g)];
    expect(links.length).toBeGreaterThan(0);
    expect(links.map(match => match[1]).filter(file => !exists(file))).toEqual([]);
});
