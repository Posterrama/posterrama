/** Zidoo, Dune HD, R_volution and Zappiti Neo: tried with made-up players only */
jest.mock('../../utils/logger', () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
}));
const http = require('http');
const logger = require('../../utils/logger');
const { startFakeZidoo, startFakeDune } = require('../../test-support/fakeCinemaPlayers');
const { deviceServers } = require('../../lib/players');
const { imageUrl } = require('../../lib/playing-images');
const { createPictureCheck } = require('../../lib/picture-check');
const { buildServerImageRequest } = require('../../routes/helpers/image-origin');
const { readZidoo } = require('../../services/zidoo');
const { readDune, parseStatus } = require('../../services/dune');
const { DEVICES } = require('../../services/devices');

let player;
const settings = () => ({ players: { devices: [player.settings] } });
const server = () => deviceServers(settings())[0];
const pathOf = url => String(new URL(url, 'http://screen').searchParams.get('path'));
const isThere = url => createPictureCheck(settings())(url);
const refused = expect.objectContaining({ reason: 'blocked' });

afterEach(async () => {
    await player?.stop();
    // Nothing in any of these tests may have operated the player, or given it a login
    expect(player?.forbidden).toEqual([]);
});

describe('Zidoo', () => {
    const read = async () => (await readZidoo(server()))[0];
    // Another path every time: what the library said is kept
    let count = 0;
    const play = async (video, about) => {
        const path = video.path ?? `/storage/${++count}/${video.title || 'film.mkv'}`;
        player = await startFakeZidoo();
        Object.assign(player.video, video, { path });
        if (about) player.library[path] = about;
        return read();
    };

    test('a film with the name, year and poster of its own library', async () => {
        player = await startFakeZidoo();
        const session = await read();
        expect(session).toMatchObject({
            type: 'movie',
            title: 'The Paper Lantern',
            year: 2019,
            resolution: '4K',
            hasHDR: true,
            hasDolbyVision: false,
            audioCodec: 'DTS-HD MA',
            audioChannels: '7.1',
            duration: 6000000,
            viewOffset: 1800000,
            state: 'playing',
            playerId: 'zidoo:one',
            _source: 'zidoo',
        });
        expect(await isThere(session.posterUrl)).toBe(true);
        expect(await isThere(session.backdropUrl)).toBe(true);
        expect(player.asked.slice(-2)).toEqual([
            '/ZidooPoster/v2/getPoster?id=21&w=1000&h=1500',
            '/ZidooPoster/v2/getBackdrop?id=21&w=1920&h=1080',
        ]);
        // The library is asked once for a film
        await read();
        expect(player.asked.filter(one => one.includes('getAggregation'))).toEqual([
            '/ZidooPoster/v2/getAggregationOfFile?path=/storage/films%20%26%20more/Paper.Lantern.2019.2160p.mkv',
        ]);
    });

    test('an episode has the poster of its series', async () => {
        const about = {
            episode: { id: 3, parentId: 2, aggregation: { name: 'Low Tide', episodeNumber: 4 } },
            season: {
                id: 2,
                parentId: 1,
                aggregation: { seasonNumber: 2, tvName: 'Harbour Lights' },
            },
        };
        const session = await play({ title: 'e4.mkv' }, about);
        expect(session).toMatchObject({
            type: 'episode',
            title: 'Low Tide',
            grandparentTitle: 'Harbour Lights',
            parentTitle: 'Season 2',
            parentIndex: 2,
            index: 4,
        });
        expect(buildServerImageRequest(server(), pathOf(session.posterUrl)).url).toContain('id=1&');
    });

    test('a film that its library does not know goes by the name of the file', async () => {
        expect(await play({ title: 'Nine.Umbrellas.2021.1080p.mkv', width: 1920 })).toMatchObject({
            title: 'Nine Umbrellas',
            year: 2021,
            posterUrl: null,
            // The screen gets HDR, but that says nothing about this film
            hasHDR: false,
        });
        await player.stop();
        expect(
            await play({ title: 'Slow Weather', path: 'http://192.168.1.9/stream/7' })
        ).toMatchObject({ title: 'Slow Weather', year: null });
        await player.stop();
        // Started by an app of Emby or Jellyfin
        expect(
            await play({ title: 'Slow Weather', path: '/emby/videos/33370/stream.bluray' })
        ).toMatchObject({ title: 'Slow Weather', year: null });
    });

    test.each([
        ['with number 0', 0],
        ['with number 2', 2],
    ])('paused %s', async (_, status) => {
        expect(await play({ status })).toMatchObject({ state: 'paused' });
    });

    test('nothing plays', async () => {
        const nothing = { status: 0, title: '', path: '', width: 0, height: 0, duration: 0 };
        expect(await play(nothing)).toBeUndefined();
        for (const status of [804, 806, 405]) {
            player.status = status;
            expect(await read()).toBeUndefined();
        }
    });

    test.each([
        [' TrueHD Atmos 7.1 48.0KHz', 'Dolby TrueHD', '7.1'],
        ['E-AC3 5.1', 'Dolby Digital+', '5.1'],
        ['AC3 2.0', 'Dolby Digital', '2.0'],
        ['DTS:X 48.0KHz', 'DTS:X', null],
        ['something new 5.1', null, null],
        [undefined, null, null],
    ])('sound: %s', async (audioInfo, audioCodec, audioChannels) => {
        expect(await play({ audioInfo })).toMatchObject({ audioCodec, audioChannels });
    });

    test('Dolby Vision, and an older version that does not tell what it sends', async () => {
        expect(await play({ output: '3840X2160P Dolby Vision' })).toMatchObject({
            hasHDR: true,
            hasDolbyVision: true,
        });
        player.video.output = undefined;
        expect(await read()).toMatchObject({ hasHDR: false, hasDolbyVision: false });
    });

    test('only its pictures can be asked for', async () => {
        player = await startFakeZidoo();
        for (const path of [
            '/ZidooPoster/v2/getPoster?id=1&run=1',
            '/ZidooPoster/v2/getPoster?id=../1',
            '/ZidooPoster/v2/getPoster',
            '/ZidooPoster/v2/deleteAggregation?id=1',
            '/ZidooControlCenter/RemoteControl/sendkey?key=Key.Reboot',
        ])
            expect(() =>
                buildServerImageRequest(server(), pathOf(imageUrl(server(), path)))
            ).toThrow(refused);
    });
});

