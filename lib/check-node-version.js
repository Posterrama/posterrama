/**
 * Runs before any dependency is loaded, so it may only use what every Node.js version has.
 * A dependency that does not support an old version fails with an error nobody can place.
 */

'use strict';

// Keep equal to engines.node in package.json
const REQUIRED_MAJOR = 22;
const REQUIRED_MINOR = 13;
// From here on Posterrama still starts, with reduced functionality. An installation that was updated
// by an older updater lands here: a warning is better than displays that stay black.
const LOWEST_WORKING_MAJOR = 18;

/**
 * @param {string} version - Running version, such as v20.11.1
 * @param {(message: string) => void} print - Shows the explanation
 * @param {(code: number) => void} exit - Ends the process
 * @returns {boolean} Whether the version is supported
 */
function checkNodeVersion(version, print, exit) {
    const [major, minor = 0] = String(version).replace(/^v/, '').split('.').map(Number);
    if (major > REQUIRED_MAJOR || (major === REQUIRED_MAJOR && minor >= REQUIRED_MINOR))
        return true;

    const canStart = major >= LOWEST_WORKING_MAJOR;
    print(
        [
            '',
            '==================================================================',
            ` Posterrama needs Node.js ${REQUIRED_MAJOR}.${REQUIRED_MINOR} or newer. This is Node.js ${version}.`,
            canStart
                ? ' It starts anyway, but parts such as thumbnails and motion posters may not work.'
                : ' It cannot start on this version.',
            ' Upgrade by running the installer again (it keeps your settings):',
            '   curl -fsSL https://raw.githubusercontent.com/Posterrama/posterrama/main/install.sh | bash',
            ' or install a newer version from https://nodejs.org/ and restart Posterrama.',
            '==================================================================',
            '',
        ].join('\n')
    );
    if (!canStart) exit(1);
    return false;
}

module.exports = { checkNodeVersion, REQUIRED_MAJOR, REQUIRED_MINOR };
