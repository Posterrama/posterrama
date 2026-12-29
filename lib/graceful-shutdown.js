/**
 * Orderly stop: finish running requests, write pending data and say goodbye to MQTT, within a time
 * limit so that a hanging part cannot keep the process alive.
 */

/**
 * @param {Object} options
 * @param {Object} options.logger - Logger
 * @param {() => import('http').Server[]} options.getServers - Servers to stop
 * @param {Array<() => any>} options.stop - Stops timers and pollers; runs first
 * @param {Array<() => any>} options.flush - Writes pending data; runs again after the last request
 * @param {Array<() => any>} [options.disconnect] - Closes outside connections
 * @param {() => void} options.cleanup - Final synchronous cleanup
 * @param {number} [options.timeoutMs=5000] - Limit for the whole shutdown
 * @param {number} [options.drainMs=1500] - How long running requests may take
 * @param {(code: number) => void} [options.exit] - Ends the process
 * @returns {(signal: string) => Promise<void>} Signal handler
 */
function createShutdownHandler({
    logger,
    getServers,
    stop,
    flush,
    disconnect = [],
    cleanup,
    timeoutMs = 5000,
    drainMs = 1500,
    exit = code => process.exit(code),
}) {
    let started = false;

    const run = async tasks => {
        const results = await Promise.allSettled(tasks.map(async task => task()));
        for (const result of results) {
            if (result.status === 'rejected') {
                logger.warn('A shutdown step failed', { error: result.reason?.message });
            }
        }
    };

    const closeServer = server =>
        new Promise(resolve => {
            if (!server?.listening) return resolve(undefined);
            const force = setTimeout(() => {
                server.closeAllConnections?.();
                resolve(undefined);
            }, drainMs);
            server.close(() => {
                clearTimeout(force);
                resolve(undefined);
            });
            server.closeIdleConnections?.();
        });

    return async signal => {
        // Ctrl+C in a terminal and PM2 both deliver the signal more than once
        if (started) return;
        started = true;
        logger.info(`${signal} received, shutting down gracefully`);

        const limit = setTimeout(() => {
            logger.warn('Shutdown took too long, stopping now', { timeoutMs });
            exit(0);
        }, timeoutMs);

        await run(stop);
        await run([
            ...flush,
            ...disconnect,
            () => Promise.all(getServers().map(server => closeServer(server))),
        ]);
        // Requests that were still running may have changed something
        await run(flush);
        await run([cleanup]);

        clearTimeout(limit);
        exit(0);
    };
}

/**
 * The program for macOS and Windows asks for an orderly stop with a message, because Windows has no
 * signals. When that program itself is gone, nobody is left to stop the server later.
 * @param {(reason: string) => any} shutdown - From createShutdownHandler()
 * @param {NodeJS.Process} [me] - This process
 */
function stopWithProgram(shutdown, me = process) {
    if (!me.send) return;
    // The program reads what is printed here. Without it, printing fails: that may not come between
    // saving and stopping.
    for (const stream of [me.stdout, me.stderr]) stream?.on('error', () => {});
    me.on('message', message => {
        if (message === 'stop') shutdown('Request to stop');
    });
    me.on('disconnect', () => shutdown('End of the program'));
    if (!me.connected) shutdown('End of the program');
}

module.exports = { createShutdownHandler, stopWithProgram };
