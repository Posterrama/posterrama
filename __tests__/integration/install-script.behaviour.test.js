/**
 * Runs functions of install.sh against temporary folders. Commands that need root, a network or a
 * service are replaced by stubs; everything that touches files is real.
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.resolve(__dirname, '..', '..');
let dir;
let bin;
let app;

const stub = (name, body) =>
    fs.writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
const write = (file, content = 'x', mode = 0o644) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    fs.chmodSync(file, mode);
};
const read = (...parts) => fs.readFileSync(path.join(...parts), 'utf8');
const backups = () => fs.readdirSync(dir).filter(name => name.startsWith('posterrama.backup-'));

function run(script) {
    const result = spawnSync(
        'bash',
        ['-c', `source "$SCRIPT_ROOT/install.sh"; SUDO=""; POSTERRAMA_DIR="$TEST_APP"; ${script}`],
        {
            encoding: 'utf8',
            env: {
                PATH: `${bin}:/usr/bin:/bin`,
                HOME: dir,
                TEST_DIR: dir,
                TEST_APP: app,
                SCRIPT_ROOT: root,
                POSTERRAMA_INSTALL_FUNCTIONS_ONLY: 'true',
            },
        }
    );
    return { status: result.status, output: result.stdout + result.stderr };
}

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-installer-'));
    bin = path.join(dir, 'bin');
    app = path.join(dir, 'posterrama');
    fs.mkdirSync(bin);
    stub('chown', 'exit 0');
    // su - <user> -c <command>
    stub('su', 'exec bash -c "$4"');
    // git clone <address> <folder>
    stub(
        'git',
        `[ -f "$TEST_DIR/offline" ] && exit 128
         mkdir -p "$3/.git" "$3/lib"; echo new > "$3/lib/code.js"; echo new > "$3/server.js"
         echo '{"name": "posterrama-app"}' > "$3/package.json"`
    );
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('permissions of programs', () => {
    test('sudo, su and passwd keep their special permission', () => {
        const prefix = path.join(dir, 'usr');
        const mode = file => fs.statSync(path.join(prefix, file)).mode & 0o7777;
        for (const name of ['sudo', 'su', 'passwd']) {
            write(path.join(prefix, 'bin', name), 'x', 0o4755);
        }
        write(path.join(prefix, 'bin/crontab'), 'x', 0o2755);
        for (const name of ['node', 'npm', 'npx', 'pm2']) {
            write(path.join(prefix, 'bin', name), 'x', 0o700);
        }
        write(path.join(prefix, 'lib/node_modules/pm2/lib/a.js'), 'x', 0o600);
        write(path.join(prefix, 'lib/node_modules/other/a.js'), 'x', 0o600);

        run(`allow_everyone_to_run_node "${prefix}"`);

        for (const name of ['sudo', 'su', 'passwd']) expect(mode(`bin/${name}`)).toBe(0o4755);
        expect(mode('bin/crontab')).toBe(0o2755);
        for (const name of ['node', 'npm', 'npx', 'pm2']) expect(mode(`bin/${name}`)).toBe(0o755);
        expect(mode('lib/node_modules/pm2/lib/a.js')).toBe(0o644);
        expect(mode('lib/node_modules/other/a.js')).toBe(0o600);
    });

    test('no recursive chmod outside the folders of node, npm, npx and pm2', () => {
        const recursive = read(root, 'install.sh').match(/^.*chmod -R.*$/gm);
        expect(recursive).toHaveLength(1);
        expect(recursive[0]).toContain('"$prefix/lib/node_modules/$name"');
    });

    describe('taken away by an older version', () => {
        const NAMES = ['sudo', 'su', 'passwd'];
        const mode = name => fs.statSync(path.join(dir, 'usr/bin', name)).mode & 0o7777;
        const start = (...lost) => {
            for (const name of NAMES) {
                write(path.join(dir, 'usr/bin', name), 'x', lost.includes(name) ? 0o755 : 0o4755);
            }
            return run(`repair_lost_permissions "${path.join(dir, 'usr/bin')}"`);
        };
        /** A package manager that knows the right permissions */
        const dpkg = (works = true) => {
            stub('dpkg', 'echo "tools:amd64: $2"');
            stub(
                'apt-get',
                `echo "apt-get $*" >> "$TEST_DIR/calls"
                [ "$1" = install ] || exit 0
                ${works ? 'chmod 4755 "$TEST_DIR"/usr/bin/*' : 'exit 100'}`
            );
        };
        const calls = () => {
            const file = path.join(dir, 'calls');
            return fs.existsSync(file) ? read(file) : '';
        };

        test('from all of them: it comes back', () => {
            dpkg();
            const { output, status } = start(...NAMES);
            expect(status).toBe(0);
            expect(output).toMatch(/do not work for normal users: sudo su passwd\s*$/m);
            expect(output).toContain('The commands work again');
            expect(calls()).toMatch(
                /^apt-get install -y --reinstall --no-remove .*force-confold tools$/m
            );
            for (const name of NAMES) expect(mode(name)).toBe(0o4755);
        });

        test('from all of them, but it cannot come back: tells how, and goes on', () => {
            dpkg(false);
            const { output, status } = start(...NAMES);
            expect(status).toBe(0);
            expect(output).not.toContain('work again');
            const [, anchor] = output.match(/DEPLOYMENT-GUIDE\.md#(\S+)/);
            const headings = read(root, 'docs/DEPLOYMENT-GUIDE.md').match(/^#+ .*$/gm);
            const anchors = headings.map(heading =>
                heading
                    .replace(/^#+ /, '')
                    .toLowerCase()
                    .replace(/[^\w\- ]/g, '')
                    .replace(/ /g, '-')
            );
            expect(anchors).toContain(anchor);
        });

        test('from one of them: only tells, as that can be a choice', () => {
            dpkg();
            const { output } = start('su');
            expect(output).toMatch(/do not work for normal users: su\s*$/m);
            expect(output).toContain('DEPLOYMENT-GUIDE.md#');
            expect(calls()).toBe('');
            expect(mode('su')).toBe(0o755);
        });

        test('from none of them: says and does nothing', () => {
            dpkg();
            expect(start().output).toBe('');
            expect(calls()).toBe('');
        });
    });
});

