/**
 * The files in public/ and how long a browser may keep them
 */

const express = require('express');
const logger = require('../utils/logger');

/** A file with a query; not under /api/, and not an address without an extension */
const VERSIONED = /^(?!\/api\/)[^?]*\.\w+\?/i;

/**
 * --- Static Asset Cache Busting Middleware ---
 * Allows appending ?v=<pkg.version> to static asset URLs and strips it so the real file is served.
 * Also sets long-term caching headers with immutable if version param present.
 */
function assetVersionQuery() {
    return (req, res, next) => {
        // Only files: an answer of the API is not the same tomorrow, and can be for one person
        if (req.method === 'GET' && VERSIONED.test(req.url)) {
            // Separate path and query
            const [pathname, queryString] = req.url.split('?');
            if (queryString) {
                const params = new URLSearchParams(queryString);
                const v = params.get('v');
                if (v) {
                    // Remove v param for static handler
                    params.delete('v');
                    const remaining = params.toString();
                    req.url = remaining ? `${pathname}?${remaining}` : pathname;
                    // Strong caching only when version param supplied (asset fingerprinting)
                    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
                }
            }
        }
        next();
    };
}

/** Disable ALL caching for admin files - they must ALWAYS be fresh */
function freshAdminFiles() {
    return (req, res, next) => {
        // The admin with its modules, the pages around it (login, setup) and the script of the displays
        const isAdminFile =
            /^\/admin-ui\/|\/(admin|app|theme|entry|device-mgmt|screen-menu)\.(html|js|css)/.test(
                req.url
            );

        if (isAdminFile) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.setHeader('Pragma', 'no-cache');
            res.setHeader('Expires', '0');
            res.setHeader('Surrogate-Control', 'no-store');
        }
        next();
    };
}

/**
 * Serve static files from public/
 * @param {string} publicDir
 */
function publicFiles(publicDir) {
    return express.static(publicDir, {
        setHeaders: (res, _path) => {
            try {
                const url = res.req?.url || '';
                if (/[?&](v|cb)=/.test(url)) {
                    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
                    res.setHeader('Pragma', 'no-cache');
                    res.setHeader('Expires', '0');
                }
            } catch {
                // ignore
            }
        },
    });
}

/**
 * A display page with a slash at the end would look for its style and scripts in a folder of that
 * name. The address is relative, so it is also right behind a proxy that puts a folder before it.
 */
const DISPLAY_WITH_SLASH = /^\/(cinema|wallart|screensaver)\/$/i;
function withoutSlash(req, res) {
    const query = req.originalUrl.match(/\?.*$/)?.[0] || '';
    res.setHeader('Cache-Control', 'no-store');
    res.redirect(302, `../${req.params[0].toLowerCase()}${query}`);
}

/**
 * Block Next.js routes early to prevent MIME type errors from JSON 404 responses
 * These routes are injected by browser extensions, service workers, or stale caches
 */
function blockNextJs() {
    return (req, res, next) => {
        if (req.path.startsWith('/_next')) {
            logger.debug(`[Security] Blocked Next.js route attempt: ${req.path}`);
            res.status(404).type('text/plain').send('Not Found');
            return;
        }
        next();
    };
}

module.exports = {
    DISPLAY_WITH_SLASH,
    assetVersionQuery,
    blockNextJs,
    freshAdminFiles,
    publicFiles,
    withoutSlash,
};