describe.each(['dune', 'rvolution'])('Dune HD and what is made with it: %s', type => {
    const read = async () => (await readDune(server()))[0];
    const play = async values => {
        player = await startFakeDune({ type, values });
        return read();
    };

    test('a film', async () => {
        const session = await play({});
        expect(session).toMatchObject({
            type: 'movie',
            title: 'Paper Lantern & Co',
            year: 2019,
            resolution: '4K',
            duration: 6000000,
            viewOffset: 1800000,
            state: 'playing',
            posterUrl: null,
            playerId: `${type}:one`,
            _source: type,
        });
        expect(await isThere(session.otherPicture)).toBe(true);
        expect(player.asked.at(-1)).toBe(
            '/cgi-bin/do?cmd=get_file&path=%2Fpersistfs%2Fcovers%2Flantern.jpg'
        );
    });

    test.each([
        [
            'the name of the file has the year',
            'smb://nas/films/Nine%20Umbrellas%20(2021).mkv',
            'Umbrellas',
            { title: 'Nine Umbrellas', year: 2021 },
        ],
        [
            'what it shows has the year',
            '/films/nu.mkv',
            'Nine Umbrellas (2021)',
            { title: 'Nine Umbrellas', year: 2021 },
        ],
        [
            'one of a list',
            '/films/Slow Weather.mkv',
            'Slow Weather.mkv (4 of 21)',
            { title: 'Slow Weather', year: null },
        ],
        [
            'an episode',
            'nfs://10.0.0.1:/tv:/Harbour Lights/Harbour.Lights.S02E04.Low.Tide.mkv',
            '',
            { title: 'Low Tide', grandparentTitle: 'Harbour Lights', parentIndex: 2, index: 4 },
        ],
        [
            'a stream',
            'https://films.example/watch/123.m3u8',
            'Slow Weather',
            { title: 'Slow Weather' },
        ],
    ])('%s', async (_, playback_url, playback_caption, expected) => {
        expect(await play({ playback_url, playback_caption })).toMatchObject(expected);
    });

    test('something very long that it shows does not hold up the server', async () => {
        const start = Date.now();
        const playback_caption = `Slow Weather${' '.repeat(200000)}x`;
        expect(await play({ playback_url: '', playback_caption })).toMatchObject({
            title: 'Slow Weather',
        });
        expect(Date.now() - start).toBeLessThan(1500);
    });

    test('paused, also as an older version tells it', async () => {
        expect(await play({ playback_state: 'paused' })).toMatchObject({ state: 'paused' });
        Object.assign(player.values, { playback_state: null, playback_speed: '0' });
        expect(await read()).toMatchObject({ state: 'paused' });
    });

    test.each([
        [{ player_state: 'standby' }],
        [{ player_state: 'navigator' }],
        [{ player_state: 'black_screen' }],
        [{ playback_state: 'stopped' }],
        [{ is_video: '0' }],
        [{ playback_url: '', playback_caption: '' }],
        [{ playback_url: 'udp://239.0.0.1:1234', playback_caption: null }],
    ])('nothing to show: %j', async values => {
        expect(await play(values)).toBeUndefined();
    });

    test('an older version that knows little, and a length that it does not know', async () => {
        const unknown = ['caption', 'picture', 'video_width', 'video_height'];
        const values = Object.fromEntries(unknown.map(one => [`playback_${one}`, null]));
        const session = await play({ ...values, playback_duration: '-1', playback_position: '-1' });
        expect(session).toMatchObject({
            title: 'film',
            otherPicture: null,
            resolution: null,
            duration: 0,
            viewOffset: 0,
        });
    });

    test.each(['http://films.example/poster.jpg', '/etc/passwd', '/tmp/config.xml', ''])(
        'no picture from %s',
        async playback_picture => {
            expect((await play({ playback_picture })).otherPicture).toBeNull();
        }
    );

    test('a picture is the only thing that can be asked through us', async () => {
        await play({});
        for (const path of [
            '/cgi-bin/do?cmd=standby',
            '/cgi-bin/do?cmd=black_screen&path=/a.jpg',
            '/cgi-bin/do?cmd=get_file&path=/a.jpg&cmd=standby',
            '/cgi-bin/do?cmd=get_file&path=/a.jpg&ir_code=1',
            '/cgi-bin/do?cmd=get_file&path=/a/../../etc/a.jpg',
            '/cgi-bin/do?cmd=get_file&path=/etc/passwd',
            '/cgi-bin/plugins/a.jpg',
        ])
            expect(() =>
                buildServerImageRequest(server(), pathOf(imageUrl(server(), path)))
            ).toThrow(refused);
    });
});

