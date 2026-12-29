/** What a refused upload says, so that somebody knows what to do */
const express = require('express');
const fs = require('fs-extra');
const os = require('os');
const path = require('path');
const request = require('supertest');
const {
    createUploadMiddleware,
    handleUploadComplete,
    handleUploadError,
} = require('../../middleware/fileUpload');
const { requestLimiter } = require('../../middleware/rateLimiter');

let root;
beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'posterrama-refusals-'));
});
afterEach(() => fs.remove(root));

/** Uploads files of this size, each with the first bytes of a video */
async function send(targetDirectory, names, { size = 200, ...limits } = {}) {
    const app = express();
    const localDirectory = { enabled: true, rootPath: root, ...limits };
    const upload = createUploadMiddleware({ localDirectory }).any();
    app.post('/upload', requestLimiter, upload, handleUploadComplete);
    app.use(handleUploadError);
    const video = Buffer.concat([Buffer.from('\0\0\0\x18ftypmp42'), Buffer.alloc(size)]);
    const sending = request(app).post('/upload').field('targetDirectory', targetDirectory);
    for (const name of names) sending.attach('files', video, name);
    const { status, body } = await sending;
    return { status, message: body.message };
}

test('how large a file may be', async () => {
    const limits = { maxFileSize: 2 * 1024 * 1024, size: 3 * 1024 * 1024 };
    expect(await send('motion', ['Paper Comet (2021).mp4'], limits)).toEqual({
        status: 413,
        message: 'This file is larger than 2 MB',
    });
});

test('how many files go at a time', async () => {
    const limits = { security: { maxConcurrentUploads: 2 } };
    expect(await send('motion', ['A.mp4', 'B.mp4', 'C.mp4'], limits)).toEqual({
        status: 413,
        message: 'No more than 2 files at a time',
    });
});

test.each(['avi', 'mkv'])('a .%s video, which no screen can play', async type => {
    expect(await send('motion', [`Paper Comet (2021).${type}`])).toEqual({
        status: 400,
        message: `Screens cannot play .${type} videos. Use mp4 or webm.`,
    });
    expect(await fs.readdir(path.join(root, 'motion')).catch(() => [])).toEqual([]);
});

test.each(['mp4', 'webm', 'mov', 'm4v'])('a .%s video is taken', async type => {
    expect((await send('motion', [`Paper Comet (2021).${type}`])).status).toBe(200);
});
