/**
 * The 4.0.0 release notes advise to remove SESSION_SECRET from .env to get a new one. Each case runs
 * in a process of its own with real files, like a server that starts.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const dotenv = require('dotenv');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..', '..');
const ADMIN = "ADMIN_USERNAME=tester\nADMIN_PASSWORD_HASH='$2b$04$made.up.hash'\n";
let dir;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-secret-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const envFile = () => path.join(dir, '.env');
const savedSecret = () => dotenv.parse(fs.readFileSync(envFile(), 'utf8')).SESSION_SECRET;

function run(script, extraEnv = {}) {
    const { PATH, HOME } = process.env;
    return spawnSync(process.execPath, ['-e', script], {
        cwd: dir,
        env: { PATH, HOME, NODE_ENV: 'production', ...extraEnv },
        encoding: 'utf8',
    });
}

const ensure = env =>
    run(
        `require(${JSON.stringify(path.join(root, 'config/session-secret'))})
            .ensureSessionSecret(${JSON.stringify(envFile())});
         console.log('SECRET=[' + process.env.SESSION_SECRET + ']'); process.exit(0)`,
        env
    ).stdout.match(/SECRET=\[(.*)\]/)[1];

describe('a missing SESSION_SECRET', () => {
    // A copy of the parts that check .env, because they look for it beside themselves
    test.each([
        ['is removed', ADMIN],
        ['is empty', `SESSION_SECRET=\n${ADMIN}`],
    ])('does not stop the server when the line %s', (_, content) => {
        for (const part of ['config', 'utils', 'lib', 'package.json', 'config.schema.json']) {
            fs.cpSync(path.join(root, part), path.join(dir, part), { recursive: true });
        }
        for (const part of ['config.example.env', 'config.example.json']) {
            fs.copyFileSync(path.join(root, part), path.join(dir, part));
        }
        fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'));
        fs.writeFileSync(envFile(), content);

        const result = run(`require('./config/'); console.log('STARTED'); process.exit(0)`);

        expect(result.stderr).not.toContain('Missing required environment variables');
        expect(result.stdout).toContain('STARTED');
        expect(savedSecret()).toMatch(/^[0-9a-f]{64}$/);
    });

    test('is made once, and used again after a restart', () => {
        fs.writeFileSync(envFile(), ADMIN);
        const first = ensure();
        expect(first).toMatch(/^[0-9a-f]{64}$/);
        expect(ensure()).toBe(first);
        expect(savedSecret()).toBe(first);
    });

    test('takes the place of the empty line and leaves everything else alone', () => {
        fs.writeFileSync(
            envFile(),
            `# Comment\nSESSION_SECRET=\nPLEX_TOKEN=abc\nSESSION_SECRET=\n`
        );
        const secret = ensure();
        expect(fs.readFileSync(envFile(), 'utf8')).toBe(
            `# Comment\nSESSION_SECRET=${secret}\nPLEX_TOKEN=abc\n`
        );
    });

    test('leaves .env readable by its owner only, without temporary files', () => {
        fs.writeFileSync(envFile(), ADMIN, { mode: 0o644 });
        ensure();
        expect(fs.statSync(envFile()).mode & 0o777).toBe(0o600);
        expect(fs.readdirSync(dir)).toEqual(['.env']);
    });

    test('does not hide the one in .env when the variable is empty outside it', () => {
        const kept = 'k'.repeat(40);
        fs.writeFileSync(envFile(), `SESSION_SECRET=${kept}\n`);
        expect(ensure({ SESSION_SECRET: '' })).toBe(kept);
    });
});

test('a secret that is too short is left for server.js to refuse', () => {
    fs.writeFileSync(envFile(), 'SESSION_SECRET=short\n');
    expect(ensure()).toBe('short');
    expect(fs.readFileSync(envFile(), 'utf8')).toBe('SESSION_SECRET=short\n');
});
