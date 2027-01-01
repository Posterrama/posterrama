// Validation middleware & helpers for request data
const Joi = require('joi');
const DOMPurify = require('dompurify');
const validator = require('validator');
const { checkConfigRanges } = require('../config/range-validation');

// Its newer versions cannot load on the Node.js versions before 20.19. Those are not supported
// anymore, but a server that an old updater brought here still has to start.
let JSDOM;
try {
    ({ JSDOM } = require('jsdom'));
} catch (error) {
    console.error('[Validate] jsdom is not available, using plain text cleaning:', error.code);
}

/**
 * Initialize DOMPurify eagerly at module load time.
 * This eliminates first-request penalty and ensures consistent behavior.
 */
let purifyInstance;

try {
    // Eager initialization in production/development
    // Creates a stable JSDOM window for DOMPurify to use
    if (JSDOM) purifyInstance = DOMPurify(new JSDOM('').window);
} catch (error) {
    // Fallback if initialization fails (e.g., in restricted environments)
    console.error('[Validate] Failed to initialize DOMPurify:', error.message);
    purifyInstance = null;
}

// Schemas
const plexConnectionSchema = Joi.object({
    hostname: Joi.string()
        .custom((value, helpers) => {
            // Also "localhost", or the name of a container or computer in the network
            const isName =
                validator.isFQDN(value, { require_tld: false, allow_underscores: true }) &&
                !/^[\d.]+$/.test(value);
            if (!isName && !validator.isIP(value)) {
                return helpers.error('any.invalid');
            }
            return value;
        })
        .required()
        .messages({
            'any.invalid': 'Invalid hostname format',
        }),
    port: Joi.number().integer().min(1).max(65535).required(),
    token: Joi.string().optional(),
});

const queryParamsSchema = Joi.object({
    limit: Joi.number().integer().min(1).max(1000).optional(),
    offset: Joi.number().integer().min(0).optional(),
});

// Public API endpoint schemas
const getConfigQuerySchema = Joi.object({
    // No query parameters expected for get-config endpoint
    // Accept any parameters but strip them during validation
}).unknown(true);

const getMediaQuerySchema = Joi.object({
    search: Joi.string().max(200).optional(),
    year: Joi.number().integer().min(1900).max(2100).optional(),
    genre: Joi.string().max(50).optional(),
    // Optional source filter: restrict results to a single origin
    // Allowed values reflect primary sources integrated in Posterrama
    source: Joi.string().valid('plex', 'jellyfin', 'local', 'romm').insensitive().optional(),
    // Display mode; motion posterpacks are only returned for cinema
    mode: Joi.string().valid('cinema', 'wallart', 'screensaver').insensitive().optional(),
    // Also albums that are on their way, where their square cover stays whole
    albums: Joi.string().valid('1').optional(),
    // For a screen: at most this many titles, at random, with only what it shows
    sample: Joi.number().integer().min(1).max(2000).optional(),
    // With a sample: also the portraits of the cast, and always the titles of this day
    faces: Joi.string().valid('1', 'true').optional(),
    day: Joi.string()
        .pattern(/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/)
        .optional(),
    limit: Joi.number().integer().min(1).max(1000).optional(),
    offset: Joi.number().integer().min(0).optional(),
    // Optional flag to include extras (trailers, theme music) in the response
    // When true, fetches additional metadata from Plex/Jellyfin
    includeExtras: Joi.boolean().optional(),
    // Optional flag to exclude games from results (for screensaver/cinema modes)
    // Accepts boolean or string values: true, "true", "1", 1
    excludeGames: Joi.alternatives()
        .try(Joi.boolean(), Joi.string().valid('1', 'true', 'false', '0'), Joi.number().valid(0, 1))
        .optional(),
    // Optional flag to enable music mode (fetch albums instead of movies/shows)
    // Accepts boolean or string values: true, "true", "1", 1
    musicMode: Joi.alternatives()
        .try(Joi.boolean(), Joi.string().valid('1', 'true', 'false', '0'), Joi.number().valid(0, 1))
        .optional(),
    // Optional flag to enable games-only mode (fetch games from RomM instead of movies/shows)
    // Accepts boolean or string values: true, "true", "1", 1
    gamesOnly: Joi.alternatives()
        .try(Joi.boolean(), Joi.string().valid('1', 'true', 'false', '0'), Joi.number().valid(0, 1))
        .optional(),
    // Optional flag to enable film cards mode (fetch more movies directly from Plex, bypass cache)
    // Accepts boolean or string values: true, "true", "1", 1
    filmCards: Joi.alternatives()
        .try(Joi.boolean(), Joi.string().valid('1', 'true', 'false', '0'), Joi.number().valid(0, 1))
        .optional(),
    // What there is a film card for, and whether an actor of one film has one too
    cards: Joi.string().valid('director', 'genre', 'actor', 'collection', 'random').optional(),
    alone: Joi.string().valid('1').optional(),
    // Of each title only what the designs of the wall show
    wall: Joi.string().valid('1').optional(),
    // Only what is on its way, or only what is there already (film night in cinema)
    titles: Joi.string().valid('coming', 'library').optional(),
    // Optional count parameter for limiting results (used with music mode, games mode, and film cards mode)
    count: Joi.number().integer().min(1).max(1000).optional(),
    // Every field of the items, also those that no page uses
    full: Joi.alternatives()
        .try(Joi.boolean(), Joi.string().valid('1', 'true', 'false', '0'), Joi.number().valid(0, 1))
        .optional(),
    // Optional nocache flag to bypass cache
    nocache: Joi.alternatives()
        .try(Joi.boolean(), Joi.string().valid('1', 'true', 'false', '0'), Joi.number().valid(0, 1))
        .optional(),
});

