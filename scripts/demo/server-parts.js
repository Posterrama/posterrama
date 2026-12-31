/**
 * What the parts of the server that also run in the demo expect around them. By the name they ask
 * for; the build puts these in the place of the real ones.
 */
const { state } = require('./state');
const live = require('./live');

/** Every route that a router of the server was given: its last handler answers */
const express = {
    Router() {
        const routes = {};
        const add =
            method =>
            (path, ...handlers) =>
                (routes[`${method} ${path}`] = handlers.pop());
        return { routes, get: add('GET'), put: add('PUT'), post: add('POST') };
    },
};

const quiet = () => {};
const logger = { debug: quiet, info: quiet, warn: quiet, error: quiet };

module.exports = {
    express,
    crypto: {
        randomUUID: () =>
            window.crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    },
    // Only for addresses that somebody types; nothing is connected here
    net: { isIPv6: text => /^[\da-f:]*:[\da-f:]*$/i.test(text) },
    // Nobody stays on this page long enough to have to forget something
    'lru-cache': {
        LRUCache: class extends Map {
            constructor() {
                super();
            }
        },
    },
    'utils/logger.js': logger,
    'utils/fileLocks.js': { configFile: { run: work => work() } },
    'utils/wsHub.js': {
        isConnected: id => state.screens.some(one => one.id === id && !one.by.isAway),
        sendToDevice: id => live.tell('device-updated', { id }),
        sendCommand: (id, { type }) => live.command(id, type),
    },
    'utils/own-posters.js': {
        ownPostersForScreen: async (_config, settings) => ({
            every: 10,
            order: 'in-turn',
            ...settings,
            pictures: settings?.enabled
                ? Object.entries(state.own).map(([title, { url }]) => ({ title, url }))
                : [],
        }),
    },
    'middleware/rateLimiter.js': { requestLimiter: null },
    'lib/config-helpers.js': {
        readConfig: async () => structuredClone(state.config),
        writeConfig: async next => {
            for (const key of Object.keys(state.config)) delete state.config[key];
            Object.assign(state.config, next);
        },
    },
    'lib/device-operations.js': { getBrowserIds: () => [] },
    'lib/playlist-cache.js': {
        getPlaylistCache: () => ({ cache: require('./library').playlist() }),
    },
};
