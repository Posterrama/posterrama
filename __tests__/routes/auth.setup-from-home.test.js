/** The account can get lost with the .env file. Whoever is first on the internet must not get the rest. */
const express = require('express');
const request = require('supertest');
const createAuthRouter = require('../../routes/auth');

const pass = (req, res, next) => next();
class ApiError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}
const setup = (from, isInUse) => {
    const app = express();
    app.set('trust proxy', true);
    app.use(
        createAuthRouter({
            isAdminSetup: () => false,
            isInUse: () => isInUse,
            writeEnvFile: jest.fn(),
            restartPM2ForEnvUpdate: jest.fn(),
            isDebug: false,
            isAuthenticated: pass,
            authLimiter: pass,
            asyncHandler: fn => (req, res, next) => fn(req, res, next).catch(next),
            ApiError,
        })
    );
    app.use((error, req, res, _next) => res.status(error.status || 500).send(error.message));
    // Without a password: far enough to see whether it may
    return request(app).post('/setup').set('X-Forwarded-For', from).type('form').send({});
};

test('in use already: only from home', async () => {
    expect((await setup('203.0.113.7', true)).status).toBe(403);
    expect((await setup('192.168.1.20', true)).status).toBe(400);
});

test('a new installation can be anywhere', async () => {
    expect((await setup('203.0.113.7', false)).status).toBe(400);
});
