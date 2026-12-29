/** Runs scripts/health-check.sh in a small made-up project, with a stand-in npm. */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const script = path.resolve(__dirname, '..', '..', 'scripts', 'health-check.sh');
let dir;

const write = (file, content, mode = 0o644) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content, { mode });
};
const run = () => {
    const result = spawnSync('bash', [script], {
        cwd: dir,
        encoding: 'utf8',
        env: { PATH: `${dir}/bin:${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: dir },
    });
    return { status: result.status, output: result.stdout + result.stderr };
};

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-health-'));
    write('bin/npm', '#!/bin/bash\nexit 0\n', 0o755);
    for (const file of ['package.json', 'config.json', '.prettierrc']) write(file, '{}');
    for (const file of [
        'eslint.config.js',
        'jest.config.js',
        'README.md',
        'node_modules/one/index.js',
        '__tests__/one.test.js',
        '.github/workflows/ci.yml',
    ])
        write(file, '');
    spawnSync('git', ['init', '-q', dir]);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

test('a healthy project passes, without any git hook', () => {
    const { status, output } = run();
    expect(output).not.toContain('FAIL');
    expect(output).toContain('Health check completed');
    expect(status).toBe(0);
});

test('failing tests make the check fail', () => {
    write('bin/npm', '#!/bin/bash\n[ "$1" != test ]\n', 0o755);
    const { status, output } = run();
    expect(output).toContain('Tests FAIL');
    expect(output).not.toMatch(/can only|Health check completed/);
    expect(status).toBe(1);
});
