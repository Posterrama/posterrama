/**
 * One question to Kodi, Home Assistant, the players of Plex or another player. The password or token
 * travels in a header, stays with the server that it belongs to, and is never part of an error.
 */

const nodeFetch = require('node-fetch');
const { resolveServerBase, authHeaders, insecureAgent } = require('../routes/helpers/image-origin');

// These are asked every few seconds, so one that hangs is not waited for
const TIMEOUT_MS = 5000;
const MAX_REDIRECTS = 2;
// Everything that a large Home Assistant knows is a few MB
const MAX_BYTES = 30 * 1024 * 1024;

const failed = (message, more) => Object.assign(new Error(message), more);

/**
 * @param {any} server - From playerServers()
 * @param {string} path
 * @param {{body?: any, method?: string, headers?: Object<string, string>, timeoutMs?: number, isText?: boolean}} [options] -
 *   With a body it is a POST
 * @returns {Promise<{data: any, date: number}>} The answer, and the clock of that server
 */
async function askPlayer(
    server,
    path,
    {
        body,
        method = body ? 'POST' : 'GET',
        headers = {},
        timeoutMs = TIMEOUT_MS,
        isText = false,
    } = {}
) {
    const base = resolveServerBase(server);
    if (!base) throw failed('Invalid URL', { code: 'ERR_INVALID_URL' });
    const signal = AbortSignal.timeout(timeoutMs);
    let url = new URL(`${base.basePath}${path}`, base.origin);
    for (let hop = 0; ; hop++) {
        let response;
        try {
            response = await nodeFetch(url.href, {
                method,
                headers: {
                    ...headers,
                    ...authHeaders(server),
                    Accept: isText ? '*/*' : 'application/json',
                    ...(body && { 'Content-Type': 'application/json' }),
                },
                body: body && JSON.stringify(body),
                redirect: 'manual',
                size: MAX_BYTES,
                signal,
                ...(url.protocol === 'https:' && base.insecure ? { agent: insecureAgent } : {}),
            });
        } catch (error) {
            if (signal.aborted) throw failed('Request timed out', { code: 'ETIMEDOUT' });
            throw error;
        }
        if (response.status >= 300 && response.status < 400) {
            response.body?.destroy?.();
            const next = new URL(response.headers.get('location') || '', url);
            const isSameServer =
                next.origin === url.origin ||
                (next.hostname === url.hostname && next.protocol === 'https:');
            if (hop >= MAX_REDIRECTS || !isSameServer)
                throw failed('Sent elsewhere', { status: 404 });
            url = next;
            continue;
        }
        if (!response.ok) {
            response.body?.destroy?.();
            throw failed(`The server answered with status ${response.status}`, {
                status: response.status,
            });
        }
        try {
            return {
                data: await (isText ? response.text() : response.json()),
                date: Date.parse(response.headers.get('date') || '') || Date.now(),
            };
        } catch (_) {
            if (signal.aborted) throw failed('Request timed out', { code: 'ETIMEDOUT' });
            throw failed('Not an answer of the API', { status: 404 });
        }
    }
}

module.exports = { askPlayer };
