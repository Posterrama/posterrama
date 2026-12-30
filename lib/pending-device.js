/**
 * The screen whose QR code somebody scanned before logging in. The browser keeps it in a cookie until
 * the login is done: a session for it would leave a file behind for everybody who asks.
 */

const COOKIE = 'posterrama.device';
const MAX_AGE_MS = 60 * 60 * 1000;
// A cookie holds about 4000 characters, and one character of a name can take nine of them
const TEXT_MAX = 200;

const cookieOptions = /** @type {const} */ ({ httpOnly: true, sameSite: 'lax' });

/**
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {{deviceId: any, deviceName?: any}} device
 */
function rememberDevice(req, res, { deviceId, deviceName }) {
    const text = value => String(value ?? '').slice(0, TEXT_MAX);
    const params = new URLSearchParams({ id: text(deviceId), name: text(deviceName) });
    res.cookie(COOKIE, params.toString(), {
        ...cookieOptions,
        encode: String, // Done already
        maxAge: MAX_AGE_MS,
        secure: req.secure,
    });
}

/**
 * Where to go after the login: the page that adds the screen, or null when none was scanned
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @returns {string|null}
 */
function takeDeviceAddress(req, res) {
    const found = String(req.headers.cookie || '')
        .split(';')
        .map(part => part.trim())
        .find(part => part.startsWith(`${COOKIE}=`));
    if (!found) return null;
    res.clearCookie(COOKIE, cookieOptions);
    const params = new URLSearchParams(found.slice(COOKIE.length + 1));
    const id = params.get('id');
    if (!id) return null;
    const name = params.get('name') || id;
    return `/admin?auto-register=true&device-id=${encodeURIComponent(id)}&device-name=${encodeURIComponent(name)}`;
}

module.exports = { rememberDevice, takeDeviceAddress };
