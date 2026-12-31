/**
 * scripts/check-versions.js, on this project and on a copy with other numbers.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { checkVersions, setVersion } = require('../../scripts/check-versions');

const ROOT = path.join(__dirname, '../..');
const FILES = [
    'package.json',
    'package-lock.json',
    'README.md',
    'CONTRIBUTING.md',
    'Dockerfile',
    'install.sh',
    'docs/openapi-latest.json',
    'website/index.html',
    'lib/check-node-version.js',
    'scripts/manual-update.sh',
    '.github/ISSUE_TEMPLATE/bug.yml',
    '.github/dependabot.yml',
    '.github/workflows/ci.yml',
];
const { version } = require('../../package.json');

let copy;
beforeEach(() => {
    copy = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-versions-'));
    for (const file of FILES) {
        fs.mkdirSync(path.join(copy, path.dirname(file)), { recursive: true });
        fs.copyFileSync(path.join(ROOT, file), path.join(copy, file));
    }
});
afterEach(() => fs.rmSync(copy, { recursive: true, force: true }));

const read = file => fs.readFileSync(path.join(copy, file), 'utf8');
const change = (file, from, to) => {
    const text = read(file);
    expect(text).toMatch(from);
    fs.writeFileSync(path.join(copy, file), text.replace(from, to));
};
const check = options => checkVersions(copy, { files: FILES, ...options });

test('every place in this project agrees with package.json', () => {
    // Something here? Run: npm run version:set
    expect(checkVersions()).toEqual([]);
});

test.each([
    ['docs/openapi-latest.json', `"version": "${version}"`, '"version": "1.2.3"'],
    ['.github/ISSUE_TEMPLATE/bug.yml', `placeholder: ${version}`, 'placeholder: 1.2.3'],
    ['scripts/manual-update.sh', `manual-update.sh ${version}`, 'manual-update.sh 1.2.3'],
    ['package-lock.json', `"version": "${version}"`, '"version": "1.2.3"'],
    ['website/index.html', /Node\.js \d+\.\d+ or newer/, 'Node.js 22 or newer'],
    ['README.md', /Node\.js \d+\.\d+ or newer/, 'Node.js 20 or newer'],
    ['CONTRIBUTING.md', /Node\.js \d+\.\d+ or newer/, 'Node.js 24.12 or newer'],
    ['install.sh', /REQUIRED_NODE_MINOR=\d+/, 'REQUIRED_NODE_MINOR=1'],
    ['.github/workflows/ci.yml', /node: \[\d+/, 'node: [20'],
])('finds a wrong number in %s and repairs it', (file, from, to) => {
    const right = read(file);
    change(file, from, to);
    expect(check()).toEqual([expect.stringContaining(`${file}:`)]);

    check({ write: true });
    expect(read(file)).toBe(right);
    expect(check()).toEqual([]);
});

// It may be newer than the oldest one that works
test('finds a Node.js in the manual install that is too old', () => {
    change('README.md', /setup_\d+\.x/, 'setup_20.x');
    expect(check()).toEqual([expect.stringContaining('README.md:')]);
    check({ write: true });
    expect(check()).toEqual([]);
});

test('finds a fixed version badge, but follows the releases without one', () => {
    expect(read('README.md')).toContain('img.shields.io/github/v/release/Posterrama/posterrama');
    fs.appendFileSync(
        path.join(copy, 'README.md'),
        '\n![](https://img.shields.io/badge/version-1.2.3-blue.svg)\n'
    );
    expect(check()).toEqual([expect.stringMatching(/^README\.md:\d+: 1\.2\.3 has to be/)]);
});

test('notices when a place does not name the number any more', () => {
    change('website/index.html', /Node\.js \d+\.\d+ or newer/, 'a recent Node.js');
    expect(check()).toEqual([expect.stringContaining('website/index.html: does not name')]);
});

test('leaves text about earlier versions alone', () => {
    const past =
        '\nUp to version 4.5.0 this went wrong. Version 3.0.0 needed Node.js 18.\nSince v4.6.0 it does not.\n';
    fs.appendFileSync(path.join(copy, 'README.md'), past);
    expect(check()).toEqual([]);
    check({ write: true });
    expect(read('README.md').endsWith(past)).toBe(true);
});

test('changes a new version and a new oldest Node.js everywhere at once', () => {
    setVersion(copy, '12.34.56');
    change('package.json', /"node": ">=[^"]+"/, '"node": ">=26.2.0"');
    expect(check().length).toBeGreaterThan(10);

    check({ write: true });
    expect(check()).toEqual([]);
    expect(JSON.parse(read('docs/openapi-latest.json')).info.version).toBe('12.34.56');
    expect(JSON.parse(read('package-lock.json')).packages[''].version).toBe('12.34.56');
    expect(read('website/index.html')).toContain('Node.js 26.2 or newer');
    expect(read('README.md')).toContain('setup_26.x');
    expect(() => setVersion(copy, 'newest')).toThrow('is not a version');
});
