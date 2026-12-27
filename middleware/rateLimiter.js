// Rate limiting configuration
const createRateLimiter = (windowMs, max, messageText, options = {}) => {
    // @ts-ignore - express-rate-limit is callable but require() doesn't map types correctly
    return require('express-rate-limit')({
        windowMs,
        // In test environment, use a lower max for specific rate limiter tests only
        // For general tests that need normal operation, use regular limits
        max: process.env.RATE_LIMIT_TEST === 'strict' ? Math.max(1, Math.floor(max / 50)) : max,
        standardHeaders: true,
        legacyHeaders: false,
        ...options,
        message: req => ({
            error: messageText,
            timestamp: new Date().toISOString(),
            path: req.path,
            method: req.method,
            requestId: req.id || 'unknown',
            retryAfter: Math.ceil(windowMs / 1000), // in seconds
        }),
    });
};

// Auth-specific rate limiter for sensitive authentication endpoints
// Stricter than general API rate limiting to prevent brute-force attacks
const authLimiter = createRateLimiter(
    15 * 60 * 1000, // 15 minutes
    5, // 5 failed attempts per window
    'Too many authentication attempts from this IP. Please try again after 15 minutes.',
    // Turning 2FA on and changing the password in one go is not an attack
    { skipSuccessfulRequests: true }
);

// Routes that read files or check a login, and that no page asks for in large numbers.
// Generous, because behind a reverse proxy all displays can share one address.
const requestLimiter = createRateLimiter(
    60 * 1000,
    1200,
    'Too many requests from this IP, please try again later.'
);

// A wall of posters loads hundreds of files at once
const mediaFileLimiter = createRateLimiter(
    60 * 1000,
    20000,
    'Too many requests from this IP, please try again later.'
);

module.exports = {
    requestLimiter,
    mediaFileLimiter,
    createRateLimiter,
    authLimiter,
};
