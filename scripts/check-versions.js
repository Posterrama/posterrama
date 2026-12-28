#!/usr/bin/env node
/**
 * Every place that names the current version, or the oldest Node.js that Posterrama runs on, has to
 * agree with package.json.
 *
 *   npm run version:check          says what differs (also in CI and in jest)
 *   npm run version:set            writes the numbers of package.json everywhere
 *   npm run version:set -- 4.7.0   the same for a new version, package.json included
 *
 * Only looks at the places below, and at sentences such as "Node.js 22.13 or newer". Text about an
 * earlier version is left alone.
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const NUMBER = '\\d+\\.\\d+\\.\\d+(?:-[\\w.]+)?';

/**
 * `find` has the number between two groups. `need` is for a place where it has to be: without it,
 * the check would find nothing wrong after somebody rewrote the text.
 * is: version (4.6.1), node (22.13), nodeMajor (22), nodeMinor (13), or runsOn (22 or newer)
 */
const PLACES = [
    {
        file: 'package-lock.json',
        is: 'version',
        need: true,
        find: /(^\{\s*"name": "[^"]+",\s*"version": ")([^"]+)(")/g,
    },
    {
        file: 'package-lock.json',
        is: 'version',
        need: true,
        find: /("packages": \{\s*"": \{\s*"name": "[^"]+",\s*"version": ")([^"]+)(")/g,
    },
    {
        file: 'docs/openapi-latest.json',
        is: 'version',
        need: true,
        find: /("info": \{[^{}]*?"version": ")([^"]+)(")/g,
    },
    {
        file: '.github/ISSUE_TEMPLATE/bug.yml',
        is: 'version',
        need: true,
        find: new RegExp(`(placeholder: '?)(${NUMBER})()`, 'g'),
    },
    {
        file: 'scripts/manual-update.sh',
        is: 'version',
        need: true,
        find: new RegExp(`(manual-update\\.sh v?)(${NUMBER})()`, 'g'),
    },
    // The badge of README.md follows the releases by itself. This is for when a fixed one returns.
    { file: 'README.md', is: 'version', find: /(img\.shields\.io\/badge\/version-)([\w.]+)(-)/g },
    {
        file: 'lib/check-node-version.js',
        is: 'nodeMajor',
        need: true,
        find: /(REQUIRED_MAJOR = )(\d+)(;)/g,
    },
    {
        file: 'lib/check-node-version.js',
        is: 'nodeMinor',
        need: true,
        find: /(REQUIRED_MINOR = )(\d+)(;)/g,
    },
    { file: 'install.sh', is: 'nodeMajor', need: true, find: /(REQUIRED_NODE_MAJOR=)(\d+)(\n)/g },
    { file: 'install.sh', is: 'nodeMinor', need: true, find: /(REQUIRED_NODE_MINOR=)(\d+)(\n)/g },
    { file: 'README.md', is: 'runsOn', find: /(nodesource\.com\/setup_)(\d+)(\.x)/g },
    { file: 'Dockerfile', is: 'runsOn', find: /(FROM node:)(\d+)(\b)/g },
    // The oldest one in the list is the oldest one that is supported
    {
        file: '.github/workflows/ci.yml',
        is: 'nodeMajor',
        need: true,
        find: /(node: \[)(\d+)(,|\])/g,
    },
    { file: '.github/dependabot.yml', is: 'node', find: /(Posterrama supports )(\d+\.\d+)(\b)/g },
];

// Pages that have to say which Node.js is needed, in the words of the sentence below
const MUST_SAY_NODE = ['README.md', 'CONTRIBUTING.md', 'website/index.html'];
const NODE_SENTENCE =
    /(Node(?:\.js)?,?\s+(?:version\s+)?)(\d+(?:\.\d+){0,2})(\s+or\s+(?:newer|higher|later|above))/gi;
const TEXT = /\.(md|html|sh|yml|yaml|js|json)$/;
// Tests make up versions, and these say something about another program or an earlier version
const NOT_IN =
    /^(__tests__|test-support|docs\/(?:POC|api-specs|openapi-latest))|^package(-lock)?\.json$/;

const tracked = root =>
    execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
        cwd: root,
        encoding: 'utf8',
    })
        .split('\0')
        .filter(
            file => TEXT.test(file) && !NOT_IN.test(file) && file !== 'scripts/check-versions.js'
        );

/** What package.json says, in every form it is written in */
function expected({ version, engines }) {
    const [, major, minor, patch] = /^>=(\d+)\.(\d+)\.(\d+)$/.exec(engines?.node || '') || [];
    if (!patch) throw new Error('engines.node in package.json has to look like >=22.13.0');
    return { version, nodeMajor: major, nodeMinor: minor, node: `${major}.${minor}` };
}

/**
 * @param {string} [root] - The folder of the project
 * @param {{write?: boolean, files?: string[]}} [options] - files: where to look for the sentence
 * @returns {string[]} What differs, or what was changed
 */
function checkVersions(root = ROOT, { write = false, files = tracked(root) } = {}) {
    const read = file => fs.readFileSync(path.join(root, file), 'utf8');
    const want = expected(JSON.parse(read('package.json')));
    const said = [];

    const inspect = ({ file, is, find, need }) => {
        if (!fs.existsSync(path.join(root, file))) {
            if (need) said.push(`${file}: is not there`);
            return;
        }
        const before = read(file);
        let seen = 0;
        const after = before.replace(find, (all, start = '', number, end = '', ...rest) => {
            seen++;
            const right = is === 'runsOn' ? want.nodeMajor : want[is];
            const fits =
                is === 'runsOn'
                    ? Number(number) >= Number(right)
                    : number === right || (is === 'node' && number === `${right}.0`);
            if (fits) return all;
            const line = before.slice(0, rest[0]).split('\n').length;
            said.push(`${file}:${line}: ${number} has to be ${right}`);
            return `${start}${right}${end}`;
        });
        if (!seen && need) said.push(`${file}: does not name the ${is} any more where it should`);
        if (write && after !== before) fs.writeFileSync(path.join(root, file), after);
    };

    PLACES.forEach(inspect);
    for (const file of new Set([...MUST_SAY_NODE, ...files]))
        inspect({ file, is: 'node', find: NODE_SENTENCE, need: MUST_SAY_NODE.includes(file) });
    return said;
}

/** Put a new version in package.json */
function setVersion(root, version) {
    if (!new RegExp(`^${NUMBER}$`).test(version))
        throw new Error(`"${version}" is not a version such as 4.7.0`);
    const file = path.join(root, 'package.json');
    const text = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, text.replace(/("version": ")[^"]+/, `$1${version}`));
}

module.exports = { checkVersions, setVersion };

if (require.main === module) {
    const [first, version] = process.argv.slice(2);
    try {
        const write = first === '--write';
        if (write && version) setVersion(ROOT, version.replace(/^v/, ''));
        const said = checkVersions(ROOT, { write });
        if (write) {
            if (said.length) console.log(`Changed:\n  ${said.join('\n  ')}`);
            const left = checkVersions(ROOT);
            if (left.length) throw new Error(`Still wrong:\n  ${left.join('\n  ')}`);
            console.log('Every place has the numbers of package.json.');
        } else if (said.length) {
            throw new Error(
                `Not the same as package.json:\n  ${said.join('\n  ')}\nRun: npm run version:set`
            );
        } else {
            console.log('Every place that names a version agrees with package.json.');
        }
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
