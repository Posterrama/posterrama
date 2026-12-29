const winston = require('winston');
const { logTime } = require('./logTime');
const Transport = require('winston-transport');
const { EventEmitter } = require('events');
const { types } = require('util');
const path = require('path');
const { DATA_DIR } = require('../config/paths');
const fs = require('fs');
const fsp = fs.promises;

// Create a single, long-lived EventEmitter for admin live events (SSE/WS)
// This must NOT be re-created per log entry; subscribers rely on a stable instance.
const events = new EventEmitter();

// Logs directory path
const logsDir = path.join(DATA_DIR, 'logs');
const ERROR_LOG = 'error.log';

let logsDirReadyPromise = null;
function ensureLogsDirReady() {
    if (!logsDirReadyPromise) {
        logsDirReadyPromise = fsp.mkdir(logsDir, { recursive: true });
    }
    return logsDirReadyPromise;
}

/**
 * @param {ExtendedLogger} inst
 */
function addFileTransports(inst) {
    // Guard: avoid duplicate file transports
    const hasCombined = inst.transports.some(t => {
        const filename = t ? /** @type {any} */ (t).filename : undefined;
        return filename && String(filename).endsWith(path.join('logs', 'combined.log'));
    });
    const hasError = inst.transports.some(t => {
        const filename = t ? /** @type {any} */ (t).filename : undefined;
        return filename && String(filename).endsWith(path.join('logs', 'error.log'));
    });
    if (hasCombined && hasError) return;

    inst.add(
        new winston.transports.File({
            filename: path.join(logsDir, ERROR_LOG),
            level: 'error',
            maxsize: 5242880,
            maxFiles: 5,
        })
    );
    inst.add(
        new winston.transports.File({
            filename: path.join(logsDir, 'combined.log'),
            maxsize: 5242880,
            maxFiles: 5,
        })
    );
}

/**
 * Best-effort async setup for disk logging.
 * Keeps logger initialization synchronous while avoiding fs.*Sync operations.
 * @param {ExtendedLogger} inst
 */
function scheduleDiskLogging(inst) {
    if (inst.__diskLoggingScheduled) return;
    inst.__diskLoggingScheduled = true;

    void ensureLogsDirReady()
        .then(() => {
            addFileTransports(inst);
        })
        .catch(() => {
            // Ignore; logger remains console+memory-only
        });
}

