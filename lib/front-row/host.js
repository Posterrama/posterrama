/**
 * Everything the closed part of Front Row may use of Posterrama. This is an agreement: a file that
 * somebody bought once has to keep working, so change it only with a new HOST_API in package.js.
 */
const express = require('express');

/**
 * @param {Object} deps
 * @param {any} deps.app - See start.js
 * @param {any} deps.logger
 * @param {import('express').RequestHandler} deps.isAuthenticated
 * @param {() => {text?: string, owner?: Object}} deps.getLicence
 * @param {() => any} deps.getSettings
 * @param {(settings: any, options?: {quiet?: boolean}) => void} deps.setSettings
 * @param {() => void} deps.onChange
 */
function makeHost({
    app,
    logger,
    isAuthenticated,
    getLicence,
    getSettings,
    setSettings,
    onChange,
}) {
    const stops = [];
    /** A mistake in something that comes back later stays there */
    const safe =
        fn =>
        async (...args) => {
            try {
                return await fn(...args);
            } catch (error) {
                logger.warn('[Front Row] Something went wrong', { error: error?.message });
            }
        };
    const admin = express.Router();
    admin.use(isAuthenticated);

    const host = Object.freeze({
        log: Object.freeze({
            info: text => logger.info(`[Front Row] ${text}`),
            warn: text => logger.warn(`[Front Row] ${text}`),
        }),
        licence: getLicence,
        /** After `set` the screens ask for their settings again, unless it is quiet */
        settings: Object.freeze({ get: getSettings, set: setSettings }),
        /** admin: /api/front-row/admin/…, only when logged in. screens: /api/front-row/… */
        routes: Object.freeze({ admin, screens: express.Router() }),
        /** The titles of the library, as copies */
        titles: () => structuredClone(app.getTitles() || []),
        onTitles: fn => {
            const off = app.onRefresh(safe(fn));
            if (typeof off === 'function') stops.push(off);
        },
        /** The evening of film night with its times and film, or null */
        evening: () => app.evening(),
        /** Plans film night: { time: '20:30', zone, film: { key, title, year }, screens }. The
         *  screens are only used when none were chosen for film night yet. */
        planEvening: plan => app.planEvening(plan),
        screens: () => app.screens(),
        /** The screens ask for their settings again */
        tell: ids => app.tell(ids),
        /** `call` does something there; `entities` gives { id, name } of these kinds, such as 'scene' */
        homeAssistant: Object.freeze({
            isConnected: () => app.hasHomeAssistant(),
            entities: kinds => app.homeAssistantEntities(kinds),
            call: (service, data) => app.homeAssistant(service, data),
        }),
        every: (ms, fn) => {
            const timer = setInterval(safe(fn), ms);
            timer.unref();
            stops.push(() => clearInterval(timer));
        },
        onStop: fn => stops.push(fn),
        changed: onChange,
    });

    return {
        host,
        stop: () => {
            for (const end of stops.splice(0)) {
                try {
                    end();
                } catch (error) {
                    logger.warn('[Front Row] Did not stop well', { error: error?.message });
                }
            }
        },
    };
}

module.exports = { makeHost };
