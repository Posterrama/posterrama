/** Kaleidescape: made from the maker's manual and tried with a made-up player */
jest.mock('../../utils/logger', () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
}));
const logger = require('../../utils/logger');
const { startFakeKaleidescape, FILMS } = require('../../test-support/fakeKaleidescape');
const { KaleidescapeConnection, testKaleidescape } = require('../../services/kaleidescape');
const {
    createReader,
    parseMessage,
    escape,
    checksum,
} = require('../../services/kaleidescapeProtocol');
const { deviceServers } = require('../../lib/players');
const { createPictureCheck } = require('../../lib/picture-check');

const QUICK = {
    connect: 300,
    answer: 120,
    silence: 150,
    pauses: [20, 40, 60],
    patience: 300,
};
const wait = ms => new Promise(done => setTimeout(done, ms));
const until = async check => {
    for (let i = 0; i < 300 && !check(); i++) await wait(10);
    expect(check()).toBeTruthy();
};

describe('the messages', () => {
    // As they are printed in the manual
    test.each([
        ['01/1/000:/89', { sequence: '1', status: '000', name: '', fields: [] }],
        ['01/3/010:/92', { sequence: '3', status: '010', name: '', fields: [] }],
        [
            '01/!/000:DEVICE_POWER_STATE:0:0:/47',
            { sequence: '!', status: '000', name: 'DEVICE_POWER_STATE', fields: ['0', '0'] },
        ],
        ['03/!/PLAYER_RESTART:/00', { sequence: '!', status: '000', name: 'PLAYER_RESTART' }],
        ['??/?/004:/12', { sequence: '?', status: '004' }],
        ['01/2/000:VIDEO_MODE2:00:01/00', { name: 'VIDEO_MODE2', fields: ['00', '01'] }],
        [
            '01/2/000:TITLE_NAME:A\\:B\\/C\\\\D\\nE\\d233:/00',
            { name: 'TITLE_NAME', fields: ['A:B/C\\D\nEé'] },
        ],
        ['01/2/000:TITLE_NAME::/00', { name: 'TITLE_NAME', fields: [''] }],
    ])('%s', (text, expected) => {
        expect(parseMessage(text)).toMatchObject(expected);
    });

    test.each(['', 'HTTP/1.1 400 Bad Request', '{"id":1}', '01', 'SSH-2.0-x', '01/x/000:/1'])(
        'nothing of this: %s',
        text => expect(parseMessage(text)).toBeNull()
    );

    test('however the network cuts it', () => {
        const text = '01/1/000:/89\r\n\r\n01/!/000:TITLE_NAME:A\\:B:/00\n01/2/000:TIME:1:/00\r';
        const read = createReader();
        const one = [...text].flatMap(letter => read(Buffer.from(letter)));
        expect(one.map(message => message.name)).toEqual(['', 'TITLE_NAME', 'TIME']);
        expect(createReader()(Buffer.from(text))).toEqual(one);
        expect(() => createReader()(Buffer.alloc(20000, 'a'))).toThrow();
    });

    test('what is sent can not become a second command', () => {
        expect(escape('A:B/C\\D\r01/1/PLAY:é😀')).toBe('A\\:B\\/C\\\\D01\\/1\\/PLAY\\:\\d233');
        expect(checksum('01/!/000:DEVICE_POWER_STATE:0:0:/')).toBe('47');
    });
});

