/** What people put in the folders themselves: loose videos, hidden files, copies and other formats */
const fs = require('fs-extra');
const os = require('os');
const path = require('path');
const LocalDirectorySource = require('../../sources/local');

let root;
let source;
const put = (name, text = 'x') => fs.outputFile(path.join(root, name), text);
const titles = async type =>
    (await source.fetchMedia([''], type, 50)).map(({ title }) => title).sort();

beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'posterrama-loose-'));
    source = new LocalDirectorySource({ localDirectory: { enabled: true, rootPath: root } });
});
afterEach(async () => {
    await source.cleanup();
    await fs.remove(root);
});

test('a loose video is a moving poster, with the picture of the same name as its still', async () => {
    await put('motion/Paper Comet (2021).mp4');
    await put('motion/Glass Harbour #2 (2022).webm');
    await put('motion/Old Disc (2001).mkv');
    await put('posters/paper comet (2021).jpg');
    const items = await source.fetchMedia([''], 'motion', 50);
    expect(items).toHaveLength(2);
    expect(items.find(one => one.title === 'Paper Comet')).toMatchObject({
        year: 2021,
        motionPosterUrl: '/local-media/motion/Paper%20Comet%20(2021).mp4',
        posterUrl: '/local-media/posters/paper%20comet%20(2021).jpg',
        isMotionPoster: true,
        usage: { cinema: true, wallart: false, screensaver: false },
    });
    expect(items.find(one => one.title === 'Glass Harbour #2')).toMatchObject({
        motionPosterUrl: '/local-media/motion/Glass%20Harbour%20%232%20(2022).webm',
        posterUrl: null,
    });
});

test.each([
    ['without a stored list of formats', undefined],
    ['with the list of an older version', ['jpg', 'png', 'mp4', 'webm', 'avi', 'zip']],
])('every video that a browser can play counts, %s', async (_, supportedFormats) => {
    source = new LocalDirectorySource({
        localDirectory: { enabled: true, rootPath: root, supportedFormats },
    });
    for (const kind of ['mp4', 'webm', 'mov', 'm4v']) await put(`motion/Film ${kind}.${kind}`);
    expect(await titles('motion')).toEqual(['Film m4v', 'Film mov', 'Film mp4', 'Film webm']);
});

test('loose videos come along with the packs in the same folder', async () => {
    await put('motion/Paper Comet (2021).mp4');
    await put('motion/Tin Orchard/motion.mp4');
    expect(await titles('motion')).toEqual(['Paper Comet', 'Tin Orchard']);
});

test('hidden files do not count, because they are never served', async () => {
    for (const name of ['posters/._Paper Comet.jpg', 'posters/.hidden.jpg', 'motion/._Loop.mp4'])
        await put(name);
    await put('posters/Paper Comet.jpg');
    expect(await titles('poster')).toEqual(['Paper Comet']);
    expect(await titles('motion')).toEqual([]);
});

test('a bmp picture is a poster, a video is not', async () => {
    await put('posters/Paper Comet.bmp');
    await put('posters/Loop.mp4');
    expect(await titles('poster')).toEqual(['Paper Comet']);
});

test('names in another script are not the same title', async () => {
    await put('posters/日本 (2005).jpg');
    await put('posters/東京 (2005).jpg');
    const found = await source.fetchMedia([''], 'poster', 5);
    expect(new Set(found.map(({ sourceId }) => sourceId)).size).toBe(2);
});

test.each([
    ['Paper Comet (2021) (2).jpg', 'Paper Comet', 2021],
    ['Paper Comet (2021).jpg', 'Paper Comet', 2021],
    ['Paper Comet (2).jpg', 'Paper Comet (2)', null],
])('%s is %s', async (name, title, year) => {
    await put(`posters/${name}`);
    expect((await source.fetchMedia([''], 'poster', 5))[0]).toMatchObject({ title, year });
});

describe('the folder is watched', () => {
    const changes = [];
    beforeEach(async () => {
        changes.length = 0;
        await source.createDirectoryStructure();
        await source.startFileWatcher();
        source.events.on('media-changed', one =>
            changes.push(`${one.kind} ${path.relative(root, one.path)}`)
        );
        await new Promise(done => source.watcher.once('ready', done));
        // A busy Mac needs a moment before it passes on the first changes
        await new Promise(done => setTimeout(done, 500));
    });
    const until = async wanted => {
        for (let i = 0; i < 100 && !changes.includes(wanted); i++)
            await new Promise(done => setTimeout(done, 100));
    };

    test('and when that fails the files still come by', async () => {
        await put('posters/Paper Comet.jpg');
        for (let i = 0; i < 6; i++) source.watcher?.emit('error', new Error('ENOSPC'));
        expect(source.watcher).toBeNull();
        expect(await titles('poster')).toEqual(['Paper Comet']);
    });

    test('for new and removed posters, but not for our own files', async () => {
        await put('.posterrama/notes.jpg');
        await put('posters/Paper Comet.poster.json', '{"title":"Mine"}');
        await put('posters/Paper Comet.jpg');
        await until('add posters/Paper Comet.jpg');
        await fs.remove(path.join(root, 'posters/Paper Comet.jpg'));
        await until('remove posters/Paper Comet.jpg');
        expect(changes).toEqual(['add posters/Paper Comet.jpg', 'remove posters/Paper Comet.jpg']);
        // What somebody wrote beside it is still there when the poster comes back
        expect(await fs.pathExists(path.join(root, 'posters/Paper Comet.poster.json'))).toBe(true);
    }, 30000);
});
