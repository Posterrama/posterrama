/**
 * Runs scripts/manual-update.sh against a temporary installation. The files are real; commands that
 * need root, a network or PM2 are stubs that write down what they were asked.
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const script = path.resolve(__dirname, '..', '..', 'scripts', 'manual-update.sh');
let dir;
let bin;
let app;

const stub = (name, body) =>
    fs.writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
const write = (file, content) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
};
const read = file => fs.readFileSync(path.join(app, file), 'utf8');
const calls = () =>
    fs.existsSync(path.join(dir, 'calls')) ? fs.readFileSync(path.join(dir, 'calls'), 'utf8') : '';
/** A PM2 daemon that is running for this user */
const runPm2For = user => write(path.join(dir, 'home', user, '.pm2/pm2.pid'), String(process.pid));

const run = (...args) => {
    const result = spawnSync('bash', [script, ...args], {
        encoding: 'utf8',
        env: {
            PATH: `${bin}:/usr/bin:/bin`,
            HOME: path.join(dir, 'home/root'),
            TMPDIR: dir,
            TEST_DIR: dir,
            POSTERRAMA_DIR: app,
        },
    });
    return { status: result.status, output: result.stdout + result.stderr };
};

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-manual-'));
    bin = path.join(dir, 'bin');
    app = path.join(dir, 'app');
    fs.mkdirSync(bin);

    write(path.join(app, 'server.js'), 'old');
    write(path.join(app, 'lib/gone.js'), 'old');
    write(path.join(app, 'node_modules/old/index.js'), 'old');
    write(path.join(app, 'config.json'), '{"mine":true}');
    write(path.join(app, 'profiles.json'), '[1]');
    write(path.join(app, 'media/poster.zip'), 'poster');

    const release = path.join(dir, 'source/posterrama-9.0.0');
    write(path.join(release, 'package.json'), '{\n    "engines": { "node": ">=22.13.0" }\n}\n');
    write(path.join(release, 'server.js'), 'new');
    write(path.join(release, 'lib/code.js'), 'new');
    spawnSync('tar', [
        'czf',
        path.join(dir, 'release.tgz'),
        '-C',
        path.join(dir, 'source'),
        'posterrama-9.0.0',
    ]);

    const log = name => `echo "$TEST_USER ${name} $*" >> "$TEST_DIR/calls"`;
    stub('id', `[ "$1" = "-un" ] && echo "\${TEST_USER:-root}" || echo 0`);
    stub('stat', 'echo posterrama');
    stub('chown', log('chown'));
    stub('npm', `${log('npm')}\n[ ! -f "$TEST_DIR/no-npm" ] || exit 1\nmkdir -p node_modules/new`);
    stub('node', 'echo v22.13.0');
    stub('sleep', 'exit 0');
    stub('pm2', log('pm2'));
    // su -s /bin/bash - <user> -c <command>
    stub('su', 'export TEST_USER="$4" HOME="$TEST_DIR/home/$4"; exec bash -c "$6"');
    stub(
        'curl',
        `for ((i = 1; i <= $#; i++)); do [ "\${!i}" = "-o" ] && { n=$((i + 1)); out="\${!n}"; }; done
         case "$*" in
             *archive*) echo "$*" >> "$TEST_DIR/downloads"; cp "$TEST_DIR/release.tgz" "$out" ;;
             *api.github.com*) [ -f "$TEST_DIR/api" ] && cat "$TEST_DIR/api" || exit 22 ;;
             *) [ -f "$TEST_DIR/page" ] && cat "$TEST_DIR/page" || exit 22 ;;
         esac`
    );
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

test('restarts the PM2 of the service user, never one of root', () => {
    runPm2For('posterrama');
    const { status, output } = run('9.0.0');
    expect(output).toContain('PM2 of posterrama');
    expect(status).toBe(0);
    expect(calls()).toMatch(/^posterrama pm2 restart posterrama$/m);
    expect(calls()).toMatch(/^posterrama npm install/m);
    expect(calls()).not.toMatch(/^(root)? ?(pm2|npm)/m);
});

