/**
 * Runs functions of install.sh against temporary folders. Commands that need root, a network or a
 * service are replaced by stubs; everything that touches files is real, and so are the git repositories.
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.resolve(__dirname, '..', '..');
let dir;
let bin;
let app;
let github;

const stub = (name, body) =>
    fs.writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
const write = (file, content = 'x', mode = 0o644) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    fs.chmodSync(file, mode);
};
const read = (...parts) => fs.readFileSync(path.join(...parts), 'utf8');
const backups = () => fs.readdirSync(dir).filter(name => name.startsWith('posterrama.backup-'));

const git = (folder, ...args) => {
    const result = spawnSync('git', ['-C', folder, ...args], {
        encoding: 'utf8',
        env: {
            PATH: '/usr/bin:/bin',
            HOME: github,
            GIT_CONFIG_NOSYSTEM: '1',
            ...Object.fromEntries(
                ['AUTHOR', 'COMMITTER'].flatMap(who => [
                    [`GIT_${who}_NAME`, 'Tester'],
                    [`GIT_${who}_EMAIL`, 'tester@example.com'],
                ])
            ),
        },
    });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
};

/** What GitHub says is the latest release; nothing when it cannot be reached */
const release = version => write(path.join(dir, 'latest'), version ? `v${version}` : '');

function run(script, { sudo = false, env = {} } = {}) {
    const result = spawnSync(
        'bash',
        [
            '-c',
            `source "$SCRIPT_ROOT/install.sh"; SUDO="${sudo ? 'sudo' : ''}"
             POSTERRAMA_DIR="$TEST_APP"; REPOSITORY="$TEST_GITHUB/posterrama"; ${script}`,
        ],
        {
            encoding: 'utf8',
            env: {
                PATH: `${bin}:/usr/bin:/bin`,
                HOME: dir,
                GIT_CONFIG_NOSYSTEM: '1',
                TEST_DIR: dir,
                TEST_APP: app,
                TEST_GITHUB: github,
                SCRIPT_ROOT: root,
                POSTERRAMA_INSTALL_FUNCTIONS_ONLY: 'true',
                ...env,
            },
        }
    );
    return { status: result.status, output: result.stdout + result.stderr };
}

