const http = require('http');
const { createShutdownHandler } = require('../../lib/graceful-shutdown');

const logger = { info: jest.fn(), warn: jest.fn() };
const build = options =>
    createShutdownHandler({ logger, getServers: () => [], stop: [], flush: [], ...options });

test('stops, saves and then exits, once', async () => {
    const steps = [];
    const exit = jest.fn(() => steps.push('exit'));
    const stop = build({
        stop: [() => steps.push('stop')],
        flush: [async () => steps.push('flush')],
        cleanup: () => steps.push('cleanup'),
        exit,
    });
    await Promise.all([stop('SIGTERM'), stop('SIGINT')]);
    expect(steps).toEqual(['stop', 'flush', 'flush', 'cleanup', 'exit']);
    expect(exit).toHaveBeenCalledTimes(1);
});

test('a failing step does not prevent saving', async () => {
    const flush = jest.fn();
    const exit = jest.fn();
    const failing = () => {
        throw new Error('no');
    };
    await build({ stop: [failing], flush: [flush], cleanup: () => {}, exit })('SIGTERM');
    expect(flush).toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(0);
});

test('exits after the time limit when a step hangs', async () => {
    await new Promise(resolve => {
        build({
            stop: [() => new Promise(() => {})],
            cleanup: () => {},
            timeoutMs: 50,
            exit: resolve,
        })('SIGTERM');
    });
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/too long/), expect.anything());
});

test('closes connections that stay open', async () => {
    const server = http.createServer(() => {});
    await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
    const hanging = http.get({ host: '127.0.0.1', port: server.address().port });
    hanging.on('error', () => {});
    await new Promise(resolve => server.once('request', resolve));
    const exit = jest.fn();
    await build({ getServers: () => [server], cleanup: () => {}, drainMs: 50, exit })('SIGTERM');
    expect(server.listening).toBe(false);
    expect(exit).toHaveBeenCalled();
});
