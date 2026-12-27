const v8 = require('v8');
const vm = require('vm');

// Exposes gc() at runtime, so tests do not need node --expose-gc
v8.setFlagsFromString('--expose-gc');
const gc = vm.runInNewContext('gc');

/**
 * Heap in use in MB after garbage collection. Without collecting first, the number includes
 * garbage and depends on when Node happens to clean up.
 * @returns {number}
 */
function heapUsedMB() {
    gc();
    return process.memoryUsage().heapUsed / 1024 / 1024;
}

module.exports = { heapUsedMB };