/** Releases 4.5.0, 4.6.0 and 4.6.1, a small change after that, and 4.7.0 that is not released yet */
beforeAll(() => {
    github = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-github-'));
    const work = path.join(github, 'work');
    fs.mkdirSync(work);
    git(work, 'init', '--quiet', '--initial-branch=main');
    write(path.join(work, '.gitignore'), 'config.json\nconfig.json.*\ndevices.json\n/media/\n');
    const commit = (version, message, files = {}) => {
        write(
            path.join(work, 'package.json'),
            JSON.stringify({ name: 'posterrama-app', version }, null, 4)
        );
        write(path.join(work, 'server.js'), `server ${message}\n`);
        for (const [name, content] of Object.entries(files)) write(path.join(work, name), content);
        git(work, 'add', '--all');
        git(work, 'commit', '--quiet', '-m', message);
    };
    commit('4.5.0', '4.5.0', { 'device-presets.json': '[]', 'lib/old.js': 'old' });
    git(work, 'tag', 'v4.5.0');
    git(work, 'rm', '--quiet', 'device-presets.json', 'lib/old.js');
    commit('4.6.0', '4.6.0', { 'lib/new.js': 'new in 4.6.0' });
    git(work, 'tag', 'v4.6.0');
    commit('4.6.1', '4.6.1');
    git(work, 'tag', '-a', 'v4.6.1', '-m', '4.6.1');
    commit('4.6.1', 'after 4.6.1');
    git(work, 'branch', 'after');
    commit('4.7.0', '4.7.0');
    git(github, 'clone', '--quiet', '--bare', work, 'posterrama.git');
    // As GitHub does
    git(path.join(github, 'posterrama.git'), 'config', 'uploadpack.allowAnySHA1InWant', 'true');
});
afterAll(() => fs.rmSync(github, { recursive: true, force: true }));

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-installer-'));
    bin = path.join(dir, 'bin');
    app = path.join(dir, 'posterrama');
    fs.mkdirSync(bin);
    stub('chown', 'exit 0');
    // su - <user> -c <command>
    stub('su', 'exec bash -c "$4"');
    // sudo [-u <user>] <command>
    stub('sudo', '[ "$1" = -u ] && shift 2; exec "$@"');
    // The releases page of GitHub, and its API
    stub(
        'curl',
        `echo "curl $*" >> "$TEST_DIR/calls"
         latest=$(cat "$TEST_DIR/latest")
         case "$*" in
             *api.github.com*)
                 [ -f "$TEST_DIR/api" ] || exit 22
                 cat "$TEST_DIR/api" ;;
             *) [ -n "$latest" ] || exit 6
                 printf %s "https://github.com/Posterrama/posterrama/releases/tag/$latest" ;;
         esac`
    );
    release('4.6.1');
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
        const { status, output } = run('choose_version; download_posterrama');
        expect(status).toBe(0);

        for (const [name, content] of Object.entries(own)) expect(read(app, name)).toBe(content);
        expect(read(app, 'server.js')).toBe('server 4.6.1\n');
        expect(fs.existsSync(path.join(app, '.git'))).toBe(true);
        expect(fs.existsSync(path.join(app, 'node_modules'))).toBe(false);

        const [backup] = backups();
        expect(output).toContain(backup);
        expect(read(dir, backup, 'lib/changed.js')).toBe('changed by hand');
        expect(read(dir, backup, 'config.json')).toBe(own['config.json']);
        expect(read(dir, backup, '.env')).toBe(own['.env']);
    });

    test('stays exactly as it was when the download fails', () => {
        const { status, output } = run('choose_version; REPOSITORY=/nowhere; download_posterrama');
        expect(status).toBe(1);
        expect(output).toMatch(/Nothing was changed/);
        expect(read(app, 'config.json')).toBe(own['config.json']);
        expect(read(app, 'server.js')).toBe('old');
        expect(fs.readdirSync(dir).sort()).toEqual(['bin', 'calls', 'latest', 'posterrama']);
    });
});

