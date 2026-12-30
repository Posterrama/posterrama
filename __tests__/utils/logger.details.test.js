/** What is logged along with a message: no secrets in it, and error.log only for errors */
const axios = require('axios');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { inspect } = require('util');
const logger = require('../../utils/logger');

const TOKEN = 'abc-DEF_123';
const lastLine = () => logger.memoryLogs.at(-1);

let level;
beforeAll(() => {
    level = logger.level;
    logger.level = 'debug';
});
afterAll(() => (logger.level = level));

describe('the error of an HTTP client', () => {
    let error, server;
    beforeAll(async () => {
        server = http.createServer((req, res) => res.writeHead(404).end());
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const address = `http://127.0.0.1:${server.address().port}/photo?X-Plex-Token=${TOKEN}`;
        error = await axios.get(address, { headers: { 'X-Plex-Token': TOKEN } }).catch(e => e);
        expect(error.config.headers['X-Plex-Token']).toBe(TOKEN);
    });
    afterAll(() => new Promise(resolve => server.close(resolve)));

    test.each([
        ['on its own', () => logger.error('Download failed:', error)],
        ['among the details', () => logger.error('Download failed:', { error })],
        ['as the message', () => logger.error(error)],
    ])('has no token in the log %s', (_, write) => {
        write();
        const line = inspect(lastLine(), { depth: 20 });
        expect(line).not.toContain(TOKEN);
        expect(line).toContain('404');
        // The caller can still use it
        expect(error.config.headers['X-Plex-Token']).toBe(TOKEN);
    });
});

test('secrets in objects within objects are hidden, the rest stays', () => {
    const details = {
        servers: [{ name: 'attic', token: TOKEN, url: `http://attic/?api_key=${TOKEN}` }],
        headers: new Headers({ authorization: TOKEN }),
        hasToken: true,
        tokenEnvVar: 'PLEX_TOKEN',
        apiKey: '',
    };
    logger.info('Servers', details);
    expect(lastLine()).toMatchObject({
        servers: [
            {
                name: 'attic',
                token: '***REDACTED***',
                url: 'http://attic/?api_key=***REDACTED***',
            },
        ],
        hasToken: true,
        tokenEnvVar: 'PLEX_TOKEN',
        apiKey: '',
    });
    expect(details.servers[0].token).toBe(TOKEN);
});

test('objects that refer to themselves or cannot be written do not stop the log', () => {
    const loop = { name: 'loop' };
    loop.self = loop;
    const broken = {
        toJSON() {
            throw new Error('no');
        },
    };
    logger.info('Odd', { loop, broken, when: new Date(0) });
    expect(lastLine()).toMatchObject({
        loop: { name: 'loop', self: '[Circular]' },
        broken: '[Unserializable Object]',
        when: '1970-01-01T00:00:00.000Z',
    });
});

test('error.log stays for errors when the level changes', () => {
    const winston = require('winston');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-log-'));
    const file = (name, options) =>
        new winston.transports.File({ filename: path.join(dir, name), ...options });
    const errors = file('error.log', { level: 'error' });
    const all = file('combined.log');
    logger.add(errors).add(all);
    try {
        logger.setLevel('info');
        expect([errors.level, all.level, logger.level]).toEqual(['error', 'info', 'info']);
    } finally {
        logger.remove(errors).remove(all);
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
