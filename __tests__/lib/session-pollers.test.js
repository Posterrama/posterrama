/** Kodi and Home Assistant next to Plex: what plays there, and what happens when one is off */
jest.mock('../../utils/logger', () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
}));
jest.mock('../../lib/seen-players', () => ({
    createSeenPlayers: () => {
        const noted = [];
        return { note: list => noted.push(...list), list: () => noted };
    },
}));
const logger = require('../../utils/logger');
const { startFakeKodi, startFakeHomeAssistant } = require('../../test-support/fakePlayers');
const { startFakeKaleidescape } = require('../../test-support/fakeKaleidescape');
const wsHub = require('../../utils/wsHub');
const { startSessionPollers } = require('../../lib/session-pollers');
const PlayerPoller = require('../../services/playerPoller');
const { createPictureCheck } = require('../../lib/picture-check');
const { playerServers } = require('../../lib/players');
const { readHomeAssistant } = require('../../services/homeAssistant');

const readSong = async home => {
    const entities = ['media_player.kitchen'];
    const [server] = playerServers({ players: { homeAssistant: { ...home.settings, entities } } });
    const { sessions } = await readHomeAssistant(server);
    return { posterUrl: sessions[0].otherPicture };
};

const films = [
    { type: 'movie', title: 'Nine Umbrellas', year: 2021, posterUrl: '/image?library' },
    { type: 'movie', title: 'The Paper Lantern', year: 2019, posterUrl: '/image?library' },
];
let stops;
const start = players => {
    const config = { mediaServers: [], players };
    startSessionPollers({
        config,
        getPlexClient: jest.fn(),
        getJellyfinClient: jest.fn(),
        getTitles: () => films,
    });
    stops.push(
        global.__posterramaPlayerSessions,
        global.__posterramaSessionsPoller,
        global.__posterramaJellyfinSessionsPoller
    );
    return config;
};
const until = async check => {
    for (let i = 0; i < 300 && !check(); i++) await new Promise(done => setTimeout(done, 20));
};
const playing = () => global.__posterramaPlayerSessions.getSessions().sessions;

beforeEach(() => (stops = []));
afterEach(async () => {
    for (const one of stops) await one.stop();
    delete process.env.KODI_PASSWORD;
    delete process.env.HOME_ASSISTANT_TOKEN;
});

test('both at once: Home Assistant with the poster of the library, Kodi with its own', async () => {
    const [kodi, home] = [await startFakeKodi(), await startFakeHomeAssistant()];
    process.env.KODI_PASSWORD = kodi.password;
    process.env.HOME_ASSISTANT_TOKEN = home.token;
    start({
        kodi: kodi.settings,
        homeAssistant: {
            ...home.settings,
            entities: ['media_player.film_room', 'media_player.kitchen', 'media_player.bedroom'],
        },
    });
    stops.push(kodi, home);
    await until(() => playing().length === 3);
    expect(
        playing().map(one => [one.title, one.posterUrl.replace(/playing\/.*/, 'playing')])
    ).toEqual([
        ['The Paper Lantern', '/image?server=now-playing-kodi&path=/playing'],
        ['Nine Umbrellas', '/image?library'],
        ['Slow Rain', '/image?server=now-playing-home-assistant&path=/playing'],
    ]);
    // Also the one that is off can be chosen by its name
    expect(global.__posterramaSeenPlayers.list().map(one => one.name)).toEqual(
        expect.arrayContaining(['Kodi', 'Film room', 'Kitchen', 'Bedroom'])
    );
    expect(JSON.stringify([playing(), logger.info.mock.calls])).not.toContain('made-up');
});

test('without a picture your own posters stay, and what is there is fetched once', async () => {
    const home = await startFakeHomeAssistant();
    process.env.HOME_ASSISTANT_TOKEN = home.token;
    const entities = ['media_player.film_room', 'media_player.kitchen'];
    home.hasPictures = false;
    const pictures = () => home.asked.filter(url => url.includes('media_player_proxy')).length;
    start({ homeAssistant: { ...home.settings, entities } });
    stops.push(home);
    await until(() => global.__posterramaPlayerSessions.getSessions().lastUpdate && pictures());
    await until(() => playing().length);
    expect(playing().map(one => one.title)).toEqual(['Nine Umbrellas']);
    expect(pictures()).toBe(1);

    home.hasPictures = true;
    const isThere = createPictureCheck({ players: { homeAssistant: { ...home.settings } } });
    const { posterUrl } = await readSong(home);
    expect([await isThere(posterUrl), await isThere(posterUrl)]).toEqual([true, true]);
    expect(pictures()).toBe(2);
    expect(await isThere('/image?server=now-playing-kodi&path=/playing/1')).toBe(false);
});

