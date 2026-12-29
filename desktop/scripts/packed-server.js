/** Is everything that the server needs in the packed program? Without a part of it nothing starts. */
const fs = require('fs');
const path = require('path');

/** The kinds of processor that a program is for */
const ARCHS = { darwin: ['arm64', 'x64'], win32: ['x64'] };

/**
 * @param {string} dir - The folder of the server
 * @param {string} platform - darwin or win32
 * @returns {string[]} The packages and compiled parts that are missing
 */
function missingParts(dir, platform) {
    const has = name => fs.existsSync(path.join(dir, 'node_modules', name));
    const { dependencies } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const compiled = ARCHS[platform].flatMap(arch => [
        `@img/sharp-${platform}-${arch}`,
        // On Windows this one is inside the other
        ...(platform === 'darwin' ? [`@img/sharp-libvips-${platform}-${arch}`] : []),
        `bcrypt/prebuilds/${platform}-${arch}`,
    ]);
    return [
        ...Object.keys(dependencies).filter(name => !has(`${name}/package.json`)),
        ...compiled.filter(name => !has(name)),
    ];
}

module.exports = { ARCHS, missingParts };