describe('a folder that is already there but is not a clone', () => {
    const own = {
        'config.json': '{"mine":true}',
        '.env': 'PLEX_TOKEN=made-up',
        'devices.json': '[1]',
        'profiles.json': '[2]',
        'media/posters/my poster.zip': 'poster',
        'sessions/avatars/me.png': 'avatar',
        'my own folder/file': 'mine',
        '.pm2/dump.pm2': 'pm2',
    };

    beforeEach(() => {
        for (const [name, content] of Object.entries(own)) write(path.join(app, name), content);
        write(path.join(app, 'server.js'), 'old');
        write(path.join(app, 'lib/changed.js'), 'changed by hand');
        write(path.join(app, 'node_modules/a/index.js'), 'old');
    });

    test('keeps every own file in place and the old version beside it', () => {
        const { status, output } = run('download_posterrama');
        expect(status).toBe(0);

        for (const [name, content] of Object.entries(own)) expect(read(app, name)).toBe(content);
        expect(read(app, 'server.js')).toBe('new\n');
        expect(fs.existsSync(path.join(app, '.git'))).toBe(true);
        expect(fs.existsSync(path.join(app, 'node_modules'))).toBe(false);

        const [backup] = backups();
        expect(output).toContain(backup);
        expect(read(dir, backup, 'lib/changed.js')).toBe('changed by hand');
        expect(read(dir, backup, 'config.json')).toBe(own['config.json']);
        expect(read(dir, backup, '.env')).toBe(own['.env']);
    });

    test('stays exactly as it was when the download fails', () => {
        write(path.join(dir, 'offline'));
        const { status, output } = run('download_posterrama');
        expect(status).toBe(1);
        expect(output).toMatch(/Nothing was changed/);
        expect(read(app, 'config.json')).toBe(own['config.json']);
        expect(read(app, 'server.js')).toBe('old');
        expect(fs.readdirSync(dir).sort()).toEqual(['bin', 'offline', 'posterrama']);
    });
});

test('a new user with only standard files gets no backup folder', () => {
    write(path.join(app, '.bashrc'), 'standard');
    write(path.join(app, '.profile'), 'standard');
    expect(run('download_posterrama').status).toBe(0);
    expect(read(app, '.bashrc')).toBe('standard');
    expect(read(app, 'server.js')).toBe('new\n');
    expect(backups()).toEqual([]);
});

test('leaves the core dump settings of the machine alone', () => {
    expect(read(root, 'install.sh')).not.toMatch(/limits\.conf|sysctl|core_pattern/);
});

test('prints an update command that also works after an update from the admin panel', () => {
    stub('hostname', 'echo 192.0.2.10');
    const { output } = run('show_completion_info');
    expect(output).toMatch(/Update:\s+curl -fsSL https:\/\/\S+\/install\.sh \| bash/);
    expect(output).not.toContain('git pull');
});

test('an update starts from ecosystem.config.js again, so new memory limits count', () => {
    write(path.join(app, 'package.json'), '{"name": "posterrama-app"}');
    write(path.join(app, 'config.json'), '{"mine":true}');
    for (const name of ['git', 'npm', 'hostname']) stub(name, 'exit 0');
    stub('systemctl', 'echo pm2-posterrama.service');
    stub('pm2', 'echo "pm2 $*" >> "$TEST_DIR/calls"');

    const { status, output } = run('update_posterrama');

    expect(output).toContain('Application restarted successfully');
    expect(status).toBe(0);
    expect(read(dir, 'calls').trim().split('\n')).toEqual([
        'pm2 delete posterrama',
        'pm2 start ecosystem.config.js',
        'pm2 save',
    ]);
    expect(read(app, 'config.json')).toBe('{"mine":true}');
});
