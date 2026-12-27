const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

// In a process of its own: the port is read once, when the server starts
function portAtStart(extraEnv) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-port-'));
    try {
        fs.writeFileSync(path.join(dir, '.env'), 'SERVER_PORT=4000\nSESSION_SECRET=test\n');
        fs.writeFileSync(path.join(dir, 'config.json'), '{}');
        const { PATH, HOME } = process.env;
        return execFileSync(
            process.execPath,
            [
                '-e',
                `require(${JSON.stringify(path.resolve('lib/init.js'))}).initializeEnvironment(${JSON.stringify(dir)});
                 console.log('PORT=' + process.env.SERVER_PORT); process.exit(0)`,
            ],
            { cwd: dir, env: { PATH, HOME, NODE_ENV: 'production', ...extraEnv }, stdio: 'pipe' }
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

test.each([
    ['a port given at the start goes before .env', { SERVER_PORT: '8123' }, '8123'],
    ['without one, .env counts', {}, '4000'],
    ['PM2 may still know an old port, so .env counts', { SERVER_PORT: '8123', pm_id: '0' }, '4000'],
])('%s', (_, extraEnv, expected) => {
    expect(String(portAtStart(extraEnv))).toContain(`PORT=${expected}`);
});
