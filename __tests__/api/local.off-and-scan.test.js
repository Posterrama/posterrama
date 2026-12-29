/** Uploading while your own files are not shown, and reading the folder again */
const express = require('express');
const fs = require('fs-extra');
const os = require('os');
const path = require('path');
const request = require('supertest');
const { initializeLocalDirectory } = require('../../lib/local-directory-init');
const logger = require('../../utils/logger');

let root;
let refreshed;
const start = enabled => {
    const config = { localDirectory: { enabled, rootPath: root }, mediaServers: [] };
    const made = initializeLocalDirectory(
        /** @type {any} */ ({ config, logger, port: 0, getPlexClient() {}, getJellyfinClient() {} })
    );
    const app = express();
    app.use(
        require('../../routes/local-directory')({
            ...made,
            logger,
            config,
            express,
            asyncHandler: fn => (req, res, next) => fn(req, res, next).catch(next),
            isAuthenticated: (req, res, next) => next(),
            isDebug: false,
            cacheManager: { clear() {} },
            refreshPlaylistCache: async () => {
                await new Promise(done => setTimeout(done, 20));
                refreshed.push(
                    ...((await made.localDirectorySource?.fetchMedia([''], 'poster', 9)) || [])
                );
            },
            fs,
            path,
            getPlexClient() {},
            getJellyfinClient() {},
        })
    );
    return app;
};

beforeEach(async () => {
    refreshed = [];
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'posterrama-off-'));
});
afterEach(() => fs.remove(root));

test('files can be uploaded while they are not shown', async () => {
    const answer = await request(start(false))
        .post('/api/local/upload')
        .field('targetDirectory', 'posters')
        .attach('files', Buffer.from([0xff, 0xd8, 0xff, 0xd9]), 'Paper Comet (2021).jpg');
    expect(answer.status).toBe(200);
    expect(await fs.pathExists(path.join(root, 'posters', 'Paper Comet (2021).jpg'))).toBe(true);
});

test('the titles are up to date when reading the folder again is done', async () => {
    const app = start(true);
    await fs.outputFile(path.join(root, 'posters', 'Paper Comet (2021).jpg'), 'x');
    const answer = await request(app).post('/api/local/scan').send({});
    expect(answer.body).toMatchObject({ success: true, metadataCreated: 1 });
    expect(refreshed.map(({ title }) => title)).toEqual(['Paper Comet']);
});
