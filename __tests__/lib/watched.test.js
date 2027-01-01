/**
 * Which films were watched to the end: only when somebody asked for it, and without who it was.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createWatched } = require('../../lib/watched');

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const film = (at, more = {}) => ({
    type: 'movie',
    ratingKey: '7',
    title: 'Orbit Nine',
    year: 2024,
    genres: ['Drama', 'War'],
    duration: 100 * MINUTE,
    viewOffset: at * MINUTE,
    username: 'ada',
    playerTitle: 'Den',
    playerId: 'plex:1',
    ...more,
});

let folder;
let now;
let watched;
const make = () => createWatched({ file: path.join(folder, 'watched.json'), clock: () => now });
beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'watched-'));
    now = Date.now();
    watched = make();
});
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));
const play = (at, more) => {
    watched.look('plex', [film(at, more)]);
    watched.look('plex', []);
};

test('nothing is kept until somebody asks for it', () => {
    play(97);
    expect(watched.status()).toEqual({ remember: false, films: [] });
    expect(fs.readdirSync(folder)).toEqual([]);
});

test('keeps a film that was watched to the end, and not by whom', () => {
    watched.remember(true);
    watched.look('plex', [film(50)]);
    watched.look('jellyfin', []);
    watched.look('plex', [film(95)]);
    expect(watched.status().films).toEqual([]);
    watched.look('plex', []);
    const { films } = make().status();
    expect(films).toEqual([
        {
            source: 'plex',
            ratingKey: '7',
            title: 'Orbit Nine',
            year: 2024,
            minutes: 100,
            genre: 'Drama',
            endedAt: now,
        },
    ]);
    expect(fs.readFileSync(path.join(folder, 'watched.json'), 'utf8')).not.toMatch(/ada|Den/);
});

test('half a film, an episode and a trailer do not count', () => {
    watched.remember(true);
    play(60);
    play(97, { type: 'episode' });
    play(1.95, { duration: 2 * MINUTE });
    play(97, { title: '' });
    expect(watched.status().films).toEqual([]);
});

test('the last scene again is the same evening, a week later is not', () => {
    watched.remember(true);
    play(95);
    now += 20 * MINUTE;
    play(99);
    expect(watched.status().films).toHaveLength(1);
    now += 7 * DAY;
    play(99);
    expect(watched.status().films).toHaveLength(2);
    now += 25 * DAY;
    expect(watched.status().films).toHaveLength(1);
});

test('off also forgets, and a damaged file is no yes', () => {
    watched.remember(true);
    play(95);
    watched.remember(false);
    expect(make().status()).toEqual({ remember: false, films: [] });
    fs.writeFileSync(path.join(folder, 'watched.json'), '{"remember":true,"films":[null,{"t');
    expect(make().status()).toEqual({ remember: false, films: [] });
});

test('a long video of a channel is no film', () => {
    watched.remember(true);
    play(97, { isElsewhere: true });
    expect(watched.status().films).toEqual([]);
});
