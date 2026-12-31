/** Pictures of the user's own folders and posterpacks, just large enough for a screen */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Readable } = require('stream');
const express = require('express');
const request = require('supertest');
const sharp = require('sharp');
const { smallPicture, sizeOf } = require('../../lib/small-pictures');
const createLocalMediaRouter = require('../../routes/local-media');

const picture = (width, height, channels = 3) =>
    sharp({
        create: { width, height, channels, background: { r: 200, g: 90, b: 20, alpha: 0.5 } },
    });
const measured = async file => {
    const { width, height, format } = await sharp(file).metadata();
    return { width, height, format };
};

let folder;
beforeEach(() => (folder = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'small-'))));
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

const ask = async (original, size, key = 'one') => {
    const open = jest.fn(async () => Readable.from([original]));
    return { open, copy: await smallPicture({ key, size, open, folder }) };
};

test('only a reasonable size counts', () => {
    expect(sizeOf({ width: '360', height: '540' })).toEqual({ width: 360, height: 540 });
    expect(sizeOf({ width: '360' })).toEqual({ width: 360, height: 0 });
    for (const query of [{}, { width: '0' }, { width: '-5' }, { width: '4001' }, { width: 'x' }])
        expect(sizeOf(query)).toBeNull();
    expect(sizeOf({ width: '300', height: '9999' })).toBeNull();
    expect(sizeOf({ width: ['300', '400'] })).toBeNull();
});

test('a large poster becomes a small one, once', async () => {
    const original = await picture(1000, 1500).jpeg().toBuffer();
    const first = await ask(original, { width: 360, height: 540 });
    expect(first.copy.type).toBe('image/jpeg');
    expect(await measured(first.copy.file)).toEqual({ width: 360, height: 540, format: 'jpeg' });
    const second = await ask(original, { width: 360, height: 540 });
    expect(second.open).not.toHaveBeenCalled();
    expect(second.copy).toEqual(first.copy);
    // Another version of the file has another name
    expect((await ask(original, { width: 360, height: 540 }, 'two')).open).toHaveBeenCalled();
    expect(fs.readdirSync(folder).filter(name => name.endsWith('.tmp'))).toEqual([]);
});

test('it covers the place, whatever its shape is', async () => {
    const wide = await picture(3000, 1000).jpeg().toBuffer();
    const { copy } = await ask(wide, { width: 480, height: 720 });
    expect(await measured(copy.file)).toMatchObject({ width: 2160, height: 720 });
});

test('a logo stays clear around its letters', async () => {
    const logo = await picture(1200, 400, 4).png().toBuffer();
    const { copy } = await ask(logo, { width: 480, height: 0 });
    expect(copy.type).toBe('image/png');
    expect((await sharp(copy.file).metadata()).hasAlpha).toBe(true);
});

test('what is small already, or no picture at all, stays as it is', async () => {
    const small = await picture(200, 300).jpeg().toBuffer();
    expect((await ask(small, { width: 360, height: 540 })).copy).toBeNull();
    expect((await ask(Buffer.from('no picture'), { width: 360, height: 0 }, 'x')).copy).toBeNull();
    expect(fs.readdirSync(folder)).toEqual([]);
});

test('many screens at the same time read the file once', async () => {
    const original = await picture(1000, 1500).jpeg().toBuffer();
    const open = jest.fn(async () => Readable.from([original]));
    const wish = { key: 'busy', size: { width: 240, height: 360 }, open, folder };
    const copies = await Promise.all([1, 2, 3, 4].map(() => smallPicture(wish)));
    expect(open).toHaveBeenCalledTimes(1);
    expect(new Set(copies.map(copy => copy.file)).size).toBe(1);
});

test('a picture of a folder comes in the size that a page asks for', async () => {
    fs.mkdirSync(path.join(folder, 'posters'));
    const own = path.join(folder, 'posters', 'Orbit.jpg');
    await picture(1000, 1500).jpeg().toFile(own);
    const app = express();
    const home = process.cwd();
    process.chdir(folder);
    fs.mkdirSync('image_cache');
    try {
        app.use(
            createLocalMediaRouter({
                getSource: () => ({ rootPaths: [folder], resolveContainedPath: async () => own }),
            })
        );
        const get = query => request(app).get(`/local-media/posters/Orbit.jpg${query}`);
        const small = await get('?width=240&height=360').expect(200);
        expect(await measured(small.body)).toMatchObject({ width: 240, height: 360 });
        const whole = await get('').expect(200);
        expect(await measured(whole.body)).toMatchObject({ width: 1000, height: 1500 });
        await get('?width=nonsense').expect(200);
    } finally {
        process.chdir(home);
    }
});
