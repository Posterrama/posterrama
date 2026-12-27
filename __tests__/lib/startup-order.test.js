/**
 * config/environment reads process.env once, when it is loaded. The modules that server.js needs
 * before it has read .env must therefore not load it: settings from .env (such as SERVER_PORT)
 * would be ignored and every restart would create a new SESSION_SECRET, logging everyone out.
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');

test('nothing loads config/environment before .env has been read', () => {
    const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
    const before = source.slice(0, source.indexOf('initializeEnvironment(__dirname)'));
    const modules = [...before.matchAll(/^[^/\n]*require\('(\.\/[^']+)'\)/gm)].map(m => m[1]);
    expect(modules).toContain('./lib/jellyfin-helpers');

    const script = `
        for (const name of ${JSON.stringify(modules)}) {
            require(name);
            if (require.cache[require.resolve('./config/environment')]) {
                console.log('loaded by ' + name);
                break;
            }
        }
        process.exit(0);`;
    const output = execFileSync(process.execPath, ['-e', script], {
        cwd: root,
        env: { ...process.env, NODE_ENV: 'test' },
        encoding: 'utf8',
    });
    expect(output).not.toContain('loaded by');
});
