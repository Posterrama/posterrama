/**
 * Ties a login to the password it was made with, so that changing the password logs out every
 * browser and not only the one that changed it.
 *
 * @module middleware/password-session
 */

const crypto = require('crypto');

/** Fingerprint of the current admin password; says nothing about the password itself */
function currentPasswordMark() {
    return crypto
        .createHash('sha256')
        .update(`posterrama-session:${process.env.ADMIN_PASSWORD_HASH || ''}`)
        .digest('hex')
        .slice(0, 32);
}

/**
 * The value to store as `req.session.user` after a successful login
 * @param {string} username
 */
function createSessionUser(username) {
    return { username, passwordMark: currentPasswordMark() };
}

/** Drops logins made with an earlier password. Belongs right after the session middleware. */
function dropOutdatedLogin(req, _res, next) {
    const user = req.session?.user;
    if (user && user.passwordMark !== currentPasswordMark()) delete req.session.user;
    next();
}

module.exports = { createSessionUser, dropOutdatedLogin };
