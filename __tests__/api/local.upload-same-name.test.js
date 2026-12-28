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

describe('uploading a file with a name that is already there', () => {
    let root;
    let app;
    const picture = text => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from(text)]);
    const read = name => fs.readFileSync(path.join(root, 'posters', name)).toString('latin1');
    const upload = (text, ifExists, name = 'Paper Comet (2021).jpg') => {
        const sent = request(app).post('/upload').field('targetDirectory', 'posters');
        if (ifExists) sent.field('ifExists', ifExists);
        return sent.attach('files', picture(text), name);
    };

    beforeEach(async () => {
        root = await fs.mkdtemp(path.join(os.tmpdir(), 'posterrama-same-name-'));
        const config = { localDirectory: { enabled: true, rootPath: root } };
        app = express();
        app.post(
            '/upload',
            requestLimiter,
            createUploadMiddleware(config).any(),
            handleUploadComplete
        );
        app.use(handleUploadError);
        expect((await upload('first')).status).toBe(200);
    });
    afterEach(() => fs.remove(root));

    test('is refused when asked to, and the first one stays', async () => {
        const answer = await upload('second', 'ask');
        expect(answer.status).toBe(409);
        expect(answer.body.code).toBe('exists');
        expect(read('Paper Comet (2021).jpg')).toContain('first');
    });

    test('can be kept next to the first one', async () => {
        expect((await upload('second', 'keep')).status).toBe(200);
        expect((await upload('third', 'keep')).status).toBe(200);
        expect(read('Paper Comet (2021).jpg')).toContain('first');
        expect(read('Paper Comet (2021) (2).jpg')).toContain('second');
        expect(read('Paper Comet (2021) (3).jpg')).toContain('third');
    });

    test('replaces it when chosen', async () => {
        expect((await upload('second', 'replace')).status).toBe(200);
        expect(read('Paper Comet (2021).jpg')).toContain('second');
        expect(fs.readdirSync(path.join(root, 'posters')).filter(n => n.endsWith('.jpg'))).toEqual([
            'Paper Comet (2021).jpg',
        ]);
    });

    test('a file that is no picture does not replace the good one', async () => {
        const answer = await request(app)
            .post('/upload')
            .field('targetDirectory', 'posters')
            .field('ifExists', 'replace')
            .attach('files', Buffer.from('only text'), 'Paper Comet (2021).jpg');
        expect(answer.status).toBe(400);
        expect(read('Paper Comet (2021).jpg')).toContain('first');
    });

    test('a new name is just uploaded', async () => {
        expect((await upload('other', 'ask', 'Glass Tram (1999).jpg')).status).toBe(200);
    });

    test('a damaged zip is said in plain words', async () => {
        const answer = await request(app)
            .post('/upload')
            .field('targetDirectory', 'motion')
            .attach('files', Buffer.from('this is not a zip'), 'Broken Pack (2019).zip');
        expect(answer.body.errors[0].error).toBe('This is not a zip file, or it is damaged');
    });
});
