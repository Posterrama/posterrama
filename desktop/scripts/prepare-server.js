#!/usr/bin/env node
/**
 * Puts the server with its packages in dist/server, ready to go into the program:
 *   node scripts/prepare-server.js [darwin|win32]
 *
 * Takes the files that git knows, so no settings or copies of this computer, and the packages of
 * package-lock.json. A program for macOS works on both kinds of Mac, so it gets the parts for both.
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const OUT = path.join(__dirname, '..', 'dist', 'server');

// The same parts as in the Docker image, see .dockerignore
const PARTS = [
    'package.json',
    'package-lock.json',
    '.npmrc',
    'LICENSE',
    'server.js',
    'swagger.js',
    'ecosystem.config.js',
    'config.schema.json',
    'config.example.json',
    'config.example.env',
    'config',
    'lib',
    'middleware',
    'public',
    'routes',
    'services',
    'sources',
    'utils',
    'scripts/reset-admin-password.js',
];
const ARCHS = { darwin: ['arm64', 'x64'], win32: ['x64'] };
const ONLY_FOR_BUILDING = ['.npmrc', 'package-lock.json', 'node_modules/.package-lock.json'];

/** Packages can bring compiled parts for every system in folders such as darwin-arm64 */
function removeOtherSystems(modules, platform, archs) {
    const visit = dir => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            const full = path.join(dir, entry.name);
            if (path.basename(dir) !== 'prebuilds') visit(full);
            else if (!archs.some(arch => entry.name === `${platform}-${arch}`))
                fs.rmSync(full, { recursive: true });
        }
    };
    visit(modules);
}

function prepareServer(platform = process.platform) {
    const archs = ARCHS[platform];
    if (!archs) throw new Error(`There is no program for ${platform}`);
    fs.rmSync(OUT, { recursive: true, force: true, maxRetries: 5 });

    const files = execFileSync('git', ['ls-files', '-z', '--', ...PARTS], {
        cwd: ROOT,
        encoding: 'utf8',
    })
        .split('\0')
        .filter(Boolean);
    for (const file of files) {
        fs.mkdirSync(path.dirname(path.join(OUT, file)), { recursive: true });
        fs.copyFileSync(path.join(ROOT, file), path.join(OUT, file));
    }

    const install = (dir, arch) =>
        execFileSync(
            process.platform === 'win32' ? 'npm.cmd' : 'npm',
            [
                'ci',
                '--omit=dev',
                '--ignore-scripts',
                '--no-audit',
                '--no-fund',
                `--os=${platform}`,
                `--cpu=${arch}`,
            ],
            { cwd: dir, stdio: 'inherit', shell: process.platform === 'win32' }
        );
    install(OUT, archs[0]);
    for (const arch of archs.slice(1)) {
        // sharp is a package of its own for every system, and npm installs those of one
        const other = `${OUT}-${arch}`;
        fs.rmSync(other, { recursive: true, force: true });
        fs.mkdirSync(other, { recursive: true });
        for (const name of ['package.json', 'package-lock.json', '.npmrc'])
            fs.copyFileSync(path.join(ROOT, name), path.join(other, name));
        install(other, arch);
        fs.cpSync(path.join(other, 'node_modules/@img'), path.join(OUT, 'node_modules/@img'), {
            recursive: true,
        });
        fs.rmSync(other, { recursive: true });
    }

    removeOtherSystems(path.join(OUT, 'node_modules'), platform, archs);
    // Links to scripts that are only used in a terminal, and cannot be signed
    fs.rmSync(path.join(OUT, 'node_modules/.bin'), { recursive: true, force: true });
    for (const name of ONLY_FOR_BUILDING) fs.rmSync(path.join(OUT, name), { force: true });
    fs.writeFileSync(path.join(OUT, '.for'), platform);
    return OUT;
}

module.exports = { PARTS, prepareServer };

if (require.main === module) {
    prepareServer(process.argv[2]);
    console.log(`The server is ready in ${path.relative(process.cwd(), OUT)}`);
}
