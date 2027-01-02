/**
 * The container image: which tags a release gets, what has to be checked before anything is published,
 * and whether somebody who built the image can switch to the ready-made one. Docker is a stub that
 * writes down what it was asked; only GitHub can show that the image itself works.
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');
const { tagsFor } = require('../../.github/scripts/image-tags');

const root = path.resolve(__dirname, '..', '..');
const load = file => yaml.load(fs.readFileSync(path.join(root, file), 'utf8'));
const release = (tag_name, more = {}) => ({ tag_name, draft: false, prerelease: false, ...more });

describe('the tags of a release', () => {
    const releases = [
        release('v5.0.0-beta.1', { prerelease: true }),
        release('v4.10.0'),
        release('v4.9.1'),
        release('v4.9.0'),
        release('v3.2.0'),
        release('v6.0.0', { draft: true }),
        release('something-else'),
    ];
    test.each([
        ['v4.10.0', ['4.10.0', '4.10', '4', 'latest']],
        ['v4.9.1', ['4.9.1', '4.9']],
        ['v4.9.0', ['4.9.0']],
        ['v3.2.0', ['3.2.0', '3.2', '3']],
        ['v5.0.0-beta.1', ['5.0.0-beta.1']],
    ])('%s', (tag, expected) => expect(tagsFor(tag, releases)).toEqual(expected));

    test('a stable number that is marked as a prerelease moves nothing', () => {
        const list = [release('v5.0.0', { prerelease: true }), ...releases];
        expect(tagsFor('v5.0.0', list)).toEqual(['5.0.0']);
        expect(tagsFor('v4.10.0', list)).toContain('latest');
    });

    test.each(['v6.0.0', 'v9.9.9'])('%s is not published', tag =>
        expect(() => tagsFor(tag, releases)).toThrow('no published release')
    );
});

describe('with a pretended Docker', () => {
    let dir;
    const calls = () => fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n');
    const stub = (name, body) =>
        fs.writeFileSync(path.join(dir, 'bin', name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    const run = (args, env = {}, cwd = dir) => {
        const result = spawnSync('bash', args, {
            cwd,
            encoding: 'utf8',
            env: {
                PATH: `${dir}/bin:${path.dirname(process.execPath)}:/usr/bin:/bin`,
                DIR: dir,
                ...env,
            },
        });
        return { status: result.status, output: result.stdout + result.stderr };
    };

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-docker-'));
        fs.mkdirSync(path.join(dir, 'bin'));
        stub('sleep', 'exit 0');
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    describe('the check of an image', () => {
        const check = (env = {}, ...more) => {
            stub(
                'docker',
                `echo "$*" >> "$DIR/calls"
                 case "$*" in
                     "run --rm"*) exit "\${NATIVE:-0}" ;;
                     *"which chromium"*) [ -n "$BROWSER" ] ;;
                     *"node -"*) [ -z "$DRAWS_NOT" ] ;;
                     *"id -u") echo "\${USER_ID:-1000}" ;;
                     *SESSION_SECRET*)
                         [ -z "$NO_SECRET" ] || exit 1
                         echo x >> "$DIR/asked"
                         [ -n "$FORGETS" ] && echo "SESSION_SECRET=$(wc -l < "$DIR/asked")" ||
                             echo SESSION_SECRET=a ;;
                     *"cat /data"*) echo mine ;;
                 esac`
            );
            stub('curl', `[ -z "$DEAD" ] || exit 7; echo '{"status":"ok","version":"4.6.1"}'`);
            return run(['__tests__/docker/check-image.sh', 'made-up:image', ...more], env, root);
        };

        test('a good one passes, and leaves nothing behind', () => {
            expect(check({}, '4.6.1').status).toBe(0);
            const started = calls().filter(line => line.startsWith('run -d'));
            expect(started).toHaveLength(2);
            expect(started[0]).toContain(':/data made-up:image');
            expect(calls().slice(-2)).toEqual([
                'rm -f posterrama-check',
                'volume rm posterrama-check',
            ]);
        });

        test.each([
            ['its packages do not load', { NATIVE: '1' }, ''],
            ['it does not start', { DEAD: '1' }, 'does not start'],
            ['it runs as root', { USER_ID: '0' }, 'runs as root'],
            ['it has no session secret', { NO_SECRET: '1' }, 'no session secret'],
            ['it forgets its session secret', { FORGETS: '1' }, 'another one'],
        ])('not when %s', (_, env, message) => {
            const { status, output } = check(env);
            expect(status).not.toBe(0);
            expect(output).toContain(message);
        });

        test('one with a browser passes only when that is asked, and it draws', () => {
            expect(check({ BROWSER: '1', WITH_BROWSER: 'true' }).status).toBe(0);
            expect(check({ BROWSER: '1' }).output).toContain('There is a browser in it');
            const { status, output } = check({ WITH_BROWSER: 'true', DRAWS_NOT: '1' });
            expect(status).toBe(1);
            expect(output).toContain('does not draw');
        });

        test('not when it is another version', () => {
            const { status, output } = check({}, '4.6.0');
            expect(status).toBe(1);
            expect(output).toContain('not version 4.6.0');
        });
    });

    describe('publishing', () => {
        const { jobs } = load('.github/workflows/image.yml');
        const step = name => jobs.publish.steps.find(one => one.name === name).run;
        const env = {
            IMAGE: 'ghcr.io/posterrama/posterrama',
            TAG: 'v4.6.1',
            VERSION: '4.6.1',
            GITHUB_REPOSITORY: 'Posterrama/posterrama',
        };
        // As GitHub runs a step
        const runStep = (name, more = {}) =>
            run(['--noprofile', '--norc', '-eo', 'pipefail', '-c', step(name)], {
                ...env,
                GITHUB_OUTPUT: path.join(dir, 'output'),
                GITHUB_STEP_SUMMARY: path.join(dir, 'summary'),
                ...more,
            });
        const PLATFORMS = ['amd64', 'arm64'];

        beforeEach(() => {
            fs.symlinkSync(path.join(root, '.github'), path.join(dir, '.github'));
            fs.writeFileSync(
                path.join(dir, 'raw'),
                JSON.stringify({
                    manifests: PLATFORMS.map(architecture => ({
                        platform: { os: 'linux', architecture },
                    })),
                })
            );
            stub(
                'docker',
                `echo "$*" >> "$DIR/calls"
                 case "$*" in
                     push*"$BROKEN_PUSH") [ -z "$BROKEN_PUSH" ] ;;
                     *--raw*) cat "$DIR/raw" ;;
                     *"json .Manifest"*) echo '{"digest":"sha256:abc"}' ;;
                 esac`
            );
        });
        const hasJq = spawnSync('jq', ['--version']).status === 0;
        const created = () => calls().filter(line => line.includes('imagetools create'));

        (hasJq ? test : test.skip)('makes one version of both images', () => {
            expect(runStep('Upload both images under one version').status).toBe(0);
            expect(calls().filter(line => line.startsWith('push'))).toEqual(
                PLATFORMS.map(arch => `push ${env.IMAGE}:4.6.1-${arch}`)
            );
            expect(created()).toHaveLength(1);
            expect(created()[0]).toContain(`--tag ${env.IMAGE}:4.6.1 `);
            expect(created()[0]).toContain(`${env.IMAGE}:4.6.1-amd64 ${env.IMAGE}:4.6.1-arm64`);
            expect(fs.readFileSync(path.join(dir, 'output'), 'utf8')).toBe('digest=sha256:abc\n');
        });

        (hasJq ? test : test.skip).each([
            ['compressed', ['tar+gzip', 'tar+gzip'], true],
            ['partly not compressed', ['tar+gzip', 'tar'], false],
            ['empty', [], false],
        ])('an image that is %s', (_, kinds, good) => {
            const layers = kinds.map(kind => ({
                size: 1,
                mediaType: `application/vnd.oci.image.layer.v1.${kind}`,
            }));
            fs.mkdirSync(path.join(dir, 'saved/blobs/sha256'), { recursive: true });
            fs.writeFileSync(
                path.join(dir, 'saved/index.json'),
                JSON.stringify({ manifests: [{ digest: 'sha256:abc' }] })
            );
            fs.writeFileSync(path.join(dir, 'saved/blobs/sha256/abc'), JSON.stringify({ layers }));
            stub('docker', 'tar -cf "$3" -C "$DIR/saved" index.json blobs');
            const { run: script } = jobs.build.steps.find(one => one.name === 'Compressed');
            const { status } = run(['-eo', 'pipefail', '-c', script], { ARCH: 'arm64' });
            expect(status === 0).toBe(good);
        });

        (hasJq ? test : test.skip)('makes the one with a browser under a name of its own', () => {
            const more = { KIND: '-browser', VERSION: '4.6.1-browser', DIGEST: 'sha256:abc' };
            expect(runStep('Upload both images under one version', more).status).toBe(0);
            stub('gh', `echo '[[{"tag_name":"v4.6.1"}]]'`);
            expect(runStep('Move the other tags', more).status).toBe(0);
            expect(calls()[0]).toBe('load --input images/image-amd64-browser.tar.gz');
            const names = calls()
                .filter(line => line.includes('imagetools create') || line.startsWith('push'))
                .flatMap(line => line.match(/(?<=(--tag|push) \S+:)\S+/g));
            expect(names.every(name => name.includes('-browser'))).toBe(true);
            expect(names.slice(-2)).toEqual(['4-browser', 'latest-browser']);
        });

        test.each([
            ['ARG WITH_BROWSER=', '["", "-browser"]'],
            ['FROM node', '[""]'],
        ])('a release with "%s" has the images %s', (line, kinds) => {
            stub(
                'gh',
                `case "$*" in *Dockerfile*) echo '${line}' ;; *) echo '[[{"tag_name":"v4.6.1"}]]' ;; esac`
            );
            const { run: script } = jobs.version.steps.find(one => one.id === 'version');
            const files = {
                GITHUB_OUTPUT: path.join(dir, 'output'),
                GITHUB_STEP_SUMMARY: '/dev/null',
            };
            expect(run(['-eo', 'pipefail', '-c', script], { ...env, ...files }).status).toBe(0);
            expect(fs.readFileSync(files.GITHUB_OUTPUT, 'utf8')).toContain(`kinds=${kinds}\n`);
        });

        test('stops before the version when an upload fails', () => {
            const { status } = runStep('Upload both images under one version', {
                BROKEN_PUSH: '4.6.1-arm64',
            });
            expect(status).not.toBe(0);
            expect(created()).toEqual([]);
        });

        test('moves the other tags to that same image', () => {
            stub('gh', `echo '[[{"tag_name":"v4.6.1"}],[{"tag_name":"v4.5.0"}]]'`);
            expect(runStep('Move the other tags', { DIGEST: 'sha256:abc' }).status).toBe(0);
            expect(created()).toEqual(
                ['4.6.1', '4.6', '4', 'latest'].map(
                    tag =>
                        `buildx imagetools create --tag ${env.IMAGE}:${tag} ${env.IMAGE}@sha256:abc`
                )
            );
        });

        test.each([
            ['right away', 1, true],
            ['after a moment', 4, true],
            ['never', 99, false],
        ])('a visitor can download it %s', (_, from, good) => {
            stub(
                'docker',
                `echo "$*" >> "$DIR/calls"
                 [ "$1" = logout ] || [ "$(wc -l < "$DIR/calls")" -gt ${from} ]`
            );
            const { status, output } = runStep('Everybody can download it');
            expect(status === 0).toBe(good);
            expect(calls()[0]).toBe('logout ghcr.io');
            expect(output.includes('::error::')).toBe(!good);
        });

        test('nothing happens to the tags when GitHub does not answer', () => {
            stub('gh', 'exit 1');
            expect(runStep('Move the other tags', { DIGEST: 'sha256:abc' }).status).not.toBe(0);
            expect(fs.existsSync(path.join(dir, 'calls'))).toBe(false);
        });

        test.each(['latest', 'v4.6', '4.6.1', 'v4.6.1"; id; "', 'v4.6.1\nx=y'])(
            'refuses the tag %j',
            tag => {
                stub('gh', 'echo "called" >> "$DIR/calls"');
                const [{ run: script }] = jobs.version.steps.filter(one => one.id === 'version');
                const { status, output } = run(['-eo', 'pipefail', '-c', script], { TAG: tag });
                expect(status).toBe(1);
                expect(output).toContain('looks like v4.6.1');
                expect(fs.existsSync(path.join(dir, 'calls'))).toBe(false);
            }
        );
    });
});

describe('the workflow', () => {
    const { on, jobs, permissions } = load('.github/workflows/image.yml');
    const text = fs.readFileSync(path.join(root, '.github/workflows/image.yml'), 'utf8');
    const PUBLISH = "needs.version.outputs.publish == 'true'";

    test('runs for a published release, and by hand without publishing unless asked', () => {
        expect(on.release).toEqual({ types: ['published'] });
        expect(on.workflow_dispatch.inputs.dry_run.default).toBe(true);
        expect(Object.keys(on)).toHaveLength(2);
        expect(jobs.version.outputs.publish).toBe(
            "${{ github.event_name == 'release' || !inputs.dry_run }}"
        );
    });

    test('only the last job can publish, after both images passed the checks of CI', () => {
        expect(permissions).toEqual({ contents: 'read' });
        const allowed = Object.keys(jobs).filter(name => jobs[name].permissions);
        expect(allowed).toEqual(['publish']);
        expect(jobs.publish.needs).toEqual(['version', 'build']);
        expect(jobs.publish.if).toBe(PUBLISH);
        expect(jobs.build.strategy.matrix.arch).toEqual(['amd64', 'arm64']);
        expect(jobs.build.strategy.matrix.include).toEqual([
            { arch: 'amd64', runner: 'ubuntu-latest' },
            { arch: 'arm64', runner: 'ubuntu-26.04-arm' },
        ]);

        const steps = jobs.build.steps;
        expect(steps.some(one => one.run?.includes('__tests__/docker/check-image.sh'))).toBe(true);
        const check = steps.findIndex(one => one.name === 'Compressed');
        expect(check).toBeGreaterThan(-1);
        // Everything after the check only carries that same image to the last job
        for (const later of steps.slice(check + 1)) expect(later.if).toBe(PUBLISH);
        expect(steps.slice(check + 1).map(one => one.run || one.uses)).toEqual([
            'docker save "posterrama:$ARCH" | gzip -1 > "image-$ARCH$KIND.tar.gz"',
            expect.stringMatching(/^actions\/upload-artifact@/),
        ]);
        expect(text.match(/docker build |docker push/g)).toEqual(['docker build ', 'docker push']);

        const ci = load('.github/workflows/ci.yml').jobs.docker;
        expect(ci.steps.some(one => one.run?.includes('__tests__/docker/check-image.sh'))).toBe(
            true
        );
        expect(ci.strategy.matrix.browser).toEqual(['', 'true']);
    });

    test('no secrets, and nothing that somebody typed inside a command', () => {
        expect(text).not.toContain('secrets.');
        for (const { steps } of Object.values(jobs))
            for (const { run } of steps) expect(run || '').not.toContain('${{');
    });
});

describe('docker-compose.example.yml', () => {
    const { services, volumes } = load('docker-compose.example.yml');

    // Docker finds the data of somebody who built the image by the name of the folder and the volume
    test('uses the ready-made image with everything else as it was', () => {
        expect(load('docker-compose.example.yml').name).toBeUndefined();
        expect(volumes).toEqual({ 'posterrama-data': null });
        expect(services).toEqual({
            posterrama: {
                image: `${load('.github/workflows/image.yml').env.IMAGE}:latest`,
                container_name: 'posterrama',
                hostname: 'posterrama',
                restart: 'unless-stopped',
                ports: ['4000:4000'],
                environment: { TZ: 'Etc/UTC' },
                volumes: ['posterrama-data:/data'],
            },
        });
    });

    test('can still build it, by following its own words', () => {
        const text = fs
            .readFileSync(path.join(root, 'docker-compose.example.yml'), 'utf8')
            .replace(/^( +)(image:)/m, '$1# $2')
            .replace(/^( +)# (build:)/m, '$1$2');
        const { posterrama } = yaml.load(text).services;
        expect(posterrama.image).toBeUndefined();
        expect(posterrama).toEqual({ ...services.posterrama, image: undefined, build: '.' });
    });
});
