/** Which address counts for the list of screens that need no connection */
const express = require('express');
const { applyTrustProxy } = require('../../middleware');
const { deviceBypassMiddleware, __testSetAllowList } = require('../../middleware/deviceBypass');

const bypassOf = (peer, forwarded) => {
    const app = express();
    applyTrustProxy(app);
    const req = Object.create(app.request);
    Object.assign(req, {
        app,
        url: '/admin',
        socket: { remoteAddress: peer },
        connection: { remoteAddress: peer },
        headers: forwarded ? { 'x-forwarded-for': forwarded } : {},
    });
    deviceBypassMiddleware(req, {}, () => {});
    return req.deviceBypass === true;
};
beforeEach(() => __testSetAllowList(['127.0.0.1', '::1', '192.168.1.20']));

test.each([
    ['this computer', '127.0.0.1', '', true],
    ['this computer, in the other way of writing', '::ffff:127.0.0.1', '', true],
    ['a screen on the list', '192.168.1.20', '', true],
    ['another screen', '192.168.1.30', '', false],
    ['a screen on the list, through a proxy here', '127.0.0.1', '192.168.1.20', true],
    ['another screen, through a proxy here', '127.0.0.1', '192.168.1.30', false],
    ['another screen that says to be this computer', '192.168.1.30', '127.0.0.1', false],
    ['another screen that says to be this computer (IPv6)', '192.168.1.30', '::1', false],
    ['somebody on the internet', '8.8.8.8', '127.0.0.1', false],
])('%s', (_who, peer, forwarded, expected) => {
    expect(bypassOf(peer, forwarded)).toBe(expected);
});
