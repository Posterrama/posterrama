/**
 * The vote that is opened from the app on the phone: who may open it, what a guest can do with the
 * code, and what a guest cannot get to know.
 */
const express = require('express');
const request = require('supertest');
const createRouter = require('../../routes/ballot');
const { createBallot } = require('../../lib/ballot');

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64');
const FILMS = [
    { title: 'Orbit <Nine>', about: '2024 · 1 h 58', key: 'plex-Home-101', picture: JPEG },
    { title: 'Night Bus' },
    { title: 'Fathom' },
];
const voter = n => `phone-of-guest-${n}`;

let app;
let loggedIn;
let now;
let kept;
beforeEach(() => {
    loggedIn = true;
    now = Date.now();
    kept = { remember: false, films: [] };
    app = express();
    app.use(express.json({ limit: '10mb' }));
    app.use(
        createRouter({
            isAuthenticated: (req, res, next) =>
                loggedIn ? next() : res.status(401).json({ error: 'Log in' }),
            ballot: createBallot({ clock: () => now }),
            watched: { status: () => kept, remember: isOn => (kept.remember = isOn) },
        })
    );
});
const open = async (films = FILMS) =>
    (await request(app).post('/api/ballot').send({ films }).expect(200)).body.ballot;
const cast = (path, id, picks, name = '') =>
    request(app).post(`${path}/vote`).send({ id, name, picks });

test('only who is logged in opens, sees, decides and ends a vote', async () => {
    loggedIn = false;
    await request(app).get('/api/ballot').expect(401);
    await request(app).post('/api/ballot').send({ films: FILMS }).expect(401);
    await request(app).post('/api/ballot/winner').expect(401);
    await request(app).delete('/api/ballot').expect(401);
    await request(app).get('/api/watched').expect(401);
    await request(app).put('/api/watched').send({ remember: true }).expect(401);
});

test('a guest votes with the code, changes the vote, and hears the winner after the host', async () => {
    const { path, code } = await open();
    loggedIn = false;
    expect(code).toMatch(/^[a-z2-9]{8}$/);
    const page = await request(app).get(path).expect(200);
    expect(page.text).toContain('Orbit &#60;Nine&#62;');
    expect(page.text).not.toContain('plex-Home-101');
    expect(page.headers['content-security-policy']).toContain("default-src 'none'");
    const picture = await request(app).get(`${path}/poster/0`).expect(200);
    expect(picture.headers['content-type']).toBe('image/jpeg');
    await request(app).get(`${path}/poster/1`).expect(404);
    await request(app).get(`${path}/font`).expect(200);

    await cast(path, voter(1), [1, 2], '  Noor\n').expect(200);
    await cast(path, voter(2), [2]).expect(200);
    await cast(path, voter(1), [2], 'Noor').expect(200);
    expect((await request(app).get(`${path}/state`)).body).toEqual({ voters: 2, winner: null });

    loggedIn = true;
    const chosen = (await request(app).post('/api/ballot/winner').expect(200)).body.ballot;
    expect(chosen).toMatchObject({ winner: 2, isKnown: false });
    expect(chosen.voters[0]).toEqual({ id: voter(1), name: 'Noor', picks: [2] });
    expect((await request(app).get(`${path}/state`)).body.winner).toBeNull();
    await cast(path, voter(3), [0]).expect(400);
    await request(app).post('/api/ballot/winner').send({ known: true }).expect(200);
    expect((await request(app).get(`${path}/state`)).body.winner).toBe(2);
});

test('luck decides between equals, once', async () => {
    const { path } = await open();
    await cast(path, voter(1), [0]);
    await cast(path, voter(2), [1]);
    const pick = async () => (await request(app).post('/api/ballot/winner')).body.ballot.winner;
    const first = await pick();
    expect([0, 1]).toContain(first);
    for (let i = 0; i < 5; i++) expect(await pick()).toBe(first);
});

test('another code, an old vote and an ended vote are not there', async () => {
    const { path } = await open();
    await request(app).get('/ballot/aaaaaaaa').expect(404);
    await cast('/ballot/aaaaaaaa', voter(1), [0]).expect(404);
    const second = await open();
    await request(app).get(path).expect(404);
    now += 13 * 60 * 60 * 1000;
    await request(app).get(second.path).expect(404);
    const third = await open();
    await request(app).delete('/api/ballot').expect(200);
    await request(app).get(third.path).expect(404);
    expect((await request(app).get('/api/ballot')).body).toEqual({ ballot: null });
    await request(app).post('/api/ballot/winner').expect(400);
});

test('refuses what is not a vote, and more than sixty phones', async () => {
    const { path } = await open();
    await request(app).post('/api/ballot/winner').expect(400);
    for (const wrong of [
        {},
        { id: 'short', picks: [0] },
        { id: '<b>not an id</b>', picks: [0] },
        { id: voter(1), picks: 'all' },
        { id: voter(1), picks: [9, -1, '0'] },
    ])
        await request(app).post(`${path}/vote`).send(wrong).expect(400);
    for (let i = 0; i < 60; i++) await cast(path, voter(i), [0]).expect(200);
    await cast(path, voter(60), [0]).expect(400);
    await cast(path, voter(5), [1]).expect(200);
    expect((await request(app).get(`${path}/state`)).body.voters).toBe(60);
});

test('refuses films that are not right', async () => {
    for (const films of [
        undefined,
        [FILMS[0]],
        Array(9).fill(FILMS[1]),
        [FILMS[0], { title: ' ' }],
        [FILMS[0], { title: 'A page', picture: Buffer.from('<svg>').toString('base64') }],
        [FILMS[0], { title: 'Huge', picture: '/9j/'.repeat(400000) }],
    ])
        await request(app).post('/api/ballot').send({ films }).expect(400);
});

test('remembering what was watched is a choice', async () => {
    await request(app).put('/api/watched').send({ remember: 'yes' }).expect(400);
    const answer = await request(app).put('/api/watched').send({ remember: true }).expect(200);
    expect(answer.body).toEqual({ remember: true, films: [] });
});