// Redaction patterns (case-insensitive) for sensitive tokens/keys
const HIDDEN = '***REDACTED***';
const REDACTION_PATTERNS = [
    /((?:X[-_]Plex[-_]Token|PLEX_TOKEN|JELLYFIN_API_KEY|api_?key)=)[^&\s"'<>,;]+/gi,
    /(Authorization:\s*Bearer\s+)[^\s"'<>,;]+/gi,
];
// Names of details that hold a secret, such as X-Plex-Token, apiKey and passwordHash
const SECRET_NAME = /(token|authorization|api[-_]?key|password|password[-_]?hash|secret|cookie)$/i;
// What an HTTP client adds to an error: the whole request with its keys, and the connection
const HTTP_ERROR_DETAILS = ['config', 'request', 'response'];

function redact(str) {
    if (typeof str !== 'string') return str;
    let out = str;
    for (const re of REDACTION_PATTERNS) {
        out = out.replace(re, `$1${HIDDEN}`);
    }
    return out;
}

const isPlainObject = value => {
    const parent = Object.getPrototypeOf(value);
    return parent === null || Object.getPrototypeOf(parent) === null;
};
const isError = value => value instanceof Error || types.isNativeError(value);

/**
 * A copy of the details of a log line without secrets, also in objects within objects. The original
 * belongs to the caller and stays as it is.
 * @param {any} value
 * @param {Map<object, any>} [done] - Copies so far, for objects that refer to each other
 */
function withoutSecrets(value, done = new Map()) {
    if (typeof value === 'string') return redact(value);
    if (typeof value !== 'object' || value === null || ArrayBuffer.isView(value)) return value;
    if (done.has(value)) return done.get(value);
    done.set(value, '[Circular]');

    let copy = value;
    if (Array.isArray(value)) {
        copy = value.map(item => withoutSecrets(item, done));
    } else if (isError(value)) {
        copy = { message: redact(value.message), ...cleanDetails(value, HTTP_ERROR_DETAILS, done) };
    } else if (typeof value.toJSON === 'function') {
        // Written like this anyway, such as a date, an address or the headers of a request
        try {
            copy = withoutSecrets(value.toJSON(), done);
        } catch (_) {
            // A log line must never stop what it is about
            copy = '[Unserializable Object]';
        }
    } else if (isPlainObject(value)) {
        copy = cleanDetails(value, [], done);
    }
    done.set(value, copy);
    return copy;
}

function cleanDetails(source, leaveOut, done) {
    const copy = {};
    for (const [name, value] of Object.entries(source)) {
        if (leaveOut.includes(name)) continue;
        const secret = typeof value === 'string' && value !== '' && SECRET_NAME.test(name);
        copy[name] = secret ? HIDDEN : withoutSecrets(value, done);
    }
    return copy;
}

// Format messages to handle objects and arrays + redact sensitive substrings
const formatMessage = winston.format(given => {
    // An error that is logged on its own is the line itself, and belongs to the caller too
    const { message, stack } = given;
    const info = { ...given, message, ...(isError(given) && { stack }) };
    if (typeof info.message === 'object' && info.message !== null) {
        try {
            info.message = JSON.stringify(
                withoutSecrets(info.message),
                (key, value) => {
                    if (key === '_raw' && value) return '[Raw Data Hidden]';
                    return value;
                },
                2
            );
        } catch (e) {
            info.message = '[Unserializable Object]';
        }
    }
    if (typeof info.message === 'string') {
        info.message = redact(info.message);
    }
    // winston spreads an error that is logged over the line itself
    if (isError(given) || isError(/** @type {any} */ (given)[Symbol.for('splat')]?.[0]))
        for (const name of HTTP_ERROR_DETAILS) delete info[name];
    return Object.assign(info, cleanDetails(info, [], new Map()));
});

function buildBaseFormat() {
    return winston.format.combine(
        // First: it adds the details of the call again, which would undo what comes after it
        winston.format.splat(),
        formatMessage(),
        winston.format.timestamp({ format: () => logTime() }),
        winston.format.errors({ stack: true }),
        winston.format.json()
    );
}

// Simple custom transport capturing logs in memory
function createMemoryTransport(inst) {
    const CustomTransport = class extends Transport {
        constructor(opts = {}) {
            super(opts);
            this.name = 'memory';
        }
        log(info, next) {
            setImmediate(() => {
                this.emit('logged', info);
            });
            try {
                // Use existing timestamp from Winston format
                const timestamp = info.timestamp || logTime();
                const entry = {
                    timestamp,
                    level: (info.level || '').toUpperCase(),
                    message:
                        typeof info.message === 'string'
                            ? info.message
                            : JSON.stringify(info.message),
                    ...Object.fromEntries(
                        Object.entries(info).filter(
                            ([key]) => !['timestamp', 'level', 'message'].includes(key)
                        )
                    ),
                };
                if (!inst.shouldExcludeFromAdmin || !inst.shouldExcludeFromAdmin(entry.message)) {
                    if (inst.memoryLogs.length >= 1000) inst.memoryLogs.shift();
                    inst.memoryLogs.push(entry);
                    events.emit('log', entry);
                }
            } catch (e) {
                // swallow
            }
            next();
        }
    };
    return new CustomTransport();
}

/**
 * @param {ExtendedLogger} inst
 * @param {Object} options
 * @param {boolean} [options.forTest]
 * @returns {winston.transport[]}
 */
function buildTransports(inst, { forTest = false } = {}) {
    const memoryTransport = createMemoryTransport(inst);
    /** @type {winston.transport[]} */
    const base = [
        new winston.transports.Console({
            format: winston.format.combine(winston.format.colorize(), winston.format.simple()),
        }),
        memoryTransport,
    ];
    return forTest ? [memoryTransport] : base;
}

/**
 * @typedef {Object} LogEntry
 * @property {string} timestamp
 * @property {string} level
 * @property {string} message
 */

/**
 * @typedef {winston.Logger & {
 *   memoryLogs: LogEntry[],
 *   events: EventEmitter,
 *   fatal: (...args: any[]) => winston.Logger,
 *   __resetMemory: () => void,
 *   __ping: () => boolean,
 *   __diskLoggingScheduled?: boolean,
 *   shouldExcludeFromAdmin?: (message: string) => boolean,
 *   getRecentLogs?: (level?: string | null, limit?: number, offset?: number, testOnly?: boolean) => LogEntry[],
 *   setLevel?: (level: string) => void,
 *   updateLogLevelFromDebug?: () => void
 * }} ExtendedLogger
 */

/**
 * @param {Object} options
 * @param {string} [options.level]
 * @param {boolean} [options.forTest]
 * @param {boolean} [options.silent]
 * @param {boolean} [options.hardSilent]
 * @returns {ExtendedLogger}
 */
function createLoggerInstance(options = {}) {
    const { level, forTest = false, silent, hardSilent = false } = options;
    // Determine base level. In test mode we normally default to 'warn' to keep useful diagnostics
    // while trimming info/debug spam. If QUIET_TEST_LOGS is set, we further clamp to 'error'.
    let resolvedLevel = level || (forTest ? 'warn' : process.env.LOG_LEVEL || 'info');
    if (forTest && process.env.QUIET_TEST_LOGS === '1') {
        resolvedLevel = 'error';
    }
    const inst = /** @type {ExtendedLogger} */ (
        winston.createLogger({
            level: resolvedLevel,
            levels: winston.config.npm.levels,
            format: buildBaseFormat(),
            transports: [],
            // In test mode we never fully silence the logger so memory transport still captures
            silent: hardSilent ? true : forTest ? false : (silent ?? false),
        })
    );
    // Attach shared structures
    inst.memoryLogs = [];
    inst.events = events;
    // Utility helpers will be assigned after baseLogger populated
    inst.info = function (...args) {
        // @ts-ignore - Using apply to avoid tuple spread error
        return inst.log.apply(inst, ['info', ...args]);
    };
    inst.warn = function (...args) {
        // @ts-ignore - Using apply to avoid tuple spread error
        return inst.log.apply(inst, ['warn', ...args]);
    };
    inst.error = function (...args) {
        // @ts-ignore - Using apply to avoid tuple spread error
        return inst.log.apply(inst, ['error', ...args]);
    };
    inst.fatal = function (...args) {
        // @ts-ignore - Using apply to avoid tuple spread error
        return inst.log.apply(inst, ['error', ...args]);
    };
    inst.debug = function (...args) {
        // @ts-ignore - Using apply to avoid tuple spread error
        return inst.log.apply(inst, ['debug', ...args]);
    };
    inst.__resetMemory = () => {
        inst.memoryLogs.length = 0;
    };
    inst.__ping = () => true;
    // If exclusion helper already defined attach it (baseLogger populated later during module load)
    if (baseLogger.shouldExcludeFromAdmin) {
        inst.shouldExcludeFromAdmin = baseLogger.shouldExcludeFromAdmin;
    }
    if (baseLogger._computeRecentLogs) {
        inst.getRecentLogs = (level = null, limit = 500, offset = 0, testOnly = false) =>
            baseLogger._computeRecentLogs(inst.memoryLogs, level, limit, offset, testOnly);
    }
    if (baseLogger.updateLogLevelFromDebug) {
        inst.updateLogLevelFromDebug = baseLogger.updateLogLevelFromDebug;
    }
    // Build transports after instance so memory transport can reference inst
    const transports = buildTransports(inst, { forTest });
    transports.forEach(t => inst.add(t));

    if (!forTest) {
        scheduleDiskLogging(inst);
    }
    return inst;
}

// Temporary base object to allow methods reuse in factory without circular assignment
const baseLogger = {};

// Create the default singleton logger (backward compatible)
/** @type {ExtendedLogger} */
const logger = createLoggerInstance({
    forTest: process.env.NODE_ENV === 'test' || process.env.JEST_WORKER_ID != null,
});

// Expose factory for tests and advanced scenarios
/**
 * @param {Object} opts
 * @returns {ExtendedLogger}
 */
function createTestLogger(opts = {}) {
    // silent ignored for test loggers (memory still captured)
    const { silent: _silent, ...rest } = opts;
    return createLoggerInstance({ forTest: true, hardSilent: false, ...rest });
}

// List of messages to exclude from the admin panel (but still log to files)
const adminPanelExclusions = ['[Request Logger] Received:', '[Auth] Authenticated via session'];

// Helper to check if a message should be excluded from admin panel
baseLogger.shouldExcludeFromAdmin = message => {
    return adminPanelExclusions.some(
        exclusion => typeof message === 'string' && message.includes(exclusion)
    );
};

// Add convenience methods that match console
logger.info = function (...args) {
    // @ts-ignore - Using apply to avoid tuple spread error
    return logger.log.apply(logger, ['info', ...args]);
};
logger.warn = function (...args) {
    // @ts-ignore - Using apply to avoid tuple spread error
    return logger.log.apply(logger, ['warn', ...args]);
};
logger.error = function (...args) {
    // @ts-ignore - Using apply to avoid tuple spread error
    return logger.log.apply(logger, ['error', ...args]);
};
logger.fatal = function (...args) {
    // @ts-ignore - Using apply to avoid tuple spread error
    return logger.log.apply(logger, ['error', ...args]);
}; // Map fatal to error level
logger.debug = function (...args) {
    // @ts-ignore - Using apply to avoid tuple spread error
    return logger.log.apply(logger, ['debug', ...args]);
};

/**
 * Retrieve recent logs from in-memory ring buffer.
 * Ordering semantics:
 *  - Logs are stored oldest -> newest in logger.memoryLogs.
 *  - This function selects from the end (newest) applying offset & limit, but
 *    returns the slice in chronological order (oldest -> newest within the window)
 *    so consumers can append naturally when paginating.
 * Filtering semantics:
 *  - level (optional): case-insensitive log level threshold. Using ERROR returns only ERROR,
 *    WARN returns WARN+ERROR, INFO returns INFO+WARN+ERROR, etc. Unknown level -> no filtering.
 *  - testOnly: when true, only logs with marker [TEST-LOG] in message are included.
 * Pagination semantics:
 *  - offset counts from the newest end (offset=0 => newest log included).
 *  - limit defines max number of entries returned.
 * @param {LogEntry[]} sourceLogs
 * @param {string|null} level Optional level threshold (ERROR|WARN|INFO|DEBUG|TRACE etc.)
 * @param {number} limit Maximum number of entries to return (default 500)
 * @param {number} offset Number of newest logs to skip from the end (default 0)
 * @param {boolean} testOnly Restrict to synthetic test logs containing [TEST-LOG]
 * @returns {LogEntry[]}
 */
function computeRecentLogs(sourceLogs, level = null, limit = 500, offset = 0, testOnly = false) {
    let logs = [...sourceLogs];

    // Filter for test logs only if requested
    if (testOnly) {
        logs = logs.filter(log => log.message && log.message.includes('[TEST-LOG]'));
    }

    if (level) {
        // Level hierarchy: lower number = more severe, higher number = more verbose
        const levels = {
            FATAL: 0,
            ERROR: 1,
            WARN: 2,
            INFO: 3,
            DEBUG: 4,
            TRACE: 5,
        };
        const requestedLevel = levels[level.toUpperCase()];
        if (requestedLevel !== undefined) {
            logs = logs.filter(log => {
                const logLevelValue = levels[log.level.toUpperCase()];
                return logLevelValue !== undefined && logLevelValue <= requestedLevel;
            });
        }
    }

    // We want the selection based on most recent items (end of array) but
    // preserve their original chronological order inside the returned slice.
    if (offset < 0) offset = 0;
    if (limit < 0) limit = 0;
    const total = logs.length;
    // Calculate slice bounds from the end (newest)
    const sliceEndExclusive = total - offset; // exclude offset items from newest end
    const sliceStart = Math.max(0, sliceEndExclusive - limit);
    const slice = logs.slice(sliceStart, sliceEndExclusive);
    return slice; // chronological (oldest→newest within requested window)
}

baseLogger.getRecentLogs = (level = null, limit = 500, offset = 0, testOnly = false) => {
    return computeRecentLogs(logger.memoryLogs, level, limit, offset, testOnly);
};
baseLogger._computeRecentLogs = computeRecentLogs;

/** Change what is written from now on, everywhere except in error.log: that is only for errors */
logger.setLevel = level => {
    logger.level = level;
    logger.transports.forEach(transport => {
        if (/** @type {any} */ (transport).filename !== ERROR_LOG) transport.level = level;
    });
};

// The level of LOG_LEVEL, unless DEBUG is on. A typing error in it must not silence the log.
baseLogger.updateLogLevelFromDebug = () => {
    const isDebugEnabled = process.env.DEBUG === 'true';
    const chosen = String(process.env.LOG_LEVEL || '')
        .trim()
        .toLowerCase();
    const newLevel = isDebugEnabled ? 'debug' : chosen in logger.levels ? chosen : 'info';
    const previousLevel = logger.level;

    if (previousLevel !== newLevel) {
        logger.setLevel(newLevel);

        logger.info('🔧 Log level updated via DEBUG or LOG_LEVEL', {
            previousLevel,
            newLevel,
            debugEnabled: isDebugEnabled,
            source: 'debug_toggle',
            timestamp: new Date().toISOString(),
        });
    }
};

// Wire reused methods onto default logger now that baseLogger has them
logger.shouldExcludeFromAdmin = baseLogger.shouldExcludeFromAdmin;
logger.getRecentLogs = baseLogger.getRecentLogs;
logger.updateLogLevelFromDebug = baseLogger.updateLogLevelFromDebug;

// @ts-ignore - Module exports with additional properties
module.exports = logger; // default export (singleton)
// Additional exports as properties (not on ExtendedLogger type)
// @ts-ignore - Adding properties to module.exports
module.exports.redact = redact; // pure helper
// @ts-ignore - Adding properties to module.exports
module.exports.createTestLogger = createTestLogger; // new factory
// @ts-ignore - Adding properties to module.exports
module.exports._createLoggerInstance = createLoggerInstance; // internal (for future refactors/tests)

// Initialize logger level based on DEBUG environment variable on startup
setTimeout(() => {
    try {
        logger.updateLogLevelFromDebug();
    } catch (error) {
        console.warn('Failed to initialize logger level from DEBUG setting:', error.message);
    }
}, 100); // Small delay to ensure module is fully loaded

// Test helper: reset in-memory logs (does not touch transports)
logger.__resetMemory = () => {
    logger.memoryLogs.length = 0;
};

// No-op utility to increase explicit API surface for tests without side effects
// Useful as a stable probe that the module is initialized
logger.__ping = () => true;
