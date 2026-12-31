/** Album covers for Wallart, asked from a started server that reads a made-up Plex */
const fs = require('fs');
const { startFakePlex, ALBUMS } = require('../../test-support/fakePlex');
const { createAppFolder, startServer } = require('../../test-support/runningServer');

let dir, plex, server;
beforeAll(async () => {
    plex = await startFakePlex();
    dir = createAppFolder({
        env: plex.env,
        config: { mediaServers: [{ ...plex.server, musicFilters: { genres: ['Rock'] } }] },
    });
    server = await startServer(dir);
}, 60000);
afterAll(async () => {
    await server?.stop('SIGKILL');
    await plex.stop();
    fs.rmSync(dir, { recursive: true, force: true });
});
const albums = async (query = '') =>
    (await fetch(`${server.url}/get-media?musicMode=1${query}`)).json();
const titles = genre => ALBUMS.filter(a => a.Genre[0].tag === genre).map(a => a.title);

test('gives the albums that pass the filters of the server', async () => {
    const found = await albums();
    expect(found.map(item => item.title).sort()).toEqual(titles('Rock').sort());
    expect(found[0]).toMatchObject({ type: 'music', artist: 'The Paper Boats' });
    const cover = await fetch(new URL(found[0].posterUrl, server.url));
    expect(cover.headers.get('content-type')).toMatch(/^image\//);
});

test('gives no more than asked', async () => {
    expect(await albums('&count=1')).toHaveLength(1);
});

test('gives films without the music switch', async () => {
    const media = await (await fetch(`${server.url}/get-media`)).json();
    expect(media.length).toBeGreaterThan(0);
    expect(media.every(item => item.type !== 'music')).toBe(true);
});

test('the admin can choose from the music of the server', async () => {
    const ask = async route => {
        const answer = await server.admin(`/api/admin/plex/${route}`);
        return { status: answer.status, body: await answer.json() };
    };
    const libraries = await ask('music-libraries');
    expect(libraries.body.map(one => one.title)).toEqual(['Music']);
    const genres = await ask('music-genres?library=2');
    expect(genres.body.map(one => one.tag).sort()).toEqual(['Jazz', 'Rock']);
    expect((await ask('music-genres')).status).toBe(400);
    expect((await ask('music-artists')).status).toBe(400);
    const anybody = await fetch(`${server.url}/api/admin/plex/music-libraries`);
    expect(anybody.status).toBe(401);
});

test('keeps the albums it had when Plex is gone', async () => {
    await plex.stop();
    expect((await albums('&count=7')).length).toBeGreaterThan(0);
}, 60000);