test('a new user with only standard files gets no backup folder', () => {
    write(path.join(app, '.bashrc'), 'standard');
    write(path.join(app, '.profile'), 'standard');
    expect(run('choose_version; download_posterrama').status).toBe(0);
    expect(read(app, '.bashrc')).toBe('standard');
    expect(read(app, 'server.js')).toBe('server 4.6.1\n');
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

test.each([
    ['firewall-cmd', 'exit 252', 'Firewalld did not take it'],
    ['ufw', 'exit 1', 'UFW did not take it'],
    ['firewall-cmd', 'exit 0', 'Firewalld configured'],
])('a firewall never stops the installation: %s, %s', (name, body, message) => {
    stub(name, body);
    const { status, output } = run('configure_firewall; echo and goes on');
    expect(status).toBe(0);
    expect(output).toContain(message);
    expect(output).toContain('and goes on');
});

describe('which version', () => {
    const calls = () => read(dir, 'calls').trim().split('\n');
    const chosen = (env = {}) => run('choose_version; echo "TARGET=$TARGET"', { env });

    test('the latest release, asked without the API and its limit', () => {
        expect(chosen().output).toContain('TARGET=v4.6.1\n');
        expect(calls()).toHaveLength(1);
        expect(calls()[0]).toContain('/posterrama/releases/latest');
    });

    test('the API when the releases page gives nothing useful', () => {
        release('');
        write(path.join(dir, 'api'), '{\n  "url": "x",\n  "tag_name": "v4.6.0",\n  "name": "y"\n}');
        expect(chosen().output).toContain('TARGET=v4.6.0\n');
    });

    test.each(['', 'nightly', '4.7.0-beta.1', '4.6.1;reboot'])(
        'stops before anything else when the answer is "%s"',
        version => {
            release(version);
            const { status, output } = run(
                `repair_lost_permissions() { :; }
                 detect_existing_installation() { echo went on; exit 0; }; main`
            );
            expect(output).toContain('Nothing was changed');
            expect(output).not.toContain('went on');
            expect(status).toBe(1);
        }
    );

    test('another one for testers, but no options or paths', () => {
        const { output } = chosen({ POSTERRAMA_REF: 'fix/some-thing' });
        expect(output).toContain('TARGET=fix/some-thing\n');
        expect(output).toContain('POSTERRAMA_REF is set');
        for (const ref of ['--upload-pack=x', 'a b', '$(id)', "a'b", '../x', 'a\nb', '+main'])
            expect(chosen({ POSTERRAMA_REF: ref }).status).toBe(1);
    });

    test.each([
        ['4.10.0', '4.9.9', true],
        ['5.0.0', '4.9.9', true],
        ['4.6.1', '4.6.1', false],
        ['4.6.1', '4.6.2', false],
        ['3.9.9', '4.0.0', false],
    ])('%s is newer than %s: %s', (a, b, newer) => {
        expect(run(`version_is_newer ${a} ${b}`).status).toBe(newer ? 0 : 1);
    });
});

describe('a real git folder', () => {
    const both = test.each([
        ['as root', false],
        ['with sudo', true],
    ]);
    const commitOf = ref =>
        git(path.join(github, 'posterrama.git'), 'rev-parse', `${ref}^{commit}`);
    const version = () => JSON.parse(read(app, 'package.json')).version;
    const branches = () => git(app, 'branch', '--list', 'before-*', '--format=%(refname:short)');
    const own = {
        'config.json': '{"mine":true}',
        'devices.json': '[1]',
        'media/poster.zip': 'poster',
        '.env': 'PLEX_TOKEN=made-up',
    };
    const calls = () =>
        read(dir, 'calls')
            .split('\n')
            .filter(line => line.startsWith('pm2'));

    /** An installation as earlier versions of the script made it: a clone with a branch */
    const install = (ref, ...options) => {
        git(dir, 'clone', '--quiet', ...options, `file://${github}/posterrama.git`, app);
        git(app, 'reset', '--quiet', '--hard', ref);
        fs.chmodSync(path.join(app, 'server.js'), 0o755);
        for (const [name, content] of Object.entries(own)) write(path.join(app, name), content);
    };
    /** The update button and manual-update.sh put new files over the old ones, and leave git alone */
    const pressUpdateButton = ref => {
        const files = path.join(dir, 'release');
        git(dir, 'clone', '--quiet', '--branch', ref, `${github}/posterrama.git`, files);
        fs.rmSync(path.join(files, '.git'), { recursive: true });
        fs.cpSync(files, app, { recursive: true });
    };
    const update = options => run('choose_version; update_posterrama', options);
    const expectOwnFiles = () => {
        for (const [name, content] of Object.entries(own)) expect(read(app, name)).toBe(content);
    };

    beforeEach(() => {
        for (const name of ['npm', 'hostname']) stub(name, 'exit 0');
        stub('systemctl', 'echo pm2-posterrama.service');
        stub('pm2', 'echo "pm2 $*" >> "$TEST_DIR/calls"');
    });

    describe('whose PM2', () => {
        const SERVICES = { root: 'pm2-root.service', posterrama: 'pm2-posterrama.service' };
        /** Two users with a home of their own, and a PM2 that knows whose it is */
        const pm2Of = ({ services, running }) => {
            stub('su', 'export WHO=posterrama HOME="$TEST_DIR/home/posterrama"; exec bash -c "$4"');
            stub(
                'sudo',
                `[ "$1" = -u ] && { export WHO=posterrama HOME="$TEST_DIR/home/posterrama"; shift 2; }
                 exec "$@"`
            );
            stub(
                'pm2',
                `echo "\${WHO:-root}: pm2 $*" >> "$TEST_DIR/calls"
                 [ "$1" != describe ] || [ -f "$HOME/has-posterrama" ]`
            );
            stub(
                'systemctl',
                `echo "systemctl $*" >> "$TEST_DIR/calls"
                 echo "${services.map(user => SERVICES[user]).join('\n')}"`
            );
            for (const [user, hasPosterrama] of Object.entries(running)) {
                const home = user === 'root' ? dir : path.join(dir, 'home', user);
                write(path.join(home, '.pm2/pm2.pid'), String(process.pid));
                if (hasPosterrama) write(path.join(home, 'has-posterrama'));
            }
        };
        const started = () => read(dir, 'calls').match(/^\w+: pm2 start .*$/gm);
        const asked = () => read(dir, 'calls').match(/^\w+: pm2 .*$/gm);

        both('that of Posterrama, also when root has one for something else (%s)', (_, sudo) => {
            pm2Of({
                services: ['root', 'posterrama'],
                running: { root: false, posterrama: true },
            });
            install('v4.6.0');
            const { status, output } = update({ sudo });
            expect(status).toBe(0);
            expect(started()).toEqual(['posterrama: pm2 start ecosystem.config.js']);
            expect(output).toContain('status pm2-posterrama');
            expect(output).not.toContain('second Posterrama');
        });

        test('that of root when Posterrama runs there', () => {
            pm2Of({ services: ['root'], running: { root: true } });
            install('v4.6.0');
            const { output } = update();
            expect(started()).toEqual(['root: pm2 start ecosystem.config.js']);
            expect(output).toContain('status pm2-root');
            // Not even a question to the other one: that would start it
            expect(asked().filter(line => line.startsWith('posterrama'))).toEqual([]);
        });

        test.each([
            [['root'], 'root'],
            [['root', 'posterrama'], 'posterrama'],
        ])('nothing runs now and there are services of %j: %s', (services, user) => {
            pm2Of({ services, running: {} });
            install('v4.6.0');
            expect(update().status).toBe(0);
            expect(started()).toEqual([`${user}: pm2 start ecosystem.config.js`]);
        });

        test('a second Posterrama at root is told', () => {
            pm2Of({ services: ['posterrama'], running: { root: true, posterrama: true } });
            install('v4.6.0');
            expect(update().output).toContain('second Posterrama. Remove it: pm2 delete');
            expect(started()).toEqual(['posterrama: pm2 start ecosystem.config.js']);
        });
    });

    describe('a first installation that stopped halfway', () => {
        const again = (systemctl, script = '') => {
            install('v4.6.1');
            stub('systemctl', systemctl);
            return run(`setup_service() { echo "does start with the machine"; }
                configure_firewall() { echo "opens the firewall"; }
                ${script}
                choose_version; update_posterrama`);
        };

        test('the second time does what is left of it', () => {
            const { status, output } = again('exit 0');
            expect(status).toBe(0);
            expect(output).toContain('opens the firewall\ndoes start with the machine');
        });

        test.each([
            ['it starts with the machine already', 'echo pm2-posterrama.service'],
            // A container, or an old system
            ['there is no systemd', 'exit 1'],
        ])('not when %s', (_, systemctl) => {
            const { status, output } = again(systemctl);
            expect(status).toBe(0);
            expect(output).not.toContain('does start with the machine');
        });
    });

    test('only gets the packages that a server needs', () => {
        install('v4.6.0');
        stub('npm', 'echo "npm $*" >> "$TEST_DIR/calls"');
        expect(update().status).toBe(0);
        expect(read(dir, 'calls')).toMatch(/^npm install --omit=dev$/m);
        // The same for a new installation, which has more ways to get there
        const all = read(root, 'install.sh').match(/^[^#\n]*npm install(?! -g| may).*$/gm);
        expect(all.length).toBeGreaterThan(8);
        for (const line of all) expect(line).toMatch(/--omit=dev|print_status/);
    });

    both('a new installation has the release, not main (%s)', (_, sudo) => {
        fs.mkdirSync(app);
        const { status, output } = run('choose_version; download_posterrama', { sudo });
        expect(output).toContain('Downloading Posterrama 4.6.1');
        expect(status).toBe(0);
        expect(read(app, 'server.js')).toBe('server 4.6.1\n');
        expect(git(app, 'rev-parse', 'HEAD')).toBe(commitOf('v4.6.1'));
        expect(git(app, 'status', '--porcelain')).toBe('');
    });

    both('goes from a branch to the next release, and keeps every own file (%s)', (_, sudo) => {
        install('v4.5.0');
        write(path.join(app, 'device-presets.json'), '["mine"]');
        const { status, output } = update({ sudo });
        expect(output).toContain('Updated from 4.5.0 to 4.6.1');
        expect(status).toBe(0);
        expect(git(app, 'rev-parse', 'HEAD')).toBe(commitOf('v4.6.1'));
        expect(read(app, 'server.js')).toBe('server 4.6.1\n');
        expect(fs.existsSync(path.join(app, 'lib/old.js'))).toBe(false);
        expectOwnFiles();
        // In git back then, and removed from it later
        expect(read(app, 'device-presets.json')).toBe('["mine"]');
        // A new start, so that new memory limits count
        expect(calls()).toEqual([
            'pm2 delete posterrama',
            'pm2 start ecosystem.config.js',
            'pm2 save',
        ]);

        // And from there to the one after that
        write(path.join(dir, 'calls'), '');
        fs.cpSync(github, path.join(dir, 'later'), { recursive: true });
        git(path.join(dir, 'later/posterrama.git'), 'tag', 'v4.7.0', 'main');
        git(app, 'remote', 'set-url', 'origin', path.join(dir, 'later/posterrama.git'));
        release('4.7.0');
        expect(update().output).toContain('Updated from 4.6.1 to 4.7.0');
        expect(branches().split('\n')).toHaveLength(1);
        expectOwnFiles();
    });

    test('again on the latest release: puts damaged files back', () => {
        install('v4.6.1');
        fs.rmSync(path.join(app, 'lib/new.js'));
        const { status, output } = update();
        expect(status).toBe(0);
        expect(output).toContain('Already at version 4.6.1');
        expect(read(app, 'lib/new.js')).toBe('new in 4.6.0');
        expect(calls()).toHaveLength(3);
    });

    test.each([
        ['with the same version number', 'after', 'server after 4.6.1\n'],
        ['with a higher version number', 'main', 'server 4.7.0\n'],
    ])('stays on what came after the release, %s', (name, ref, server) => {
        install(`origin/${ref}`);
        write(path.join(app, 'lib/new.js'), 'my change');
        const { status, output } = update();
        expect(status).toBe(0);
        expect(output).toContain('newer than the latest release (4.6.1)');
        expect(read(app, 'server.js')).toBe(server);
        expect(read(app, 'lib/new.js')).toBe('my change');
        expect(git(app, 'rev-parse', 'HEAD')).toBe(commitOf(ref));
        // It does restart, with the right packages
        expect(calls()).toHaveLength(3);
    });

    test.each([
        ['older than', 'v4.5.0', 'server 4.6.1\n'],
        ['after', 'after', 'server after 4.6.1\n'],
    ])('a clone without history, %s the release', (name, ref, server) => {
        const branch = `shallow-${ref}`;
        const bare = path.join(github, 'posterrama.git');
        git(bare, 'branch', '--force', branch, ref);
        install('HEAD', '--depth=1', '--branch', branch);
        expect(git(app, 'rev-parse', '--is-shallow-repository')).toBe('true');
        expect(update().status).toBe(0);
        expect(read(app, 'server.js')).toBe(server);
        expect(branches()).toBe('');
        expectOwnFiles();
    });

    test('after the update button: knows the version, and calls nothing a change', () => {
        install('v4.5.0');
        pressUpdateButton('v4.6.0');
        const { status, output } = update();
        expect(status).toBe(0);
        expect(output).toContain('Updated from 4.6.0 to 4.6.1');
        expect(output).not.toContain('was changed on this machine');
        expect(branches()).toBe('');
        expect(git(app, 'status', '--porcelain', '--untracked-files=no')).toBe('');
        expectOwnFiles();
    });

    test('after the update button brought something newer than the release', () => {
        install('v4.5.0');
        pressUpdateButton('main');
        expect(update().output).toContain('stays as it is');
        expect(version()).toBe('4.7.0');
    });

    both('changes to the program are replaced, and kept in git (%s)', (_, sudo) => {
        install('v4.6.0');
        git(app, 'checkout', '--quiet', '--detach');
        write(path.join(app, 'lib/mine.js'), 'my own commit');
        git(app, 'add', 'lib/mine.js');
        git(app, 'commit', '--quiet', '-m', 'Mine');
        write(path.join(app, 'lib/new.js'), 'my change');

        const { status, output } = update({ sudo });
        expect(status).toBe(0);
        const branch = branches();
        expect(output).toContain(`kept in git as ${branch}`);
        expect(read(app, 'lib/new.js')).toBe('new in 4.6.0');
        expect(fs.existsSync(path.join(app, 'lib/mine.js'))).toBe(false);
        expect(git(app, 'show', `${branch}:lib/new.js`)).toBe('my change');
        expect(git(app, 'show', `${branch}:lib/mine.js`)).toBe('my own commit');
        expect(git(app, 'show', `${branch}:server.js`)).toBe('server 4.6.0');
    });

    test('recovers from a merge that stopped halfway', () => {
        install('v4.6.0');
        write(path.join(app, 'server.js'), 'mine');
        git(app, 'commit', '--quiet', '-am', 'Mine');
        expect(() => git(app, 'merge', 'v4.6.1')).toThrow();
        const { status, output } = update();
        expect(status).toBe(0);
        expect(output).toMatch(/Those changes are replaced\.\s/);
        // The commit is still there
        expect(git(app, 'show', `${branches()}:server.js`)).toBe('mine');
        expect(read(app, 'server.js')).toBe('server 4.6.1\n');
        expect(git(app, 'status', '--porcelain', '--untracked-files=no')).toBe('');
    });

    test('changes nothing when the download does not work', () => {
        install('v4.5.0');
        git(app, 'remote', 'set-url', 'origin', '/nowhere');
        const before = fs.readdirSync(app).sort();
        const { status, output } = update();
        expect(status).toBe(1);
        expect(output).toContain('Nothing was changed');
        expect(version()).toBe('4.5.0');
        expect(fs.readdirSync(app).sort()).toEqual(before);
        expect(calls()).toEqual([]);
    });

    test('a tester can ask for a branch or a commit, also an older one', () => {
        install('v4.6.1');
        expect(update({ env: { POSTERRAMA_REF: 'main' } }).status).toBe(0);
        expect(version()).toBe('4.7.0');
        const older = commitOf('v4.6.0');
        expect(update({ env: { POSTERRAMA_REF: older } }).status).toBe(0);
        expect(git(app, 'rev-parse', 'HEAD')).toBe(older);
        expectOwnFiles();
    });
});

test('a folder without git that is newer than the release stays', () => {
    write(
        path.join(app, 'package.json'),
        '{\n  "name": "posterrama-app",\n  "version": "4.7.0"\n}'
    );
    const { status, output } = run('choose_version; download_posterrama');
    expect(status).toBe(1);
    expect(output).toContain('newer than the latest release');
    expect(fs.readdirSync(app)).toEqual(['package.json']);
    expect(backups()).toEqual([]);
});
