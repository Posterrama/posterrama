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

test('hundreds of wrong addresses and reports leave the log readable', async () => {
    const app = express();
    app.use(require('../../routes/csp-report')());
    app.use(require('../../middleware/errorHandler').notFoundHandler);
    const server = app.listen(0);
    try {
        for (let i = 0; i < 100; i++) {
            const long = 'a'.repeat(3000);
            const [missing, report] = await Promise.all([
                request(server).get(`/api/${long}`).set('User-Agent', long),
                request(server)
                    .post('/csp-report')
                    .send({ 'csp-report': { 'blocked-uri': long, 'violated-directive': 'img' } }),
            ]);
            expect([missing.status, report.status]).toEqual([404, 204]);
        }
    } finally {
        server.close();
    }
    expect(warn).toHaveBeenCalledTimes(40);
    expect(JSON.stringify(warn.mock.calls).length).toBeLessThan(40 * 1200);
    expect(JSON.stringify(warn.mock.calls)).toContain('violated-directive');
});
