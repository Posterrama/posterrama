/** The scenes of Home Assistant that film night turns on, against a small server like it */
const express = require('express');
const request = require('supertest');

const mockFile = { content: {} };
jest.mock('../../lib/config-helpers', () => ({
    ...jest.requireActual('../../lib/config-helpers'),
    readConfig: async () => JSON.parse(JSON.stringify(mockFile.content)),
    writeConfig: async (next, config) => {
        mockFile.content = JSON.parse(JSON.stringify(next));
        Object.assign(config, mockFile.content);
    },
}));
const logger = require('../../utils/logger');
const { filmNight } = require('../../lib/film-night-runner');
const { homeAssistantServer } = require('../../lib/players');
const { turnOnScene } = require('../../services/homeAssistant');
const { startFakeServer, listenToLog } = require('../../test-support/fakeServer');

const TOKEN = 'home-secret';
const NONE = { film: '', paused: '', end: '' };
let app;
let config;
let loggedIn;
let home;
let logged;

beforeEach(async () => {
    process.env.HOME_ASSISTANT_TOKEN = TOKEN;
    home = await startFakeServer(({ path }) =>
        path === '/api/states'
            ? [
                  200,
                  [
                      {
                          entity_id: 'scene.movie_time',
                          attributes: { friendly_name: 'Movie time' },
                      },
                      { entity_id: 'script.curtain', attributes: {} },
                      { entity_id: 'light.hall', attributes: { friendly_name: 'Hall' } },
                      { entity_id: 'scene.Strange/../x' },
                      { entity_id: 'media_player.tv' },
                  ],
              ]
            : [200, []]
    );
    mockFile.content = {
        players: { homeAssistant: { enabled: true, url: home.url, entities: [] } },
        filmNight: { screens: ['hall'] },
    };
    config = JSON.parse(JSON.stringify(mockFile.content));
    loggedIn = true;
    const deps = {
        config,
        isAuthenticated: (req, res, next) => (loggedIn ? next() : res.status(401).end()),
        asyncHandler: fn => (req, res, next) => fn(req, res, next).catch(next),
    };
    app = express();
    app.use(express.json());
    app.use(require('../../routes/film-night')(deps));
    app.use(require('../../routes/film-night-lights')(deps));
    logged = listenToLog(logger);
});
afterEach(async () => {
    const said = logged();
    jest.restoreAllMocks();
    filmNight().close();
    await home.stop();
    delete process.env.HOME_ASSISTANT_TOKEN;
    expect(said).not.toContain(TOKEN);
});

const get = () => request(app).get('/api/film-night/lights');
const put = lights => request(app).put('/api/film-night/lights').send(lights);

test('only for who is logged in', async () => {
    loggedIn = false;
    await get().expect(401);
    await put({ film: 'scene.movie_time' }).expect(401);
    expect(home.asked).toEqual([]);
    expect(mockFile.content.filmNight).toEqual({ screens: ['hall'] });
});

test('gives the scenes and scripts by name, and keeps what is chosen', async () => {
    const scenes = [
        { id: 'script.curtain', name: 'curtain' },
        { id: 'scene.movie_time', name: 'Movie time' },
    ];
    const first = await get().expect(200);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.text).not.toContain(TOKEN);
    expect(first.body).toEqual({ isSet: true, scenes, chosen: NONE });

    await put({ film: 'scene.movie_time' }).expect(200);
    const chosen = { film: 'scene.movie_time', paused: '', end: 'script.curtain' };
    expect((await put({ end: 'script.curtain' }).expect(200)).body).toEqual({
        isSet: true,
        scenes,
        chosen,
    });
    expect((await get()).body.chosen).toEqual(chosen);
    // Next to the other settings, as film night keeps them
    expect(mockFile.content.filmNight).toEqual({
        screens: ['hall'],
        lights: { film: 'scene.movie_time', end: 'script.curtain' },
    });
    expect((await put({ film: '' })).body.chosen.film).toBe('');
});

test('refuses everything else', async () => {
    for (const wrong of [
        { film: 'light.hall' },
        { film: 'scene.a/../../x' },
        { film: null },
        { other: 'scene.a' },
        { constructor: '' },
        [],
    ]) {
        const { body } = await put(wrong).expect(400);
        expect(body).toEqual({
            error: 'Choose a scene or a script of Home Assistant',
            field: 'lights',
        });
    }
    expect(mockFile.content.filmNight).toEqual({ screens: ['hall'] });
});

test('Home Assistant is not connected', async () => {
    config.players.homeAssistant.enabled = false;
    expect((await get().expect(200)).body).toEqual({ isSet: false, scenes: [], chosen: NONE });
    expect(home.asked).toEqual([]);
});

test('Home Assistant does not answer: a sentence, and nothing is stored', async () => {
    home.answer = () => [401, ''];
    expect((await get().expect(502)).body.error).toMatch(/does not accept the token/);
    await home.stop();
    expect((await get().expect(502)).body.error).toMatch(/^Nothing answers at 127/);
    await put({ film: 'scene.movie_time' }).expect(502);
    expect(mockFile.content.filmNight).toEqual({ screens: ['hall'] });
});

test('turns on a scene or a script, and nothing else', async () => {
    const server = homeAssistantServer(config);
    await turnOnScene(server, 'scene.movie_time');
    await turnOnScene(server, 'script.curtain');
    expect(home.asked.map(({ method, path, body }) => [method, path, body])).toEqual([
        ['POST', '/api/services/scene/turn_on', { entity_id: 'scene.movie_time' }],
        ['POST', '/api/services/script/turn_on', { entity_id: 'script.curtain' }],
    ]);
    expect(home.asked[0].headers.authorization).toBe(`Bearer ${TOKEN}`);
    await expect(turnOnScene(server, 'lock.front_door')).rejects.toThrow('Not a scene');
    expect(home.asked).toHaveLength(2);
    home.answer = () => [400, ''];
    await expect(turnOnScene(server, 'scene.gone')).rejects.toThrow('status 400');
});
