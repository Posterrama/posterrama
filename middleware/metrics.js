const metricsManager = require('../utils/metrics');
const logger = require('../utils/logger');

// Helper function to get memory info in MB (reserved for future use)
// function getMemoryInfo() {
//     const memory = process.memoryUsage();
//     return {
//         rss: Math.round(memory.rss / 1024 / 1024),
//         heapUsed: Math.round(memory.heapUsed / 1024 / 1024),
//         heapTotal: Math.round(memory.heapTotal / 1024 / 1024),
//         external: Math.round(memory.external / 1024 / 1024),
//     };
// }

// Helper function to get request size
function getRequestSize(req) {
    // Support both Express req.get and plain object headers
    const headerVal =
        typeof req.get === 'function'
            ? req.get('content-length')
            : req.headers?.['content-length'] || req.headers?.['Content-Length'];
    return headerVal ? parseInt(headerVal) : 0;
}

function getMetricsPathLabel(req) {
    const baseUrl = typeof req.baseUrl === 'string' ? req.baseUrl : '';
    const routePath = req.route && req.route.path;

    let pathPart;
    if (typeof routePath === 'string') {
        pathPart = routePath;
    } else if (Array.isArray(routePath) && typeof routePath[0] === 'string') {
        pathPart = routePath[0];
    } else {
        pathPart = null;
    }

    const combined = `${baseUrl}${pathPart || req.path || ''}`;
    const normalized = combined.replace(/\/+/g, '/');

    if (!normalized) return '/';
    return normalized.startsWith('/') ? normalized : `/${normalized}`;
}

/**
 * The name to count a request under. An address that nothing answers is anything a visitor makes up,
 * and every name is kept until the next start.
 */
function getMetricsName(req, path, statusCode) {
    const found = req.route || statusCode < 300 || statusCode === 304;
    return found ? path : '/unmatched';
}

// Middleware to collect request metrics
const metricsMiddleware = (req, res, next) => {
    const startTime = Date.now();
    const startMemory = process.memoryUsage();

    // Store original end function
    const originalEnd = res.end;

    // Override end function to capture metrics
    res.end = function (chunk, encoding) {
        const endTime = Date.now();
        const responseTime = endTime - startTime;
        const statusCode = res.statusCode;
        const method = req.method;
        const path = getMetricsPathLabel(req);
        const name = getMetricsName(req, path, statusCode);
        const cached = res.get?.('X-Cache') === 'HIT';
        const endMemory = process.memoryUsage();

        // Calculate memory difference
        const memoryDelta = Math.round((endMemory.heapUsed - startMemory.heapUsed) / 1024); // KB

        // Get response size
        const responseSize = chunk ? Buffer.byteLength(chunk) : 0;
        const requestSize = getRequestSize(req);

        // Record the request metrics
        try {
            metricsManager.recordRequest(method, name, responseTime, statusCode, cached);
            metricsManager.recordPrometheusHttpRequest(
                method,
                name,
                statusCode,
                responseTime / 1000
            );

            // Enhanced performance logging - only log notable issues
            const performanceData = {
                method,
                path: path || req.path,
                responseTime,
                statusCode,
                cached,
                memoryDelta: `${memoryDelta}KB`,
                requestSize: `${requestSize}B`,
                responseSize: `${responseSize}B`,
                userAgent:
                    (typeof req.get === 'function'
                        ? req.get('user-agent')
                        : req.headers?.['user-agent']) || undefined,
                ip: req.ip || req.connection?.remoteAddress,
            };

            // Only log performance issues, not routine requests
            // Skip SSE/long-polling endpoints (intentionally long-lived connections)
            const isSSE =
                req.path === '/api/admin/events' ||
                req.path === '/logs/stream' ||
                req.path === '/api/admin/logs/stream';

            // Skip slow warnings for heavy admin endpoints (expected to be slow)
            const isHeavyAdminEndpoint =
                req.path === '/api/admin/jellyfin-qualities-with-counts' ||
                req.path === '/api/admin/plex-libraries' ||
                req.path === '/get-music-artists';

            if (responseTime > 3000 && !isSSE && !isHeavyAdminEndpoint) {
                logger.warn('🐌 Very slow request', performanceData);
            } else if (responseTime > 1500 && !isSSE && !isHeavyAdminEndpoint) {
                logger.info('⏱️ Slow request', performanceData);
            } else if (statusCode >= 500) {
                logger.error('💥 Server error', performanceData);
            } else if (statusCode >= 400) {
                // Skip logging 401 errors for admin endpoints - normal when not logged in
                // But still need to call originalEnd below!
                const pathForMatch = String(
                    performanceData.path || req.originalUrl || req.url || ''
                );
                const pathOnly = pathForMatch.split('?')[0];
                const isAdminApi = /(^|\/)api\/admin(\/|$)/.test(pathOnly);
                if (statusCode !== 401 || !isAdminApi) {
                    logger.warn('⚠️ Client error', performanceData);
                }
            }
            // Removed routine "Request performance" logging

            // Memory impact warnings removed intentionally to reduce noise.
        } catch (error) {
            logger.error('Error recording metrics:', error);
        }

        // Call original end function
        originalEnd.call(this, chunk, encoding);
    };

    next();
};

// Middleware to track active connections
const connectionTracker = (req, res, next) => {
    // This would be enhanced to track actual connections
    // For now, it's a placeholder for the middleware structure
    next();
};

module.exports = {
    metricsMiddleware,
    connectionTracker,
};