test('one that is off does not hold up the other', async () => {
    const [kodi, home] = [await startFakeKodi(), await startFakeHomeAssistant()];
    process.env.KODI_PASSWORD = kodi.password;
    process.env.HOME_ASSISTANT_TOKEN = home.token;
    await home.stop();
    start({
        kodi: kodi.settings,
        homeAssistant: { ...home.settings, entities: ['media_player.kitchen'] },
    });
    stops.push(kodi);
    await until(() => playing().length);
    expect(playing().map(one => one.title)).toEqual(['The Paper Lantern']);
});

test('several players of one kind, that come and go with the settings', async () => {
    const send = jest.spyOn(wsHub, 'broadcast').mockImplementation(() => {});
    const [one, two] = [
        await startFakeKaleidescape(),
        await startFakeKaleidescape({ title: 'Nine Umbrellas', handle: '26-0.0-S_c44f02' }),
    ];
    const devices = [
        { ...one.settings, name: 'Film room' },
        { ...two.settings, id: 'two', name: 'Bedroom' },
    ];
    const config = start({ devices });
    stops.push(one, two);
    await until(() => playing().length === 2);
    expect(playing().map(film => [film.playerId, film.playerTitle, film.title])).toEqual([
        ['kaleidescape:one', 'Film room', one.title],
        ['kaleidescape:two', 'Bedroom', 'Nine Umbrellas'],
    ]);
    // The displays do not wait for their next look
    await until(() => send.mock.calls.length);
    expect(send).toHaveBeenCalledWith({ kind: 'now-playing' });

    // One is taken away in the settings; the other keeps its line
    const before = two.asked.filter(name => name === 'GET_DEVICE_POWER_STATE').length;
    config.players = { devices: [{ ...devices[0], enabled: false }, devices[1]] };
    await until(() => playing().length === 1);
    expect(playing()[0].playerTitle).toBe('Bedroom');
    await until(() => !one.lines());
    expect(two.asked.filter(name => name === 'GET_DEVICE_POWER_STATE')).toHaveLength(before);
    config.players = undefined;
    await until(() => !playing().length);
    expect([...one.forbidden, ...two.forbidden]).toEqual([]);
    send.mockRestore();
}, 20000);

test('nothing connected: nothing is asked', async () => {
    start(undefined);
    await until(() => global.__posterramaPlayerSessions.getSessions().lastUpdate);
    expect(global.__posterramaPlayerSessions.getSessions()).toMatchObject({
        sessions: [],
        isActive: true,
    });
    expect(global.__posterramaSeenPlayers.list()).toEqual([]);
});

test('away: the film goes after three times, it asks less often and says so once', async () => {
    jest.useFakeTimers();
    logger.info.mockClear();
    let read = jest.fn(async () => [{ title: 'Film' }]);
    const poller = new PlayerPoller({ name: 'Kodi', getServer: () => ({}), read: () => read() });
    poller.start();
    await jest.advanceTimersByTimeAsync(0);
    read = jest.fn(async () => {
        throw new Error('away');
    });
    await jest.advanceTimersByTimeAsync(20000);
    expect(poller.getSessions().sessions).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(10000);
    expect(poller.getSessions().sessions).toEqual([]);
    read.mockClear();
    await jest.advanceTimersByTimeAsync(5 * 60000);
    expect(read).toHaveBeenCalledTimes(10);
    expect(logger.info).toHaveBeenCalledTimes(1);
    read = jest.fn(async () => [{ title: 'Film' }]);
    await jest.advanceTimersByTimeAsync(30000);
    expect(poller.getSessions().sessions).toHaveLength(1);
    expect(logger.info).toHaveBeenCalledTimes(2);
    poller.stop();
    jest.useRealTimers();
});
