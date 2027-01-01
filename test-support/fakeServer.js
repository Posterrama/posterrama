/**
 * A server on this computer that answers with what a test says, and remembers what was asked.
 */
const http = require('http');

/**
 * `answer` gets { method, path, query, headers, body } and gives [status, body, headers], null to
 * never answer, or 'break' to break the connection. It can be changed while the server runs.
 * @param {(asked: any) => any} answer
 */
async function startFakeServer(answer) {
    const fake = {
        answer,
        asked: /** @type {any[]} */ ([]),
        url: '',
        port: 0,
        stop: async () => {},
    };
    const listener = http.createServer((req, res) => {
        const parts = [];
        req.on('data', part => parts.push(part));
        req.on('end', () => {
            const url = new URL(String(req.url), 'http://fake');
            const text = Buffer.concat(parts).toString();
            const asked = {
                method: req.method,
                url: req.url,
                path: url.pathname,
                query: Object.fromEntries(url.searchParams),
                headers: req.headers,
                body: text ? JSON.parse(text) : undefined,
            };
            fake.asked.push(asked);
            const said = fake.answer(asked);
            if (!said) return;
            if (said === 'break') return req.destroy();
            const [status, body, headers] = said;
            res.writeHead(status, { 'content-type': 'application/json', ...headers });
            res.end(typeof body === 'string' ? body : JSON.stringify(body));
        });
    });
    await new Promise(resolve => listener.listen(0, '127.0.0.1', () => resolve(undefined)));
    fake.port = /** @type {import('net').AddressInfo} */ (listener.address()).port;
    fake.url = `http://127.0.0.1:${fake.port}`;
    fake.stop = () => {
        const closed = new Promise(resolve => listener.close(() => resolve(undefined)));
        listener.closeAllConnections();
        return closed;
    };
    return fake;
}

/** Everything that is logged from now on, as one text */
function listenToLog(logger) {
    const said = [];
    for (const level of ['error', 'warn', 'info', 'debug'])
        jest.spyOn(logger, level).mockImplementation((...words) => {
            said.push(
                JSON.stringify(words, (_key, one) =>
                    one instanceof Error ? { ...one, message: one.message, stack: one.stack } : one
                )
            );
            return logger;
        });
    return () => said.join('\n');
}

module.exports = { startFakeServer, listenToLog };
