/**
 * Every route and middleware in the order Express tries them, with the guards of each route. The
 * first match answers, so a route that ends up behind another one, or loses its login check, shows
 * here. Added or moved a route on purpose? Look at the difference, then: npx jest route-order -u
 */
const mockGuards = [
    'createIsAuthenticated',
    'createAdminAuth',
    'createAdminAuthDevices',
    'createMetricsAuth',
    'compressionMiddleware',
    'securityMiddleware',
    'permissionsPolicyMiddleware',
    'corsMiddleware',
    'crossSiteRequestGuard',
    'requestLoggingMiddleware',
];
const mockLabel = (fn, name) => Object.defineProperty(fn, 'label', { value: name });

jest.mock('../../middleware', () => {
    const actual = jest.requireActual('../../middleware');
    const labelled = { ...actual };
    for (const name of mockGuards) {
        labelled[name] = (...args) =>
            mockLabel(actual[name](...args), name.replace(/^create|Middleware$/g, ''));
    }
    return labelled;
});
jest.mock('../../middleware/rateLimiter', () => {
    const actual = jest.requireActual('../../middleware/rateLimiter');
    for (const name of ['requestLimiter', 'mediaFileLimiter', 'authLimiter']) {
        mockLabel(actual[name], name);
    }
    return {
        ...actual,
        createRateLimiter: (windowMs, max, ...rest) =>
            mockLabel(actual.createRateLimiter(windowMs, max, ...rest), `limit ${max}/${windowMs}`),
    };
});

/** The part of a path where a middleware or router is attached, such as /api/admin */
const attachedAt = layer =>
    layer.regexp.fast_slash
        ? ''
        : layer.regexp.source.replace(/^\^|\\\/\?\(\?=\\\/\|\$\)$/g, '').replace(/\\/g, '');

function list(stack, prefix = '') {
    return stack.flatMap(layer => {
        const at = prefix + attachedAt(layer);
        if (layer.route) {
            const steps = layer.route.stack.map(({ handle }) => handle.label);
            const methods = Object.keys(layer.route.methods).join(' ').toUpperCase();
            const paths = [layer.route.path].flat().map(path => prefix + path);
            return [
                [methods, paths.join(' or '), ...steps.map(one => one && `[${one}]`)]
                    .filter(Boolean)
                    .join(' '),
            ];
        }
        if (layer.handle.stack) return list(layer.handle.stack, at);
        const { label: name = layer.name.replace('<anonymous>', 'middleware') } = layer.handle;
        return [`-- ${at} ${name}`.replace(/ +/g, ' ')];
    });
}

test('the routes, their order and their guards', () => {
    // These two add more
    process.env.DEBUG = 'false';
    process.env.EXPOSE_INTERNAL_ENDPOINTS = 'false';
    const app = require('../../server');
    const routes = list(app._router.stack);
    expect(routes.length).toBeGreaterThan(250);
    expect(routes.join('\n')).toMatchSnapshot();
});
