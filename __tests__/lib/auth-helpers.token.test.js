const mockLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
jest.mock('../../utils/logger', () => mockLogger);
const { isAuthenticated } = require('../../lib/auth-helpers');

describe('API token', () => {
    const before = { ...process.env };
    beforeEach(() => {
        process.env.NODE_ENV = 'production';
        process.env.API_ACCESS_TOKEN = 'right-token';
    });
    afterEach(() => {
        process.env = { ...before };
    });

    const allowed = (headers, query = {}) => {
        const next = jest.fn();
        const res = { status: jest.fn(() => res), json: jest.fn(), redirect: jest.fn() };
        const req = { headers, query, path: '/api/x', url: '/api/x', originalUrl: '/api/x' };
        isAuthenticated(req, res, next);
        return next.mock.calls.length === 1;
    };

    test('is accepted in every supported place', () => {
        expect(allowed({ authorization: 'Bearer right-token' })).toBe(true);
        expect(allowed({ authorization: 'bearer   right-token ' })).toBe(true);
        expect(allowed({ 'x-api-key': 'right-token' })).toBe(true);
        expect(allowed({}, { apiKey: 'right-token' })).toBe(true);
    });

    test('is refused when wrong, repeated or missing', () => {
        expect(allowed({ authorization: 'Bearer wrong' })).toBe(false);
        expect(allowed({ authorization: 'Bearer' })).toBe(false);
        expect(allowed({}, { apiKey: ['right-token', 'x'] })).toBe(false);
        expect(allowed({})).toBe(false);
    });

    test('a long header is handled quickly', () => {
        const start = Date.now();
        expect(allowed({ authorization: `Bearer ${' '.repeat(200000)}\n` })).toBe(false);
        expect(Date.now() - start).toBeLessThan(200);
    });

    test('PRINT_AUTH_DEBUG never logs credentials', () => {
        process.env.NODE_ENV = 'test';
        process.env.PRINT_AUTH_DEBUG = '1';
        allowed({ authorization: 'Bearer SECRET1', 'x-api-key': 'SECRET2' });
        expect(mockLogger.debug).toHaveBeenCalled();
        expect(JSON.stringify(mockLogger.debug.mock.calls)).not.toMatch(/SECRET/);
    });
});
