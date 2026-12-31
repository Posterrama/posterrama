/** Reading what is in a posterpack: only the list and metadata.json, once, and nothing strange out of it */
const fs = require('fs');
const os = require('os');
const path = require('path');
const AdmZip = require('adm-zip');
const { readPack, readPacks, cleanMetadata } = require('../../utils/posterpack');

let dir;
beforeEach(() => (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'packs-'))));
afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
});
const make = (name, files) => {
    const zip = new AdmZip();
    for (const [entry, content] of Object.entries(files))
        zip.addFile(
            entry,
            Buffer.isBuffer(content)
                ? content
                : Buffer.from(typeof content === 'string' ? content : JSON.stringify(content))
        );
    const file = path.join(dir, name);
    zip.writeZip(file);
    return file;
};

test('its parts and its metadata', async () => {
    const file = make('a.zip', {
        'poster.jpg': 'x',
        'Extra/THUMB.PNG': 'x',
        'motion.mp4': 'x',
        'trailer.txt': 'x',
        'metadata.json': '\uFEFF{"title":"Fathom","year":2024}',
    });
    const pack = await readPack(file);
    expect(pack.has).toEqual({
        poster: true,
        background: false,
        thumbnail: true,
        clearlogo: false,
        trailer: false,
        theme: false,
        motion: true,
    });
    expect(pack.metadata).toMatchObject({ title: 'Fathom', year: 2024 });
    expect(pack.size).toBe(fs.statSync(file).size);
});

test('the pack is not read again until it changes, and never the film in it', async () => {
    const file = make('a.zip', {
        'poster.jpg': 'x',
        'trailer.mp4': require('crypto').randomBytes(3 * 1024 * 1024),
        'metadata.json': { title: 'One' },
    });
    const open = jest.spyOn(fs.promises, 'open');
    const stream = jest.spyOn(fs, 'createReadStream');
    await readPack(file);
    const opened = open.mock.calls.length;
    expect(opened).toBeGreaterThan(0);
    expect(stream.mock.calls.every(([, part]) => part.end - part.start < 1000)).toBe(true);
    await readPacks([file, file]);
    expect(open).toHaveBeenCalledTimes(opened);

    make('a.zip', { 'background.jpg': 'x', 'metadata.json': { title: 'Another' } });
    const pack = await readPack(file);
    expect([pack.has.poster, pack.has.background, pack.metadata.title]).toEqual([
        false,
        true,
        'Another',
    ]);
});

test('a damaged pack does not stop the others, and is not tried again', async () => {
    const good = make('good.zip', { 'poster.jpg': 'x' });
    const bad = path.join(dir, 'bad.zip');
    fs.writeFileSync(bad, 'not a zip');
    const packs = await readPacks([bad, good, path.join(dir, 'gone.zip')]);
    expect(packs.map(pack => pack?.has.poster)).toEqual([undefined, true, undefined]);
    const open = jest.spyOn(fs.promises, 'open');
    await expect(readPack(bad)).rejects.toThrow('damaged');
    expect(open).not.toHaveBeenCalled();
});

test('metadata that unpacks to something enormous is left out', async () => {
    const file = make('bomb.zip', {
        'poster.jpg': 'x',
        'metadata.json': JSON.stringify({ title: 'a'.repeat(50 * 1024 * 1024) }),
    });
    expect(fs.statSync(file).size).toBeLessThan(200 * 1024);
    const stream = jest.spyOn(fs, 'createReadStream');
    expect(await readPack(file)).toMatchObject({ metadata: null, has: { poster: true } });
    expect(stream).not.toHaveBeenCalled();
});

describe('metadata of the wrong kind', () => {
    test.each([[null], [[]], ['text'], [7], ['{broken']])('%j is none', async value => {
        const file = make('a.zip', { 'metadata.json': value });
        expect((await readPack(file)).metadata).toBeNull();
    });

    test('lists without holes, and people with a name', () => {
        expect(
            cleanMetadata({
                title: { a: 1 },
                overview: 5,
                genres: 'Drama',
                studios: [null, '', 'Quill'],
                cast: [null, 'Ada', { name: 'Bo', role: 'Cook' }, { role: 'x' }, 7, []],
                directors: { name: 'Cy' },
                year: 2001,
            })
        ).toEqual({
            overview: '5',
            genres: ['Drama'],
            studios: ['Quill'],
            cast: ['Ada', { name: 'Bo', role: 'Cook' }],
            directors: [{ name: 'Cy' }],
            year: 2001,
            imdbUrl: null,
        });
    });

    test.each([
        ['https://www.imdb.com/title/tt0133093', 'https://www.imdb.com/title/tt0133093'],
        ['http://imdb.com/title/tt0133093/?ref=1', 'https://www.imdb.com/title/tt0133093'],
        ['https://elsewhere.example/imdb.com/title/tt1', null],
        ['https://www.imdb.com.elsewhere.example/title/tt1', null],
        ['javascript:alert(1)', null],
        [{ a: 1 }, null],
    ])('the address %j', (imdbUrl, expected) => {
        expect(cleanMetadata({ imdbUrl }).imdbUrl).toBe(expected);
    });

    test('music from elsewhere', () => {
        expect(cleanMetadata({ themeUrl: 'https://elsewhere.example/a.mp3' }).themeUrl).toBeNull();
        expect(cleanMetadata({ themeUrl: '//elsewhere.example/a.mp3' }).themeUrl).toBeNull();
        expect(cleanMetadata({ themeUrl: '/local-media/a.mp3' }).themeUrl).toBe(
            '/local-media/a.mp3'
        );
    });
});
