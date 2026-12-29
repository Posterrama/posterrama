/** Kodi: what it tells about the film, and its pictures through our own image route */
const http = require('http');
const { startFakeKodi, FILM } = require('../../test-support/fakePlayers');
const { playerServers } = require('../../lib/players');
const { readKodi, testKodi, titleOfFile } = require('../../services/kodi');
const { buildServerImageRequest, fetchImage } = require('../../routes/helpers/image-origin');

let kodi;
const server = () => playerServers({ players: { kodi: kodi.settings } })[0];
const read = async () => (await readKodi(server()))[0];
const imageOf = url => new URL(url, 'http://screen').searchParams.get('path');

beforeEach(async () => {
    kodi = await startFakeKodi();
    process.env.KODI_PASSWORD = kodi.password;
});
afterEach(async () => {
    delete process.env.KODI_PASSWORD;
    await kodi.stop();
});

test('tells what is playing, how far it is and whether it is paused', async () => {
    expect(await read()).toMatchObject({
        type: 'movie',
        title: 'The Paper Lantern',
        year: 2019,
        genres: ['Mystery'],
        duration: 100 * 60 * 1000,
        viewOffset: 30 * 60 * 1000,
        state: 'playing',
        playerId: 'kodi:player',
        _source: 'kodi',
    });
    kodi.speed = 0;
    expect((await read()).state).toBe('paused');
    kodi.playing = null;
    expect(await read()).toBeUndefined();
});

test('a poster has no address of Kodi, and nothing else can be asked with ours', async () => {
    const session = await read();
    // Kodi puts the password of a network folder in the address of a picture
    expect(JSON.stringify(session)).not.toMatch(/secret|smb|made-up/);
    const image = imageOf(session.posterUrl);
    const request = buildServerImageRequest(server(), image);
    expect(request.url).toContain('/image/image%3A%2F%2Fsmb');
    expect(request.url).not.toContain(kodi.password);
    expect((await fetchImage(request, { servers: [], timeoutMs: 3000 })).contentType).toBe(
        'image/jpeg'
    );
    for (const path of [
        '/image/image%3A%2F%2Fother',
        '/playing/0123456789abcdef0123456789abcdef',
        '/jsonrpc',
        '/vfs/special%3A%2F%2Fprofile%2Fpasswords.xml',
    ])
        expect(() => buildServerImageRequest(server(), path)).toThrow(
            expect.objectContaining({ reason: 'blocked' })
        );
});

test('an episode has the poster of the series', async () => {
    kodi.playing = {
        id: 3,
        type: 'episode',
        title: 'Low Tide',
        showtitle: 'Harbour Lights',
        season: 2,
        episode: 4,
        art: { thumb: 'image://still/', 'tvshow.poster': 'image://series/' },
    };
    const session = await read();
    expect(session).toMatchObject({
        type: 'episode',
        title: 'Low Tide',
        grandparentTitle: 'Harbour Lights',
        parentTitle: 'Season 2',
        index: 4,
    });
    expect(buildServerImageRequest(server(), imageOf(session.posterUrl)).url).toContain('series');
});

test('music has the cover of its album', async () => {
    Object.assign(kodi, {
        player: 'audio',
        playing: {
            id: 9,
            type: 'song',
            title: 'Slow Rain',
            artist: ['The Paper Boats'],
            album: 'Harbour',
            thumbnail: 'image://cover/',
        },
    });
    expect(await read()).toMatchObject({
        type: 'track',
        grandparentTitle: 'The Paper Boats',
        parentTitle: 'Harbour',
        song: 'Slow Rain · The Paper Boats',
        posterUrl: expect.stringContaining('/image?server=now-playing-kodi&path=/playing/'),
    });
});

test('a file outside the library gets its title and year from its name', async () => {
    kodi.playing = { type: 'unknown', label: 'Paper.Lantern.2019.1080p.x265.mkv', title: '' };
    expect(await read()).toMatchObject({ title: 'Paper Lantern', year: 2019, posterUrl: null });
    // Some versions say -1 instead of nothing: the next film is another one all the same
    const keys = [];
    for (const label of ['One.2001.mkv', 'Two.2002.mkv']) {
        kodi.playing = { id: -1, type: 'unknown', label };
        keys.push((await read()).ratingKey);
    }
    expect(new Set(keys).size).toBe(2);
    expect(titleOfFile('2048 (2016).mp4')).toEqual({ title: '2048', year: 2016 });
    expect(titleOfFile('Holiday')).toEqual({ title: 'Holiday', year: null });
});

test('photos are no film, and an older Kodi that knows less still answers', async () => {
    kodi.player = 'picture';
    expect(await read()).toBeUndefined();
    kodi.player = 'video';
    kodi.unknown = ['streamdetails'];
    expect(await read()).toMatchObject({ title: FILM.title });
});

test('says which Kodi answers; an error never has the password in it', async () => {
    expect(await testKodi(server())).toEqual({ version: '21.1' });
    const wrong = await testKodi({ ...server(), password: 'other-secret' }).catch(error => error);
    expect(wrong.status).toBe(401);
    expect(JSON.stringify([wrong.message, wrong])).not.toContain('other-secret');
});

test('an answer without an end is not read to the end', async () => {
    const part = Buffer.alloc(1024 * 1024, ' ');
    let sent = 0;
    const endless = http.createServer((_req, res) => {
        const more = () => {
            while (!res.destroyed && res.write(part)) sent++;
            sent++;
        };
        res.on('drain', more);
        more();
    });
    await new Promise(resolve => endless.listen(0, '127.0.0.1', () => resolve(undefined)));
    try {
        const { port } = /** @type {import('net').AddressInfo} */ (endless.address());
        await expect(testKodi({ ...server(), port })).rejects.toMatchObject({ status: 404 });
        expect(sent).toBeLessThan(60);
    } finally {
        endless.closeAllConnections();
        await new Promise(resolve => endless.close(resolve));
    }
});
