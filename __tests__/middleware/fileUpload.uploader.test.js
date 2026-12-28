/** The details beside an uploaded poster say who uploaded it */
const express = require('express');
const fs = require('fs-extra');
const os = require('os');
const path = require('path');
const request = require('supertest');
const { createUploadMiddleware, handleUploadComplete } = require('../../middleware/fileUpload');
const { requestLimiter } = require('../../middleware/rateLimiter');

let root;
beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'posterrama-uploader-'));
});
afterEach(() => fs.remove(root));

test.each([
    ['the logged in user', { session: { username: 'ada' }, user: { username: 'token' } }, 'ada'],
    ['the user of an API key', { user: { username: 'token' } }, 'token'],
    ['admin when nobody is known', { session: null }, 'admin'],
])('%s', async (_, who, expected) => {
    const app = express();
    app.use((req, res, next) => next(void Object.assign(req, who)));
    const config = { localDirectory: { enabled: true, rootPath: root } };
    app.post('/upload', requestLimiter, createUploadMiddleware(config).any(), handleUploadComplete);

    const answer = await request(app)
        .post('/upload')
        .field('targetDirectory', 'posters')
        .attach('files', Buffer.from([0xff, 0xd8, 0xff, 0xd9]), 'Paper Comet (2021).jpg');

    expect(answer.status).toBe(200);
    const details = await fs.readJson(path.join(root, 'posters', 'Paper Comet (2021).poster.json'));
    expect(details).toMatchObject({ title: 'Paper Comet', year: 2021, uploadedBy: expected });
});
