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

/** A phone in the pocket of its owner stays logged in for a year after it was last used, a browser a week */
const PHONE_STAYS = 365 * 24 * 60 * 60 * 1000;
function stayLoggedIn(session) {
    session.cookie.maxAge = PHONE_STAYS;
}

/** Whether this login was made with an earlier password. Not for requests without a login. */
function isOfEarlierPassword(user) {
    return !!user && user.passwordMark !== currentPasswordMark();
}

/** Forgets that the password was right and that only the 2FA code is still to come */
function forgetHalfway(session) {
    delete session.tfa_required;
    delete session.tfa_user;
    delete session.tfa_stays;
}

/** Drops logins made with an earlier password. Belongs right after the session middleware. */
function dropOutdatedLogin(req, _res, next) {
    if (isOfEarlierPassword(req.session?.user)) delete req.session.user;
    if (isOfEarlierPassword(req.session?.tfa_user)) forgetHalfway(req.session);
    next();
}

module.exports = {
    createSessionUser,
    forgetHalfway,
    dropOutdatedLogin,
    isOfEarlierPassword,
    stayLoggedIn,
};