test('restarts the PM2 of root when that is where Posterrama runs', () => {
    fs.mkdirSync(path.join(dir, 'home/posterrama'), { recursive: true });
    runPm2For('root');
    expect(run('9.0.0').output).toContain('PM2 of root');
    // Not even a question to the other one: that would start it
    expect(calls()).not.toMatch(/^posterrama pm2/m);
});

test('replaces the code and keeps settings and media', () => {
    expect(run('v9.0.0').status).toBe(0);
    expect(fs.readFileSync(path.join(dir, 'downloads'), 'utf8')).toContain('/tags/v9.0.0.tar.gz');
    expect(read('server.js')).toBe('new');
    expect(read('lib/code.js')).toBe('new');
    expect(fs.existsSync(path.join(app, 'lib/gone.js'))).toBe(false);
    expect(fs.readdirSync(path.join(app, 'node_modules'))).toEqual(['new']);
    // Its own folder is gone again
    expect(fs.readdirSync(app).filter(name => name.startsWith('.update'))).toEqual([]);
    expect(read('config.json')).toBe('{"mine":true}');
    expect(read('profiles.json')).toBe('[1]');
    expect(read('media/poster.zip')).toBe('poster');
    expect(fs.readdirSync(app).filter(name => /\.backup\./.test(name))).toHaveLength(2);
});

test('stops without touching anything when GitHub does not tell the latest version', () => {
    const { status, output } = run();
    expect(status).toBe(1);
    expect(output).toMatch(/Could not ask GitHub for the latest version\. Nothing was changed/);
    expect(fs.existsSync(path.join(dir, 'downloads'))).toBe(false);
    expect(read('server.js')).toBe('old');
    expect(calls()).toBe('');
});

test.each([
    ['the API', 'api', '{\n  "tag_name": "v9.0.0",\n  "name": "9"\n}'],
    ['the releases page', 'page', 'https://github.com/Posterrama/posterrama/releases/tag/v9.0.0'],
])('finds the latest version through %s', (_, file, answer) => {
    write(path.join(dir, file), answer);
    const { status, output } = run();
    expect(output).toContain('Latest version: v9.0.0');
    expect(status).toBe(0);
});

test('a damaged download changes nothing', () => {
    write(path.join(dir, 'release.tgz'), 'not an archive');
    const { status, output } = run('9.0.0');
    expect(status).toBe(1);
    expect(output).toMatch(/Nothing was changed/);
    expect(read('server.js')).toBe('old');
});

/** Everything in the installation, with what is in the files */
const everything = (at = app) =>
    fs
        .readdirSync(at, { recursive: true, withFileTypes: true })
        .filter(one => one.isFile())
        .map(one => path.join(one.parentPath, one.name))
        .sort()
        .map(file => [file, fs.readFileSync(file, 'utf8')]);

test('changes nothing when the packages cannot be installed', () => {
    const before = everything();
    write(path.join(dir, 'no-npm'), '');
    const { status, output } = run('9.0.0');
    expect(status).toBe(1);
    expect(output).toMatch(
        /Could not install the packages of version v9\.0\.0\. Nothing was changed/
    );
    expect(everything()).toEqual(before);
    expect(calls()).not.toContain('pm2');
});

test.each([
    ['v20.19.0', 1],
    ['v22.9.0', 1],
    ['v22.13.0', 0],
    ['v24.0.0', 0],
])('Node.js %s for a version that needs 22.13: exit %i', (version, expected) => {
    const before = everything();
    stub('node', `echo ${version}`);
    const { status, output } = run('9.0.0');
    expect(status).toBe(expected);
    if (!expected) return;
    expect(output).toContain(`needs Node.js 22.13.0 or newer, and this machine has ${version}`);
    expect(everything()).toEqual(before);
});
