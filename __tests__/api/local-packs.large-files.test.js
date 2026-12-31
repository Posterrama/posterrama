/** Videos out of packs: a browser asks for them in parts, stops halfway, and a file can be damaged */
const AdmZip = require('adm-zip');
const crypto = require('crypto');
const express = require('express');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { PassThrough } = require('stream');
const logger = require('../../utils/logger');
const createLocalPacksRouter = require('../../routes/local-packs');

const VIDEO = crypto.randomBytes(6 * 1024 * 1024);
// Repeats, so it is packed smaller
const TRAILER = Buffer.from(Array.from({ length: 300000 }, (_, i) => `${i} `).join(''));
const STORED = 0;

let root;
let server;
let opened;
beforeAll(done => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-packs-'));
    const folder = path.join(root, 'motion', 'Paper Comet (2021)');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'motion.mp4'), VIDEO);

    const zip = new AdmZip();
    zip.addFile('poster.jpg', Buffer.alloc(101 * 1024 * 1024));
    zip.addFile('motion.mp4', VIDEO);
    zip.getEntry('motion.mp4').header.method = STORED;
    zip.addFile('extras/trailer.mp4', TRAILER);
    zip.writeZip(path.join(root, 'motion', 'Pack.zip'));

    const app = express();
    const config = { localDirectory: { enabled: true } };
    const asyncHandler = handler => (req, res, next) => handler(req, res).catch(next);
    const localDirectorySource = { rootPaths: [root] };
    app.use(createLocalPacksRouter({ config, localDirectorySource, asyncHandler }));
    server = app.listen(0, '127.0.0.1', done);
});
afterAll(done => {
    fs.rmSync(root, { recursive: true, force: true });
    server.close(done);
});

const createReadStream = fs.createReadStream;
beforeEach(() => {
    opened = [];
    jest.spyOn(fs, 'createReadStream').mockImplementation((...args) => {
        const stream = createReadStream(...args);
        opened.push(stream);
        return stream;
    });
});
afterEach(() => jest.restoreAllMocks());

const FOLDER = `/local-folderpack?entry=motion&dir=${encodeURIComponent('motion/Paper Comet (2021)')}`;
const zipped = (entry, name = 'Pack') =>
    `/local-posterpack?entry=${entry}&zip=${encodeURIComponent(`motion/${name}.zip`)}`;

const ask = (url, { range, method = 'GET', stopEarly = false } = {}) =>
    new Promise((resolve, reject) => {
        const { port } = server.address();
        const headers = range ? { range } : {};
        const request = http.request({ port, host: '127.0.0.1', path: url, method, headers });
        request.on('error', error => (stopEarly ? undefined : reject(error)));
        request.on('response', response => {
            const chunks = [];
            response.on('error', () => {});
            response.on('data', chunk => {
                chunks.push(chunk);
                if (!stopEarly) return;
                request.destroy();
                resolve(undefined);
            });
            response.on('end', () => {
                const { statusCode, headers } = response;
                resolve({ statusCode, headers, body: Buffer.concat(chunks) });
            });
        });
        request.end();
    });

const allClosed = async () => {
    const until = Date.now() + 3000;
    while (opened.some(stream => !stream.closed) && Date.now() < until)
        await new Promise(resolve => setTimeout(resolve, 20));
    return opened.length > 0 && opened.every(stream => stream.closed);
};

test('a file that cannot be opened is an answer, not the end of the server', async () => {
    fs.createReadStream.mockImplementation((file, options) =>
        createReadStream(`${file}.gone`, options)
    );
    expect((await ask(FOLDER)).statusCode).toBeGreaterThanOrEqual(400);
    fs.createReadStream.mockRestore();
    expect((await ask(FOLDER)).statusCode).toBe(200);
});

test.each([
    ['a folder', FOLDER],
    ['a zip', zipped('motion')],
    ['a zip that is packed smaller', zipped('trailer')],
])('a browser that stops halfway leaves nothing open: %s', async (_name, url) => {
    for (let i = 0; i < 5; i++) await ask(url, { range: 'bytes=0-', stopEarly: true });
    expect(await allClosed()).toBe(true);
});

test('a screen that goes on while the file is still being opened is no error', async () => {
    const error = jest.spyOn(logger, 'error').mockImplementation(() => {});
    const { port } = server.address();
    const request = http.get({ port, host: '127.0.0.1', path: zipped('motion') });
    request.on('error', () => {});
    fs.createReadStream.mockImplementation((...args) => {
        // A slow disk: the screen is gone before the first bytes are there
        const late = new PassThrough();
        opened.push(late);
        request.destroy();
        setTimeout(() => createReadStream(...args).pipe(late), 200);
        return late;
    });
    await new Promise(resolve => request.on('close', resolve));
    expect(await allClosed()).toBe(true);
    expect(error).not.toHaveBeenCalled();
});

test.each([
    ['motion', VIDEO],
    ['trailer', TRAILER],
])('parts of a %s in a zip', async (entry, content) => {
    const { length } = content;
    for (const [range, from, to] of [
        ['bytes=0-99', 0, 99],
        ['bytes=1000000-1000999', 1000000, 1000999],
        [`bytes=${length - 10}-`, length - 10, length - 1],
        ['bytes=-500', length - 500, length - 1],
        [`bytes=5-${length + 100}`, 5, length - 1],
    ]) {
        const answer = await ask(zipped(entry), { range });
        expect(answer.statusCode).toBe(206);
        expect(answer.headers['content-range']).toBe(`bytes ${from}-${to}/${length}`);
        expect(answer.body.equals(content.subarray(from, to + 1))).toBe(true);
    }
    const whole = await ask(zipped(entry));
    expect(whole.headers['content-length']).toBe(String(length));
    expect(whole.body.equals(content)).toBe(true);
});

test('a small part of a video does not read the rest of the zip', async () => {
    const readWhole = jest.spyOn(fs, 'readFileSync');
    await ask(zipped('motion'), { range: 'bytes=5000-5099' });
    expect(readWhole.mock.calls.filter(([file]) => /\.zip$/.test(String(file)))).toEqual([]);
    expect(opened.map(stream => stream.bytesRead)).toEqual([100]);
});

test('a picture that unpacks to something enormous is refused', async () => {
    expect(fs.statSync(path.join(root, 'motion', 'Pack.zip')).size).toBeLessThan(10 * 1024 * 1024);
    expect((await ask(zipped('poster'))).statusCode).toBe(413);
});

test('only asking whether it is there opens no video', async () => {
    const answer = await ask(zipped('motion'), { method: 'HEAD' });
    expect(answer.statusCode).toBe(200);
    expect(opened).toEqual([]);
});

test('a zip that is replaced or damaged is noticed', async () => {
    const file = path.join(root, 'motion', 'Other.zip');
    const write = content => {
        const zip = new AdmZip();
        zip.addFile('trailer.mp4', content);
        fs.writeFileSync(file, zip.toBuffer());
    };
    write(TRAILER);
    expect((await ask(zipped('trailer', 'Other'))).body.length).toBe(TRAILER.length);
    write(TRAILER.subarray(0, 5000));
    expect((await ask(zipped('trailer', 'Other'))).body.length).toBe(5000);
    const bytes = fs.readFileSync(file);
    bytes.fill(0xff, 45, 200);
    fs.writeFileSync(file, bytes);
    expect((await ask(zipped('trailer', 'Other'))).statusCode).toBe(500);
});
