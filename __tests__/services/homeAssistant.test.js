/** Home Assistant: any media player it knows, without its token or that of a picture */
const { startFakeHomeAssistant, state } = require('../../test-support/fakePlayers');
const { playerServers } = require('../../lib/players');
const { readHomeAssistant, listHomeAssistantPlayers } = require('../../services/homeAssistant');
const { buildServerImageRequest, fetchImage } = require('../../routes/helpers/image-origin');

let home;
const server = (...names) =>
    playerServers({
        players: {
            homeAssistant: { ...home.settings, entities: names.map(id => `media_player.${id}`) },
        },
    })[0];
const read = async (...names) => (await readHomeAssistant(server(...names))).sessions;
const only = async (value, attributes) => {
    home.states = [state('tv', 'TV', value, attributes)];
    return (await read('tv'))[0];
};
const pictureOf = session =>
    buildServerImageRequest(
        server(),
        new URL(session.otherPicture, 'http://screen').searchParams.get('path')
    );

beforeEach(async () => {
    home = await startFakeHomeAssistant();
    process.env.HOME_ASSISTANT_TOKEN = home.token;
});
afterEach(async () => {
    delete process.env.HOME_ASSISTANT_TOKEN;
    await home.stop();
});

test('lists every media player by name, and nothing else', async () => {
    expect(await listHomeAssistantPlayers(server())).toEqual([
        { id: 'media_player.bedroom', name: 'Bedroom' },
        { id: 'media_player.film_room', name: 'Film room' },
        { id: 'media_player.kitchen', name: 'Kitchen' },
    ]);
});

test('asks only the chosen players; one that is off or gone plays nothing', async () => {
    const { sessions, players } = await readHomeAssistant(server('film_room', 'bedroom', 'gone'));
    expect(home.asked.sort()).toEqual([
        '/api/states/media_player.bedroom',
        '/api/states/media_player.film_room',
        '/api/states/media_player.gone',
    ]);
    expect(players.map(one => one.name)).toEqual(['Film room', 'Bedroom']);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
        type: 'movie',
        title: 'Nine Umbrellas',
        year: 2021,
        state: 'playing',
        duration: 6000 * 1000,
        playerId: 'homeassistant:media_player.film_room',
        playerTitle: 'Film room',
        _source: 'homeassistant',
    });
});

test('the position goes on while it plays, and stands still when paused', async () => {
    const about = {
        media_title: 'Nine Umbrellas',
        media_duration: 6000,
        media_position: 1200,
        media_position_updated_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    };
    const { viewOffset } = await only('playing', about);
    expect(viewOffset / 1000).toBeGreaterThan(1795);
    expect(viewOffset / 1000).toBeLessThan(1805);
    expect(await only('paused', about)).toMatchObject({ state: 'paused', viewOffset: 1200000 });
    // Never past the end
    expect((await only('playing', { ...about, media_duration: 1500 })).viewOffset).toBe(1500000);
});

test('knows an episode and a song from a film', async () => {
    expect(
        await only('playing', {
            media_content_type: 'tvshow',
            media_title: 'Low Tide',
            media_series_title: 'Harbour Lights',
            media_season: '2',
            media_episode: '4',
        })
    ).toMatchObject({
        type: 'episode',
        title: 'Low Tide',
        grandparentTitle: 'Harbour Lights',
        parentTitle: 'Season 2',
        index: 4,
    });
    home.states = undefined;
    await home.stop();
    home = await startFakeHomeAssistant();
    expect((await read('kitchen'))[0]).toMatchObject({
        type: 'track',
        title: 'Slow Rain',
        grandparentTitle: 'The Paper Boats',
        parentTitle: 'Harbour',
    });
});

test('on without a title is nothing to show', async () => {
    expect(await only('playing', {})).toBeUndefined();
    expect(await only('idle', { media_title: 'Nine Umbrellas' })).toBeUndefined();
});

test('the picture comes through our own route, with the token in a header only', async () => {
    const [session] = await read('kitchen');
    expect(JSON.stringify(session)).not.toMatch(/made-up|token/);
    const request = pictureOf(session);
    expect(request.url).toMatch(
        /\/api\/media_player_proxy\/media_player\.kitchen\?cache=kitchen1$/
    );
    expect(request.headers).toEqual({ Authorization: `Bearer ${home.token}` });
    expect((await fetchImage(request, { servers: [], timeoutMs: 3000 })).contentType).toBe(
        'image/jpeg'
    );
    for (const path of ['/api/states', '/api/media_player_proxy/media_player.kitchen'])
        expect(() => buildServerImageRequest(server(), path)).toThrow(
            expect.objectContaining({ reason: 'blocked' })
        );
});

test('a picture from the internet is asked from Home Assistant as well', async () => {
    const session = await only('playing', { media_title: 'Nine Umbrellas' });
    home.states[0].attributes.entity_picture = 'https://covers.example/a.jpg?key=private';
    const [other] = await read('tv');
    expect(pictureOf(other).url).toContain('/api/media_player_proxy/media_player.tv?cache=');
    expect(pictureOf(other).url).not.toContain('private');
    expect(other.otherPicture).not.toBe(session.otherPicture);
    // A picture of the player itself says nothing about the film
    home.states[0].attributes.entity_picture = '/local/my-tv.png';
    expect((await read('tv'))[0].otherPicture).toBeNull();
});

test('without a token there is nothing to ask', () => {
    delete process.env.HOME_ASSISTANT_TOKEN;
    expect(server('kitchen')).toBeUndefined();
});