const imageQuerySchema = Joi.object({
    // Either server+path OR url is required
    server: Joi.string().max(100).optional(),
    path: Joi.string().max(1024).optional(),
    url: Joi.string()
        .uri({
            scheme: ['http', 'https'],
        })
        .optional(),
    // Optional image processing parameters
    width: Joi.number().integer().min(1).max(4000).optional(),
    height: Joi.number().integer().min(1).max(4000).optional(),
    quality: Joi.number().integer().min(1).max(100).optional(),
    fallback: Joi.string().valid('none').optional(),
})
    .or('url', 'server')
    .with('server', 'path')
    .messages({
        'object.missing': 'Either URL parameter or both server and path parameters are required',
    });

const mediaKeyParamSchema = Joi.object({
    key: Joi.string()
        // Server names are part of the key: any character but control characters
        .pattern(/^[^\p{Cc}]+$/u)
        .max(512)
        .required()
        .messages({
            'string.pattern.base': 'Key must not contain control characters',
            'string.max': 'Key must not exceed 512 characters',
            'any.required': 'Key parameter is required',
        }),
});

// Recursively sanitize strings; guard against circular references.
const circularGuard = new WeakSet();
function sanitizeInput(obj) {
    if (typeof obj === 'string') {
        try {
            // Without a parser nothing that can form a tag gets through
            let sanitized = purifyInstance?.sanitize
                ? purifyInstance.sanitize(obj)
                : obj.replace(/[<>]/g, '');

            // Remove potential script/javascript protocols
            sanitized = sanitized.replace(/^javascript:/i, '');
            sanitized = sanitized.replace(/^data:.*?script/i, '');

            // Validate against common injection patterns
            if (sanitized.match(/<script|javascript:|data:.*?script|on\w+\s*=/i)) {
                return ''; // Return empty string for obvious attack attempts
            }

            return sanitized;
        } catch (error) {
            console.error('[Validate] Sanitization error:', error.message);
            return obj;
        }
    }
    if (Array.isArray(obj)) return obj.map(sanitizeInput);
    if (obj && typeof obj === 'object') {
        if (circularGuard.has(obj)) return obj; // prevent infinite recursion
        circularGuard.add(obj);
        const out = {};
        for (const [k, v] of Object.entries(obj)) out[k] = sanitizeInput(v);
        return out;
    }
    return obj;
}

const baseValidationOptions = {
    abortEarly: false,
    allowUnknown: false,
    stripUnknown: false,
    convert: true, // allow string->number etc. (queries & body numeric fields)
};

function createValidationMiddleware(schema, property = 'body') {
    return validationMiddleware(property, data => {
        const { error, value } = schema.validate(data, baseValidationOptions);
        const problems = error?.details.map(d => ({
            field: d.path.join('.'),
            message: d.message,
        }));
        return { value, problems };
    });
}

/**
 * Checks a config the way saving and starting do, so what the app itself uses is always valid.
 * Expects { config } in the body.
 */
const validateConfigBody = validationMiddleware('body', data => {
    const config = data?.config;
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
        return { problems: [{ field: 'config', message: '"config" is required' }] };
    }
    const { errors, startupErrors } = checkConfigRanges(config, null);
    return {
        value: data,
        problems: [
            ...errors.map(({ field, message }) => ({ field: `config.${field}`, message })),
            ...startupErrors.map(text => {
                const [field, ...message] = text.split(': ');
                return { field: `config.${field}`, message: message.join(': ') };
            }),
        ],
    };
});

/**
 * @param {string} property - Part of the request to check
 * @param {(data: any) => {value?: any, problems?: Array<{field: string, message: string}>}} check
 */