describe('a player', () => {
    let player, connection, told;
    const server = () => deviceServers({ players: { devices: [player.settings] } })[0];
    const session = () => connection.getSessions().sessions[0];
    const asked = name => player.asked.filter(one => one.startsWith(name)).length;
    const begin = async (given = {}, options = {}) => {
        player = await startFakeKaleidescape(given);
        connection = new KaleidescapeConnection({ server: server(), times: QUICK, ...options });
        told = [];
        connection.on('sessions', sessions => told.push(sessions));
        connection.start();
    };
    beforeEach(() => jest.clearAllMocks());
    afterEach(async () => {
        connection?.stop();
        await player?.stop();
        // Nothing in any of these tests may have operated the player
        expect(player.forbidden).toEqual([]);
        for (const method of ['info', 'warn', 'error', 'debug'])
            expect(JSON.stringify(logger[method].mock.calls)).not.toMatch(/Lantern|127\.0\.0\.1/);
    });

    test('tells everything about the film', async () => {
        await begin({ pieces: 7 });
        await until(session);
        expect(session()).toMatchObject({
            type: 'movie',
            title: FILMS.lantern.Title,
            year: 2019,
            genres: ['Mystery', 'Drama'],
            directors: ['Émile Example'],
            contentRating: 'PG-13',
            summary: 'A lamp: lost,\nfound \\ lost.',
            aspectRatio: '2.40',
            hasHDR: true,
            hasDolbyVision: false,
            duration: 6000000,
            state: 'playing',
            playerId: 'kaleidescape:one',
            serverName: 'Kaleidescape',
        });
        expect(session().viewOffset).toBeGreaterThanOrEqual(1800000);
        expect(session().posterUrl).toMatch(
            /^\/image\?server=now-playing-kaleidescape-one&path=\/playing\/[0-9a-f]+$/
        );
        const isThere = createPictureCheck({ players: { devices: [player.settings] } });
        expect(await isThere(session().posterUrl)).toBe(true);
        expect(player.covers).toEqual([expect.stringContaining('/panelcoverart/large/')]);
        // Dolby Vision is HDR too
        player.tell('CONTENT_COLOR', '05', '36', '24', '00', '00');
        await until(() => session()?.hasDolbyVision);
        expect(session().hasHDR).toBe(true);
    });

    test('the clock goes on without asking, and stops with the film', async () => {
        await begin();
        await until(session);
        const before = session().viewOffset;
        await wait(60);
        expect(session().viewOffset).toBeGreaterThan(before + 40);
        Object.assign(player, { mode: 1, position: 2000 });
        player.tellStatus();
        await until(() => session()?.state === 'paused');
        await wait(40);
        expect(session().viewOffset).toBe(2000000);
        // Never past the end
        Object.assign(player, { mode: 2, position: 6000 });
        player.tellStatus();
        await wait(40);
        expect(session().viewOffset).toBe(6000000);
    });

    test('tells at once when the film changes, and not every second', async () => {
        await begin();
        await until(session);
        told.length = 0;
        for (let i = 0; i < 10; i++) {
            player.tellStatus();
            await wait(5);
        }
        expect(told).toEqual([]);
        player.start('Nine Umbrellas', '26-0.0-S_c44f02');
        await until(() => session()?.title === 'Nine Umbrellas');
        expect(session()).toMatchObject({ year: 2021, state: 'playing' });
        // Going to another scene moves the line on the screens
        told.length = 0;
        player.position = 4000;
        player.tellStatus();
        await until(() => told.length);
        expect(told[0][0].viewOffset).toBeGreaterThanOrEqual(4000000);
        player.end();
        await until(() => !session());
        expect(told.at(-1)).toEqual([]);
    });

    test('what is highlighted counts only when it is the film that plays', async () => {
        await begin({ handle: '26-0.0-S_c44f02' });
        await until(session);
        expect(session()).toMatchObject({
            title: FILMS.lantern.Title,
            year: null,
            posterUrl: null,
            duration: 6000000,
        });
        // It is found as soon as someone comes past it
        player.handle = '26-0.0-S_c44f01';
        player.tell('HIGHLIGHTED_SELECTION', player.handle);
        await until(() => session()?.year === 2019);
        // And stays when they look at something else
        player.tell('HIGHLIGHTED_SELECTION', '26-0.0-S_c44f02');
        await wait(60);
        expect(session()).toMatchObject({ year: 2019, posterUrl: expect.any(String) });
    });

    test.each([
        ['nothing highlighted', ''],
        ['a handle that is gone', '26-0.0-S_gone'],
    ])('%s', async (_, handle) => {
        await begin({ handle });
        await until(session);
        expect(session()).toMatchObject({ title: FILMS.lantern.Title, year: null });
        expect(asked('GET_CONTENT_DETAILS')).toBe(handle ? 1 : 0);
    });

    test('a season is a series', async () => {
        const Title = 'Harbour Lights (Season 2)';
        await begin({ title: Title, handle: 'a', films: { a: { Title } } });
        await until(session);
        expect(session()).toMatchObject({
            type: 'episode',
            title: 'Harbour Lights',
            grandparentTitle: 'Harbour Lights',
            parentTitle: 'Season 2',
            parentIndex: 2,
        });
    });

    test.each([
        'http://127.0.0.1:4000/api/admin/config',
        'http://192.168.1.1/panelcoverart/../admin.jpg',
        'http://example.com/panelcoverart/a.jpg',
        'file:///etc/passwd',
        'nonsense',
    ])('no cover from %s', async address => {
        const film = {
            ...FILMS.lantern,
            covers: { Cover_URL: address, HiRes_cover_URL: address },
        };
        await begin({ films: { a: film }, handle: 'a' });
        await until(session);
        expect(session()).toMatchObject({ year: 2019, posterUrl: null });
    });

    test('standby is off, not a fault', async () => {
        await begin();
        await until(session);
        player.power(false);
        await until(() => !session());
        // It keeps asking whether it is there, and that wakes nothing
        await wait(400);
        expect(player.lines()).toBe(1);
        expect(asked('GET_TIME')).toBeGreaterThan(0);
        player.mode = 2;
        player.power(true);
        await until(session);
        expect(logger.info).not.toHaveBeenCalled();
    });

    test('a player that hangs up in standby, and one that comes on without telling', async () => {
        await begin({ hangsUpInStandby: true });
        await until(session);
        player.power(false);
        await until(() => !session());
        await until(() => player.lines() === 1);
        Object.assign(player, { isOn: true, mode: 2 });
        await until(session);
    });

    test('idle: it went to sleep by itself', async () => {
        await begin();
        await until(session);
        player.tell('SYSTEM_READINESS_STATE', '2');
        await until(() => !session());
        player.tell('SYSTEM_READINESS_STATE', '0');
        await until(session);
    });

    test('a short break does not take the film away, a long one does', async () => {
        await begin();
        await until(session);
        told.length = 0;
        player.hangUp();
        await wait(10);
        await until(() => player.lines() === 1);
        await wait(50);
        expect(told).toEqual([]);
        expect(session().title).toBe(FILMS.lantern.Title);

        player.refuses = true;
        player.hangUp();
        await until(() => !session());
        await wait(300);
        // Said once, and once that it is back
        expect(logger.info).toHaveBeenCalledTimes(1);
        player.refuses = false;
        await until(session);
        expect(logger.info).toHaveBeenCalledTimes(2);
    });

    test('a line that is dead without closing is noticed', async () => {
        await begin();
        await until(session);
        player.isDead = true;
        await until(() => !session());
        player.isDead = false;
        await until(session);
    });

    test('a player of long ago, that knows less', async () => {
        await begin({
            unknown: ['SET_SUPPORTED_PROTOCOL', 'GET_CONTENT_COLOR', 'GET_CONTENT_DETAILS'],
        });
        await until(session);
        expect(session()).toMatchObject({ title: FILMS.lantern.Title, hasHDR: false });
        expect(asked('GET_CONTENT_COLOR')).toBe(1);
    });

    test('no answer to one question is not the end of the line', async () => {
        await begin({ mute: ['GET_CONTENT_COLOR'] });
        await until(session);
        expect(session().year).toBe(2019);
        expect(player.lines()).toBe(1);
        expect(asked('GET_DEVICE_POWER_STATE')).toBe(1);
    });

    test('one that is still starting is asked again', async () => {
        await begin({ failing: { GET_PLAY_STATUS: '999' } });
        await until(() => asked('GET_PLAY_STATUS'));
        expect(session()).toBeUndefined();
        player.failing = {};
        await until(session);
    });

    test('one that talks all the time is asked for what it does not tell', async () => {
        await begin({ title: '', colour: '00' });
        const talk = setInterval(player.tellStatus, 20);
        try {
            await until(() => asked('GET_PLAYING_TITLE_NAME'));
            player.title = FILMS.lantern.Title;
            await until(session);
            player.colour = '03';
            await until(() => session()?.hasHDR);
        } finally {
            clearInterval(talk);
        }
    });

    test('after a restart everything is asked again', async () => {
        await begin();
        await until(session);
        const before = asked('SET_SUPPORTED_PROTOCOL');
        player.tellRaw('03/!/PLAYER_RESTART:/12\r\n');
        await until(() => asked('SET_SUPPORTED_PROTOCOL') > before);
        expect(session().title).toBe(FILMS.lantern.Title);
    });

    test('something else on that port, and lines that mean nothing', async () => {
        await begin();
        await until(session);
        player.tellRaw('HTTP/1.1 400 Bad Request\r\n\u0000\u0001\r\n::::\r\n??/?/004:/12\r\n');
        player.tell('SOMETHING_NEW', '1', '2');
        player.start('Nine Umbrellas', '');
        await until(() => session()?.title === 'Nine Umbrellas');
        expect(player.lines()).toBe(1);
        player.tellRaw('x'.repeat(20000));
        await until(() => asked('GET_DEVICE_POWER_STATE') === 2);
        await until(session);
    });

    test('the film that ends while its poster is looked for does not come back', async () => {
        let ready;
        await begin(
            {},
            { finish: sessions => new Promise(done => (ready = () => done(sessions))) }
        );
        await until(() => ready);
        player.end();
        await wait(80);
        ready();
        await wait(20);
        expect(session()).toBeUndefined();
    });

    test('without a poster there is nothing, until there is one', async () => {
        let has = false;
        await begin({}, { finish: async sessions => (has ? sessions : []) });
        await wait(100);
        expect(session()).toBeUndefined();
        has = true;
        await until(session);
    });

    test('stopped while a poster is looked for: it does not go on looking', async () => {
        let ready;
        const finish = jest.fn(() => new Promise(done => (ready = () => done([]))));
        await begin({}, { finish });
        await until(() => ready);
        connection.stop();
        ready();
        await wait(QUICK.silence * 2);
        expect(finish).toHaveBeenCalledTimes(1);
    });

    test('a pause: nothing is asked that keeps its screen saver away', async () => {
        await begin({ mode: 1 });
        await until(() => session()?.state === 'paused');
        const before = asked('GET_PLAY_STATUS');
        await until(() => asked('GET_TIME') > 1);
        expect(asked('GET_PLAY_STATUS')).toBe(before);
        player.mode = 2;
        player.tellStatus();
        await until(() => session()?.state === 'playing');
    });

    test('a line that is far too long is left out', () => {
        const start = Date.now();
        const text = `01/!/000:TITLE_NAME:${' '.repeat(60000)}:/00\r\n01/2/000:TIME:1:/00\r\n`;
        expect(createReader()(Buffer.from(text)).map(one => one.name)).toEqual(['TIME']);
        expect(Date.now() - start).toBeLessThan(1000);
    });

    test('stopped is stopped', async () => {
        await begin();
        await until(session);
        connection.stop();
        await wait(100);
        const before = player.asked.length;
        await wait(200);
        expect([player.lines(), player.asked.length]).toEqual([0, before]);
    });

    test('is taken for what it is when connecting', async () => {
        await begin();
        const check = () => testKaleidescape(server(), QUICK);
        expect(await check()).toEqual({ name: 'Film room', model: 'Strato', isOn: true });
        player.power(false);
        expect(await check()).toMatchObject({ isOn: false });
        Object.assign(player, { isOn: true, isServer: true });
        await expect(check()).rejects.toMatchObject({ isServer: true, model: 'Terra' });
        player.isDead = true;
        await expect(check()).rejects.toMatchObject({ status: 404 });
        await expect(
            testKaleidescape({ hostname: '127.0.0.1', port: 1 }, QUICK)
        ).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    });
});
