/** Lines that anybody can cause do not push the others out of the log */
const express = require('express');
const request = require('supertest');
const logger = require('../../utils/logger');
const { createLogLimit, short } = require('../../utils/logLimit');

let warn;
beforeEach(() => (warn = jest.spyOn(logger, 'warn').mockImplementation(() => {})));
afterEach(() => warn.mockRestore());

test('so many in a while, and then how many were left out', () => {
    let now = 1000;
    const may = createLogLimit('tests', { max: 2, windowMs: 100, clock: () => now });
    expect([may(), may(), may(), may()]).toEqual([true, true, false, false]);
    now += 100;
    expect(may()).toBe(true);
    expect(warn.mock.calls).toEqual([['2 more lines were left out of the log: tests']]);
    now += 100;
    expect(may()).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
});

test('short', () => {
    expect(short('abc')).toBe('abc');
    expect(short(undefined)).toBe('');
    expect(short('x'.repeat(5000))).toHaveLength(301);
});

// As many lines a minute as routes/csp-report.js and middleware/errorHandler.js allow
const MAX_REPORTS = 10;
const MAX_MISSING = 30;
const long = 'a'.repeat(3000);

test('hundreds of reports leave the log readable', async () => {
    const app = express();
    app.use(require('../../routes/csp-report')());
    const server = app.listen(0);
    try {
        for (let i = 0; i < 100; i++) {
            const report = await request(server)
                .post('/csp-report')
                .send({ 'csp-report': { 'blocked-uri': long, 'violated-directive': 'img' } });
            expect(report.status).toBe(204);
        }
    } finally {
        server.close();
    }
    const lines = JSON.stringify(warn.mock.calls);
    expect(warn).toHaveBeenCalledTimes(MAX_REPORTS);
    expect(lines.length).toBeLessThan(MAX_REPORTS * 1200);
    expect(lines).toContain('violated-directive');
});

test('hundreds of wrong addresses leave the log readable', () => {
    const { notFoundHandler } = require('../../middleware/errorHandler');
    const json = jest.fn();
    const res = { locals: {}, setHeader: () => {}, status: jest.fn(() => ({ json })) };
    const req = { method: 'GET', path: `/api/${long}`, ip: '127.0.0.1', get: () => long };
    for (let i = 0; i < 100; i++) notFoundHandler(req, res, () => {});
    expect(json).toHaveBeenCalledTimes(100);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(warn).toHaveBeenCalledTimes(MAX_MISSING);
    expect(JSON.stringify(warn.mock.calls).length).toBeLessThan(MAX_MISSING * 1200);
});
