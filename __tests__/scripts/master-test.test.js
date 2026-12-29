/** Runs single phases of scripts/master-test.sh with stand-ins for npm and node. */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const content = fs.readFileSync(path.join(__dirname, '../../scripts/master-test.sh'), 'utf8');
let dir;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-master-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** What a phase prints when every program it asks answers with this exit code */
function phase(name, exitCode, settings = {}) {
    for (const program of ['npm', 'node'])
        fs.writeFileSync(path.join(dir, program), `#!/bin/bash\nexit ${exitCode}\n`, {
            mode: 0o755,
        });
    for (const file of ['README.md', 'config.json', 'config.schema.json', 'jest.config.js'])
        fs.writeFileSync(path.join(dir, file), '{}');
    const functions = content.slice(0, content.indexOf('# Main Execution'));
    fs.writeFileSync(path.join(dir, 'phase.sh'), `${functions}\n${name}\n`);
    const result = spawnSync('bash', ['phase.sh'], {
        cwd: dir,
        encoding: 'utf8',
        env: { PATH: `${dir}:/usr/bin:/bin`, ...settings },
    });
    return result.stdout + result.stderr;
}
const verdict = (output, check) =>
    output.split('\n').find(line => line.includes(`] ${check}... `)) || '';

test('undocumented routes fail the release check', () => {
    expect(verdict(phase('check_documentation', 1), 'Swagger documentation complete')).toMatch(
        /FAIL/
    );
    expect(verdict(phase('check_documentation', 0), 'Swagger documentation complete')).toMatch(
        /PASS/
    );
});

test('no coverage is not reported as a pass', () => {
    expect(verdict(phase('check_unit_tests', 1), 'Test coverage threshold')).toMatch(/WARNING/);
});

test('the fast run leaves out the tests with coverage', () => {
    const output = phase('check_unit_tests', 0, { SKIP_SLOW: 'true' });
    expect(verdict(output, 'Test coverage threshold')).toMatch(/SKIP/);
});

test('a check never passes in both branches', () => {
    // if ...; then pass else pass fi, with or without a text in between
    const both = content.match(/^( *)if .*\n\1 {4}pass\n(?:\1 {4}echo.*\n)*\1else\n\1 {4}pass$/gm);
    expect(both).toBeNull();
});

test('every file it runs exists', () => {
    const files = content.match(/\b(?:scripts|__tests__)\/[\w./-]+\.(?:js|sh)\b/g) || [];
    expect(files.length).toBeGreaterThan(3);
    const missing = files.filter(file => !fs.existsSync(path.join(__dirname, '../..', file)));
    expect(missing).toEqual([]);
});
