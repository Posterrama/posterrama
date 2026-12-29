/** What the server remembers of its requests must not grow with every visitor */
const express = require('express');
const request = require('supertest');
const metricsManager = require('../../utils/metrics');
const { metricsMiddleware } = require('../../middleware/metrics');

const MetricsManager = /** @type {any} */ (metricsManager).constructor;
const HOUR = 60 * 60 * 1000;

let metrics;
beforeEach(() => (metrics = new MetricsManager()));
afterEach(() => {
    metrics.shutdown();
    jest.restoreAllMocks();
});

test('goes through the history once a minute and not at every request', () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(100 * HOUR);
    const trim = jest.spyOn(metrics, 'trimHistory');
    for (let i = 0; i < 500; i++) metrics.recordRequest('GET', '/a', 5, i % 10 ? 200 : 500);
    expect(trim).toHaveBeenCalledTimes(1);

    // The numbers of the admin page
    expect(metrics.getEndpointMetrics().endpoints).toEqual([
        {
            path: 'GET /a',
            requestCount: 500,
            averageResponseTime: 5,
            errorRate: 10,
            totalErrors: 50,
        },
    ]);
    expect(metrics.getErrorMetrics()).toMatchObject({ errorRate: 10, totalErrors: 50 });

    now.mockReturnValue(125 * HOUR);
    metrics.recordRequest('GET', '/a', 5, 200);
    expect(trim).toHaveBeenCalledTimes(2);
    expect(metrics.systemMetrics.responseTimeHistory).toHaveLength(1);
    expect(metrics.systemMetrics.errorHistory).toHaveLength(0);
    expect(metrics.systemMetrics.totalRequests).toBe(501);
});

test('the history has a largest size, and the error rate stays right', () => {
    for (let i = 0; i < 120000; i++) metrics.recordRequest('GET', '/a', 5, i % 10 ? 200 : 500);
    expect(metrics.systemMetrics.responseTimeHistory.length).toBeLessThanOrEqual(110001);
    expect(metrics.getErrorMetrics().errorRate).toBeCloseTo(10, 0);
    expect(metrics.systemMetrics.totalRequests).toBe(120000);
});

test('addresses that do not exist are counted under one name', async () => {
    const record = jest.spyOn(metricsManager, 'recordRequest');
    const app = express();
    app.use(metricsMiddleware);
    app.get('/films/:id', (req, res) => res.json({}));
    app.get('/broken', (req, res) => res.status(500).json({}));
    app.use('/style.css', (req, res) => res.send('css'));
    for (const url of ['/films/1', '/films/2', '/broken', '/style.css', '/wp-1.php', '/wp-2.php'])
        await request(app).get(url);
    expect(record.mock.calls.map(([, name]) => name)).toEqual([
        '/films/:id',
        '/films/:id',
        '/broken',
        '/style.css/',
        '/unmatched',
        '/unmatched',
    ]);
});
