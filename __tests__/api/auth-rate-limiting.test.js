/** Guessing a password or code stops after five wrong attempts in fifteen minutes */
const express = require('express');
const fs = require('fs');
const request = require('supertest');
const { createAppFolder, startServer, ADMIN } = require('../../test-support/runningServer');

test('counts failed attempts only', async () => {
    const { authLimiter } = require('../../middleware/rateLimiter');
    const app = express();
    app.get('/', authLimiter, (req, res) => res.sendStatus(Number(req.query.status)));

    for (let i = 0; i < 8; i++) await request(app).get('/?status=200').expect(200);
    for (let i = 0; i < 5; i++) await request(app).get('/?status=401').expect(401);
    await request(app).get('/?status=200').expect(429);
});

test('protects the password and the two-step login of a started server', async () => {
    const dir = createAppFolder();
    const server = await startServer(dir);
    try {
        const change = (currentPassword, headers) =>
            server.admin('/api/admin/change-password', {
                method: 'POST',
                headers,
                body: {
                    currentPassword,
                    newPassword: 'another-one',
                    confirmPassword: 'another-one',
                },
            });
        for (let i = 0; i < 5; i++) expect((await change(`guess-${i}`)).status).toBe(401);
        // Also the right password has to wait now
        const stopped = await change(ADMIN.password);
        expect(stopped.status).toBe(429);
        expect(stopped.headers.get('retry-after')).toBeTruthy();
        for (const action of ['generate', 'verify', 'disable']) {
            const answer = await server.admin(`/api/admin/2fa/${action}`, {
                method: 'POST',
                body: {},
            });
            expect([action, answer.status]).toEqual([action, 429]);
        }
    } finally {
        await server.stop('SIGKILL');
        fs.rmSync(dir, { recursive: true, force: true });
    }
}, 60000);
