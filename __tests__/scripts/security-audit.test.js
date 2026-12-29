/**
 * Runs scripts/security-audit-filtered.sh with a stand-in npm: what npm audit answers decides
 * whether the check passes.
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const script = path.resolve(__dirname, '..', '..', 'scripts', 'security-audit-filtered.sh');
// Real jq, wherever it is installed. GitHub has it; on another machine it may be missing
const jq = spawnSync('bash', ['-c', 'command -v jq'], { encoding: 'utf8' }).stdout.trim();
const withJq = jq || process.env.CI ? test : test.skip;
let bin;

beforeEach(() => {
    bin = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-audit-'));
});
afterEach(() => fs.rmSync(bin, { recursive: true, force: true }));

function audit(answer, exitCode, tools = `${path.dirname(jq)}:/usr/bin:/bin`) {
    const text = typeof answer === 'string' ? answer : JSON.stringify(answer);
    fs.writeFileSync(path.join(bin, 'answer'), text);
    fs.writeFileSync(
        path.join(bin, 'npm'),
        `#!/bin/bash\nwhile read -r line || [ -n "$line" ]; do echo "$line"; done < "${bin}/answer"\nexit ${exitCode}\n`,
        { mode: 0o755 }
    );
    const result = spawnSync('/bin/bash', [script], {
        encoding: 'utf8',
        env: { PATH: tools ? `${bin}:${tools}` : bin },
    });
    return { status: result.status, output: result.stdout + result.stderr };
}
const found = (name, severity, via = [{ title: 'Made-up hole' }]) => ({
    vulnerabilities: { [name]: { name, severity, via } },
});

describe('security audit', () => {
    withJq('passes when nothing was found', () => {
        expect(audit({ vulnerabilities: {} }, 0)).toMatchObject({ status: 0 });
    });

    withJq('fails when npm could not reach the registry', () => {
        const { status, output } = audit({ error: { code: 'ENOTFOUND' } }, 1);
        expect(output).toMatch(/nothing was checked/);
        expect(output).toMatch(/ENOTFOUND/);
        expect(status).toBe(1);
    });

    withJq.each(['', 'not json'])('fails on the answer "%s"', answer => {
        expect(audit(answer, 0).status).toBe(1);
    });

    // These come in through axios and @ctrl/plex
    withJq.each(['form-data', 'xml2js', 'some-package'])('fails on a hole in %s', name => {
        const { status, output } = audit(found(name, 'critical'), 1);
        expect(output).toContain(`${name} (critical): Made-up hole`);
        expect(status).toBe(1);
    });

    withJq('names the package a hole comes in through', () => {
        const { output } = audit(found('outer', 'high', ['inner']), 1);
        expect(output).toContain('outer (high): through inner');
    });

    withJq('passes with only lower ones, and says so', () => {
        const { status, output } = audit(found('some-package', 'moderate'), 1);
        expect(output).toMatch(/1 package\(s\)/);
        expect(status).toBe(0);
    });

    test('fails without jq', () => {
        const { status, output } = audit({ vulnerabilities: {} }, 0, '');
        expect(output).toMatch(/jq is not installed/);
        expect(status).toBe(1);
    });
});