test('its answer is read whatever is in it', () => {
    const text = `<command_result><param name="a" value="&#233;&amp;amp; &#x41;&nope;"/>
        <param name='b' value='it "is"'/><param name="__proto__" value="x"/></command_result>`;
    expect(parseStatus(text)).toMatchObject({ a: 'é&amp; A&nope;', b: 'it "is"' });
    expect(parseStatus('<html>value="</html>')).toBeNull();
    expect(parseStatus('')).toBeNull();
    const start = Date.now();
    parseStatus(`<command_result>${'<param name="a" value="'.repeat(20000)}`);
    expect(Date.now() - start).toBeLessThan(1000);
});

describe('in use', () => {
    const until = async check => {
        for (let i = 0; i < 100 && !check(); i++) await new Promise(done => setTimeout(done, 10));
    };

    test.each([
        ['zidoo', startFakeZidoo, 'Zidoo Z9X answers'],
        ['dune', startFakeDune, 'Dune HD Pro Example answers'],
        ['rvolution', () => startFakeDune({ type: 'rvolution' }), 'Dune HD Pro Example answers'],
    ])('%s: is tried, and followed', async (type, start, message) => {
        player = await start();
        expect(await DEVICES[type].test(server())).toBe(message);
        const poller = DEVICES[type].follow({ server: server(), finish: async all => all });
        const heard = jest.fn();
        poller.on('sessions', heard);
        poller.start();
        await until(() => heard.mock.calls.length);
        poller.stop();
        expect(poller.getSessions().sessions).toHaveLength(1);
    });

    test('in standby', async () => {
        player = await startFakeDune({ values: { player_state: 'standby', product_name: null } });
        expect(await DEVICES.dune.test(server())).toBe('Dune HD answers, and is in standby now');
    });

    test('something else at that address', async () => {
        player = await startFakeZidoo();
        const other = http.createServer((_req, res) => res.end('<html>router</html>'));
        await new Promise(done => other.listen(0, '127.0.0.1', () => done(undefined)));
        const { port } = /** @type {any} */ (other.address());
        for (const type of ['zidoo', 'dune', 'rvolution']) {
            const [there] = deviceServers({
                players: { devices: [{ ...player.settings, type, port }] },
            });
            await expect(DEVICES[type].test(there)).rejects.toMatchObject({ status: 404 });
        }
        await new Promise(done => {
            other.close(done);
            other.closeAllConnections();
        });
    });

    test('the log has no address when it is off', async () => {
        player = await startFakeZidoo();
        const [gone] = deviceServers({ players: { devices: [{ ...player.settings, port: 1 }] } });
        const poller = DEVICES.zidoo.follow({ server: gone, finish: async all => all });
        for (let i = 0; i < 3; i++) await poller.poll();
        expect(logger.info).toHaveBeenCalledWith('Zidoo (one) does not answer, asking less often', {
            error: 'No answer',
            code: 'ECONNREFUSED',
        });
    });
});
