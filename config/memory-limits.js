/**
 * Memory limits that fit the machine. Used by ecosystem.config.js, also before the dependencies are
 * installed, so this may only use what Node.js has itself.
 */

const os = require('os');

const MB = 1024 * 1024;
const clamp = (value, min, max) => Math.round(Math.min(Math.max(value, min), max));

/** Memory in MB: of the machine, or less when a container has a limit of its own */
function availableMemoryMb() {
    const limit = process.constrainedMemory?.() || Infinity;
    return Math.min(os.totalmem(), limit) / MB;
}

/**
 * Also the smallest machine gets enough for a library of 30,000 titles, with several screens and the
 * pictures that go with it.
 * Without a limit Node.js would clean up too late on a small machine.
 * @param {number} [memoryMb] - Memory of the machine
 * @returns {{heapMb: number, restartMb: number}} Heap of Node.js, and the use at which PM2 restarts
 */
function memoryLimits(memoryMb = availableMemoryMb()) {
    return {
        heapMb: clamp(memoryMb / 2, 512, 4096),
        // Images are kept outside the heap
        restartMb: clamp(memoryMb * 0.75, 850, 6144),
    };
}

module.exports = { memoryLimits };
