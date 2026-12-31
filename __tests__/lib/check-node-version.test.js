const {
    checkNodeVersion,
    nodeUpgrade,
    REQUIRED_MAJOR,
    REQUIRED_MINOR,
} = require('../../lib/check-node-version');
const pkg = require('../../package.json');

const check = version => {
    const print = jest.fn();
    const exit = jest.fn();
    const supported = checkNodeVersion(version, print, exit);
    return { supported, text: print.mock.calls.flat().join('\n'), exit };
};

test('uses the version of package.json', () => {
    expect(pkg.engines.node).toBe(`>=${REQUIRED_MAJOR}.${REQUIRED_MINOR}.0`);
});

test.each(['v24.11.0', 'v25.0.0', 'v26.1.0'])('says nothing on %s', version => {
    const result = check(version);
    expect(result).toMatchObject({ supported: true, text: '' });
    expect(result.exit).not.toHaveBeenCalled();
});

test.each(['v18.20.0', 'v20.11.1', 'v22.13.0', 'v24.10.0'])('warns but starts on %s', version => {
    const result = check(version);
    expect(result.text).toContain(`needs Node.js 24.11 or newer. This is Node.js ${version}`);
    expect(result.exit).not.toHaveBeenCalled();
});

test('stops on a version that cannot run it', () => {
    expect(check('v16.20.0').exit).toHaveBeenCalledWith(1);
});

test.each([
    ['v22.13.0', '/opt/posterrama', { version: '22.13.0', needed: 24, installer: true }],
    ['v23.1.0', '/home/me/posterrama', { version: '23.1.0', needed: 24, installer: false }],
    ['v24.0.0', '/opt/posterrama', undefined],
    ['v26.1.0', '/opt/posterrama', undefined],
])('what the admin says about %s in %s', (version, appDir, answer) => {
    expect(nodeUpgrade({ version, appDir, platform: 'linux' })).toEqual(answer);
});

test('the installer is only for Linux', () => {
    const here = { version: 'v22.13.0', appDir: '/opt/posterrama', platform: 'darwin' };
    expect(nodeUpgrade(here)?.installer).toBe(false);
});

test('server.js checks before it loads anything else', () => {
    const source = require('fs').readFileSync(require.resolve('../../server.js'), 'utf8');
    expect(source.match(/require\('[^']+'\)/)[0]).toBe("require('./lib/check-node-version')");
});
