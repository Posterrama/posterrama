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
        const property = new RegExp(`(\\w+): get\\w+\\('${name}'`).exec(environment)?.[1];
        return !property || !new RegExp(`\\benv\\.\\w+\\.${property}\\b`).test(code);
    });
    expect(unused).toEqual([]);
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