function validationMiddleware(property, check) {
    return (req, res, next) => {
        if (!Object.prototype.hasOwnProperty.call(req, property)) {
            return res.status(400).json({
                success: false,
                error: `Validation failed: request property '${property}' is missing`,
                details: [],
                timestamp: new Date().toISOString(),
                path: req.path,
                method: req.method,
                requestId: req.id || 'unknown',
            });
        }
        const data = req[property];
        const sanitized = sanitizeInput(data);
        req[property] = sanitized;
        const { value, problems: details } = check(sanitized);
        if (details?.length) {
            return res.status(400).json({
                success: false,
                error: 'Validation failed',
                details,
                timestamp: new Date().toISOString(),
                path: req.path,
                method: req.method,
                requestId: req.id || 'unknown',
            });
        }
        req[property] = value;
        return next();
    };
}

function validateQueryParams(req, res, next) {
    const raw = { ...req.query };

    // Sanitize all query parameters first
    const sanitized = sanitizeInput(raw);

    const { error, value } = queryParamsSchema.validate(sanitized, {
        ...baseValidationOptions,
        stripUnknown: true,
    });
    if (error) {
        return res.status(400).json({
            error: 'Invalid query parameters',
            details: error.details.map(d => d.message),
        });
    }
    // Keep only validated keys, preserving original (string) representations used in tests
    const rebuilt = {};
    Object.keys(value).forEach(k => {
        if (Object.prototype.hasOwnProperty.call(raw, k)) rebuilt[k] = raw[k];
    });
    req.query = rebuilt;
    return next();
}

// Specific validation middleware for public API endpoints
function validateGetConfigQuery(req, res, next) {
    const sanitized = sanitizeInput(req.query || {});
    const { error } = getConfigQuerySchema.validate(sanitized, {
        ...baseValidationOptions,
        stripUnknown: true,
    });

    if (error) {
        return res.status(400).json({
            error: 'Invalid query parameters',
            details: error.details.map(d => ({
                field: d.path.join('.'),
                message: d.message,
            })),
            timestamp: new Date().toISOString(),
        });
    }

    // Preserve device identification parameters, clear others for security
    const deviceParams = {
        deviceId: sanitized.deviceId,
        installId: sanitized.installId,
        hardwareId: sanitized.hardwareId,
        debug: sanitized.debug,
        // Asking for a fresh answer
        nocache: sanitized.nocache,
        _t: sanitized._t,
        cb: sanitized.cb,
    };
    req.query = deviceParams;
    return next();
}

function validateGetMediaQuery(req, res, next) {
    const sanitized = sanitizeInput(req.query || {});
    const { error, value } = getMediaQuerySchema.validate(sanitized, {
        ...baseValidationOptions,
        stripUnknown: true,
    });

    if (error) {
        return res.status(400).json({
            error: 'Invalid query parameters',
            details: error.details.map(d => ({
                field: d.path.join('.'),
                message: d.message,
            })),
            timestamp: new Date().toISOString(),
        });
    }

    req.query = value;
    return next();
}

function validateImageQuery(req, res, next) {
    // Not run through sanitizeInput: these values are only used to request an image, and the
    // HTML filter blanks valid URLs (e.g. ones with "content=" in the query).
    const { error, value } = imageQuerySchema.validate(req.query || {}, baseValidationOptions);

    if (error) {
        return res.status(400).json({
            error: 'Invalid image parameters',
            details: error.details.map(d => ({
                field: d.path.join('.'),
                message: d.message,
            })),
            timestamp: new Date().toISOString(),
        });
    }

    req.query = value;
    return next();
}

function validateMediaKeyParam(req, res, next) {
    // Only compared with the keys of the playlist; cleaning would change a name such as Tom & Co
    const { error, value } = mediaKeyParamSchema.validate(req.params || {}, baseValidationOptions);

    if (error) {
        return res.status(400).json({
            error: 'Invalid media key parameter',
            details: error.details.map(d => ({
                field: d.path.join('.'),
                message: d.message,
            })),
            timestamp: new Date().toISOString(),
        });
    }

    req.params = value;
    return next();
}

// Legacy validation function kept for backwards compatibility with older code/tests
function validateRequest(schemaKey) {
    const { validate } = require('../config/validators');
    return (req, _res, next) => {
        try {
            const payload = req.method === 'GET' ? req.query : req.body;
            req.validatedData = validate(schemaKey, payload);
            return next();
        } catch (err) {
            const message = err.message.replace(/^Validation error:\s*/i, '');
            return next(new (require('../utils/errors').ApiError)(400, message));
        }
    };
}

module.exports = {
    createValidationMiddleware,
    validateConfigBody,
    validateQueryParams,
    validateGetConfigQuery,
    validateGetMediaQuery,
    validateImageQuery,
    validateMediaKeyParam,
    sanitizeInput,
    validateRequest,
    schemas: {
        plexConnection: plexConnectionSchema,
        queryParams: queryParamsSchema,
        getConfigQuery: getConfigQuerySchema,
        getMediaQuery: getMediaQuerySchema,
        imageQuery: imageQuerySchema,
        mediaKeyParam: mediaKeyParamSchema,
    },
};
