/** Names of uploaded files: other letters, hidden files, and what is said about a wrong one */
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
const { getPlaylistMedia } = require('../../lib/media-aggregator');
const LocalDirectorySource = require('../../sources/local');
const logger = require('../../utils/logger');
const { requestLimiter } = require('../../middleware/rateLimiter');

const PICTURE = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
let root;
beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'posterrama-names-'));
});
afterEach(() => fs.remove(root));

const upload = (name, { content = PICTURE, only, ifExists } = {}) => {
    const app = express();
    const config = { localDirectory: { rootPath: root } };
    const receive = createUploadMiddleware(config, only).any();
    app.post('/upload', requestLimiter, receive, handleUploadComplete);
    app.use(handleUploadError);
    const sent = request(app).post('/upload').field('targetDirectory', 'posters');
    if (ifExists) sent.field('ifExists', ifExists);
    return sent.attach('files', content, name);
};

test('accents and other letters stay as they are', async () => {
    const name = 'Café ünder 日本 (2005)';
    const answer = await upload(`${name}.jpg`);
    expect(answer.status).toBe(200);
    expect(answer.body.uploadedFiles[0].filename).toBe(`${name}.jpg`);
    const details = await fs.readJson(path.join(root, 'posters', `${name}.poster.json`));
    expect(details.title).toBe('Café ünder 日本');
});

test.each(['Wait... What (2010).jpg', 'Tick~Tock.jpg'])('dots and a wave: %s', async name => {
    const answer = await upload(name);
    expect(answer.status).toBe(200);
    expect(answer.body.uploadedFiles[0].filename).toBe(name);
});

test.each(['../Outside.jpg', '..\\Outside.jpg'])(
    'a name never leaves the folder: %s',
    async name => {
        await upload(name);
        expect(await fs.readdir(path.dirname(root))).not.toContain('Outside.jpg');
        expect(await fs.readdir(root)).toEqual(['posters']);
    }
);

test('an accent that a Mac sends apart is the same name', async () => {
    await upload('Café.jpg'.normalize('NFC'));
    const again = await upload('Café.jpg'.normalize('NFD'), { ifExists: 'ask' });
    expect(again.status).toBe(409);
});

test('the number of a copy is not part of the title', async () => {
    await upload('Paper Comet (2021) (2).jpg');
    const details = path.join(root, 'posters', 'Paper Comet (2021) (2).poster.json');
    expect(await fs.readJson(details)).toMatchObject({ title: 'Paper Comet', year: 2021 });
});

test('two pictures with the same name that are both kept both come by', async () => {
    await upload('Paper Comet (2021).jpg');
    const other = await upload('Paper Comet (2021).jpg', {
        content: Buffer.concat([PICTURE, PICTURE]),
    });
    expect(other.body.uploadedFiles[0].filename).toBe('Paper Comet (2021) (2).jpg');
    const { media } = await getPlaylistMedia({
        config: { mediaServers: [], localDirectory: { enabled: true, rootPath: root } },
        shuffleArray: list => list,
        localDirectorySource: new LocalDirectorySource({ enabled: true, rootPath: root }),
        processPlexItem: undefined,
        logger,
        isDebug: false,
    });
    expect(media.map(({ title }) => title)).toEqual(['Paper Comet', 'Paper Comet']);
});

test('a hidden file is refused with the reason', async () => {
    const answer = await upload('._Paper Comet.jpg');
    expect(answer.status).toBe(400);
    expect(answer.body.message).toContain('hidden file');
});

test.each([
    ['own', 'This is not a picture, whatever its name says'],
    [undefined, 'This is not a picture, video or zip, whatever its name says'],
])('a text file with the name of a picture (%s)', async (only, text) => {
    const answer = await upload('Broken.png', { content: Buffer.from('only words'), only });
    expect(JSON.stringify(answer.body)).toContain(text);
});
