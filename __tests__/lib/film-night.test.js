/**
 * An evening of film night, with a clock that we turn ourselves. The runner and the calculations
 * are the real ones; only the media server, the storage and the screens are made up.
 */
const { createFilmNight, FilmNightError, playingNow } = require('../../lib/film-night-runner');
const { settingsOf, timesOf, startAt, problemIn, DEFAULTS } = require('../../lib/film-night');
const schema = require('../../config.schema.json');
const example = require('../../config.example.json');

const MINUTE = 60000;
const ZONE = 'Europe/Amsterdam';
const FILM = { key: 'plex-Den-7', title: 'A Lighthouse for Two', year: 2019 };
const at = text => new Date(text).getTime();

let config;
let clock;
let playing;
let titles;
let told;
let commands;
let lit;
let turnOn;
let night;

const open = () => {
    night?.close();
    night = createFilmNight({
        config,
        // As the server does: through JSON, and without a key for no evening
        save: async part => {
            const { evening, ...rest } = { ...config.filmNight, ...part };
            config.filmNight = JSON.parse(JSON.stringify({ ...rest, ...(evening && { evening }) }));
        },
        getSessions: () => playing,
        getTitles: () => titles,
        wsHub: {
            isConnected: id => id !== 'attic',
            sendToDevice: (id, message) => told.push([id, message.kind]),
            sendCommand: (id, command) => commands.push([id, command.type]),
        },
        forgetAnswers: () => {},
        turnOn: id => turnOn(id),
        clock: () => clock,
    });
    night.resume();
    return night;
};
const plays = (more = {}) => [
    {
        ratingKey: '7',
        type: 'movie',
        title: FILM.title,
        year: 2019,
        username: 'ada',
        playerState: 'playing',
        duration: 100 * MINUTE,
        viewOffset: 0,
        ...more,
    },
];
/** The step at this time of the evening, local time in winter */
const stepAt = time => {
    clock = at(time.length > 5 ? time : `2026-01-16T${time}:00+01:00`);
    night.look();
    return night.status().evening?.step ?? null;
};
const own = {
    cinemaMode: false,
    wallartMode: { enabled: true, density: 'high' },
    displaySchedule: {
        enabled: true,
        on: '08:00',
        off: '19:00',
        days: { sat: { allDayOff: true } },
    },
    cinema: { header: { text: 'Hello' }, rotationIntervalMinutes: 3 },
};
const shown = (id = 'hall') => night.settingsFor({ id }, own);

beforeEach(async () => {
    jest.useFakeTimers();
    clock = at('2026-01-16T12:00:00+01:00');
    playing = [];
    titles = [{ title: 'Seven Quiet Trains' }, { title: 'The Paper Moon Hotel', comingSoon: true }];
    told = [];
    commands = [];
    lit = [];
    turnOn = async id => void lit.push(id);
    config = {
        mediaServers: [{ type: 'plex', enabled: true }],
        comingSoon: {
            enabled: true,
            sources: [{ type: 'radarr', enabled: true, url: 'http://a', apiKey: 'k' }],
        },
        filmNight: { screens: ['hall', 'attic'] },
    };
    open();
});
afterEach(() => {
    night.close();
    jest.useRealTimers();
});

const plan = (more = {}) => night.start({ time: '20:30', zone: ZONE, film: FILM, ...more });

describe('the evening in order', () => {
    test('a whole evening, over midnight, with an intermission', async () => {
        await plan();
        expect(stepAt('19:59')).toBe('own');
        expect(stepAt('20:00')).toBe('coming');
        expect(stepAt('20:20')).toBe('before');
        // Late: the poster stays until it plays
        expect(stepAt('20:44')).toBe('before');
        playing = plays();
        expect(stepAt('20:45')).toBe('film');
        playing = plays({ playerState: 'paused' });
        expect(stepAt('21:30')).toBe('paused');
        playing = plays();
        expect(stepAt('21:40')).toBe('film');
        playing = [];
        expect(stepAt('22:30')).toBe('after');
        expect(stepAt('2026-01-17T00:29:00+01:00')).toBe('after');
        expect(stepAt('2026-01-17T00:30:00+01:00')).toBe('night');
        expect(stepAt('2026-01-17T07:59:00+01:00')).toBe('night');
        expect(stepAt('2026-01-17T08:00:00+01:00')).toBe(null);
        expect(night.status().ended.reason).toBe('over');
        expect(config.filmNight.evening).toBeUndefined();
    });

    test('the film goes before the clock at night, and other films still follow', async () => {
        await plan();
        playing = plays();
        stepAt('22:50');
        expect(stepAt('2026-01-17T00:45:00+01:00')).toBe('film');
        playing = [];
        expect(stepAt('2026-01-17T00:50:00+01:00')).toBe('after');
        expect(stepAt('2026-01-17T01:04:00+01:00')).toBe('after');
        expect(stepAt('2026-01-17T01:05:00+01:00')).toBe('night');
    });

    test('a film that starts early is on at once', async () => {
        await plan();
        playing = plays();
        expect(stepAt('19:30')).toBe('film');
    });

    test('stopped after a few minutes is not seen; stopped later is', async () => {
        await plan();
        playing = plays();
        stepAt('20:30');
        playing = [];
        expect(stepAt('20:35')).toBe('before');
        playing = plays();
        stepAt('20:36');
        playing = [];
        expect(stepAt('20:50')).toBe('after');
    });

    describe('a film that is ready on pause', () => {
        beforeEach(async () => {
            await plan();
            playing = plays({ playerState: 'paused' });
        });

        test('is no intermission, also when the guests are late', async () => {
            expect(stepAt('20:10')).toBe('coming');
            expect(stepAt('20:20')).toBe('before');
            const { steps } = night.status().evening;
            expect(steps.find(one => one.id === 'film').at).toBe(at('2026-01-16T20:30:00+01:00'));
            open(); // The server starts again
            expect(stepAt('20:30')).toBe('before');
            expect(stepAt('20:44')).toBe('before');
            playing = plays();
            expect(stepAt('20:45')).toBe('film');
            playing = plays({ playerState: 'paused' });
            expect(stepAt('20:46')).toBe('paused');
        });

        test('after it played, a pause before the start is one', async () => {
            stepAt('20:20');
            playing = plays();
            expect(stepAt('20:22')).toBe('film');
            playing = plays({ playerState: 'paused' });
            expect(stepAt('20:23')).toBe('paused');
            open();
            expect(stepAt('20:24')).toBe('paused');
        });

        test('is not seen when it goes away, and begins when it plays', async () => {
            stepAt('20:00');
            playing = [];
            expect(stepAt('20:20')).toBe('before');
            playing = plays({ playerState: 'paused' });
            stepAt('20:21');
            playing = plays();
            stepAt('20:32');
            playing = [];
            // Two minutes of film, not thirteen
            expect(stepAt('20:34')).toBe('before');
        });
    });

    test('two films after each other', async () => {
        await plan();
        playing = plays();
        stepAt('20:30');
        playing = [];
        expect(stepAt('22:00')).toBe('after');
        playing = plays({ ratingKey: '9', title: 'Seven Quiet Trains', year: 2021 });
        expect(stepAt('22:15')).toBe('film');
        expect(shown().cinema.nowPlaying.only).toBe('9');
        playing = [];
        expect(stepAt('23:50')).toBe('after');
    });

    test('forgotten on pause at night: the night begins', async () => {
        await plan();
        playing = plays({ playerState: 'paused' });
        expect(stepAt('23:45')).toBe('paused');
        expect(stepAt('2026-01-17T00:40:00+01:00')).toBe('paused');
        expect(stepAt('2026-01-17T00:45:00+01:00')).toBe('night');
    });

    test('what somebody else plays does not count', async () => {
        await plan();
        playing = plays({ ratingKey: '9', title: 'Seven Quiet Trains', year: 2021 });
        // Before the start it is not the film of tonight
        expect(stepAt('20:10')).toBe('coming');
        await night.change({ viewer: 'bo' });
        expect(stepAt('20:40')).toBe('before');
        await night.change({ viewer: 'ada' });
        expect(stepAt('20:41')).toBe('film');
        // Music never does
        playing = plays({ type: 'track' });
        expect(stepAt('20:42')).toBe('before');
    });

    test('the chosen film is recognised on another server too', async () => {
        await plan();
        playing = [
            ...plays({ ratingKey: '3', title: 'Seven Quiet Trains', year: 2021 }),
            ...plays({
                ratingKey: 'f00',
                title: 'A lighthouse for two',
                state: 'paused',
                playerState: undefined,
            }),
        ];
        expect(stepAt('20:40')).toBe('paused');
        expect(night.status().evening.playing.title).toBe('A lighthouse for two');
    });

    test('an evening that starts now', async () => {
        await night.start({ now: true, zone: ZONE, film: FILM });
        expect(night.status().evening.step).toBe('before');
        expect(night.status().evening.startsAt).toBe(clock + 10 * MINUTE);
        // Nothing seems to have happened before somebody pressed the button
        const [coming, before] = night.status().evening.steps;
        expect([coming.at, before.at]).toEqual([null, clock]);
    });
});

describe('what is not possible is skipped and told', () => {
    const skipped = () =>
        Object.fromEntries(night.status().evening.steps.map(one => [one.id, one.skipped]));

    test('without Radarr or Sonarr, and without a film', async () => {
        config.comingSoon.sources = [];
        await plan({ film: null });
        expect(stepAt('20:25')).toBe('own');
        expect(skipped()).toMatchObject({ coming: 'no-calendar', before: 'no-film' });
        expect(skipped().film).toBeUndefined();
    });

    test('a trailer is offered when a title has one, also while the playlist is made', () => {
        const offers = list => {
            titles = list;
            return night.status().possible.trailer;
        };
        const [title] = titles;
        expect(offers(null)).toBe(true);
        expect(offers([title])).toBe(false);
        expect(offers([title, { ...title, trailerUrl: '/trailer?key=plex-Den-7' }])).toBe(true);
        expect(offers([{ ...title, youtubeTrailerId: 'madeUpFilm1' }])).toBe(true);
    });

    test('nothing that is coming; a playlist that is not there yet says nothing', async () => {
        titles = null;
        await plan();
        expect(skipped().coming).toBeUndefined();
        titles = [{ title: 'Seven Quiet Trains' }];
        expect(skipped().coming).toBe('no-titles');
    });

    test('without a media server that says what is playing the clock goes on', async () => {
        config.mediaServers = [];
        await plan();
        expect(stepAt('20:29')).toBe('before');
        expect(stepAt('20:30')).toBe('after');
        expect(skipped()).toMatchObject({ film: 'no-playback', paused: 'no-playback' });
    });

    test('steps that somebody turned off', async () => {
        await night.change({
            coming: false,
            before: false,
            paused: false,
            after: false,
            night: 'own',
        });
        await plan();
        expect(stepAt('20:25')).toBe('own');
        playing = plays({ playerState: 'paused' });
        expect(stepAt('20:31')).toBe('film');
        playing = [];
        expect(stepAt('22:00')).toBe('own');
        expect(shown()).toBe(own);
        expect(stepAt('2026-01-17T00:30:00+01:00')).toBe(null);
    });
});

describe('the times', () => {
    const times = (time, now, settings = {}) => {
        const startsAt = startAt(time, ZONE, at(now));
        const all = timesOf({ ...DEFAULTS, ...settings }, { startsAt, zone: ZONE });
        return Object.fromEntries(
            Object.entries(all).map(([key, value]) => [key, new Date(value).toISOString()])
        );
    };

    test('a time that has just been is today, one that is long ago is tomorrow', () => {
        const start = now => new Date(startAt('20:30', ZONE, at(now))).toISOString();
        expect(start('2026-01-16T12:00:00+01:00')).toBe('2026-01-16T19:30:00.000Z');
        expect(start('2026-01-16T22:00:00+01:00')).toBe('2026-01-16T19:30:00.000Z');
        expect(start('2026-01-16T23:45:00+01:00')).toBe('2026-01-17T19:30:00.000Z');
        // Past midnight, half an hour after a film at 23:45 should have started
        const late = startAt('23:45', ZONE, at('2026-01-17T00:15:00+01:00'));
        expect(new Date(late).toISOString()).toBe('2026-01-16T22:45:00.000Z');
    });

    test('the clock goes forward in the night of the evening', () => {
        expect(times('20:30', '2026-03-28T12:00:00+01:00')).toEqual({
            comingAt: '2026-03-28T19:00:00.000Z',
            beforeAt: '2026-03-28T19:20:00.000Z',
            startsAt: '2026-03-28T19:30:00.000Z',
            nightAt: '2026-03-28T23:30:00.000Z',
            endsAt: '2026-03-29T06:00:00.000Z', // 08:00 in summer time
        });
    });

    test('the clock goes back: 02:30 comes twice, the first one counts', () => {
        const { nightAt, endsAt } = times('20:30', '2026-10-24T12:00:00+02:00', {
            nightAt: '02:30',
        });
        expect(nightAt).toBe('2026-10-25T00:30:00.000Z');
        expect(endsAt).toBe('2026-10-25T07:00:00.000Z');
    });

    test('a film after the time of the night still gets an evening', () => {
        const { startsAt, nightAt } = times('01:00', '2026-01-16T23:30:00+01:00');
        expect(at(nightAt) - at(startsAt)).toBe(180 * MINUTE);
    });
});

describe('what the screens show', () => {
    test('nothing changes for other screens, before the evening, and without one', async () => {
        const before = JSON.stringify(own);
        expect(shown()).toBe(own);
        await plan();
        expect(shown()).toBe(own);
        stepAt('20:20');
        expect(night.settingsFor({ id: 'kitchen' }, own)).toBe(own);
        expect(night.settingsFor(null, own)).toBe(own);
        expect(shown()).not.toBe(own);
        await night.stop();
        expect(shown()).toBe(own);
        expect(JSON.stringify(own)).toBe(before);
    });

    test('each step over the settings of the screen', async () => {
        await plan();
        stepAt('20:00');
        expect(shown()).toMatchObject({
            mode: 'cinema',
            cinemaMode: true,
            wallartMode: { enabled: false, density: 'high' },
            // Off hours or not: it is evening at the cinema
            displaySchedule: { enabled: false },
            cinema: { titles: 'coming', pinnedMediaKey: null },
        });
        stepAt('20:20');
        expect(shown().cinema).toMatchObject({
            pinnedMediaKey: FILM.key,
            header: { enabled: true, text: 'Tonight' },
            promotional: { trailer: { enabled: true } },
            nowPlaying: { enabled: false },
        });
        playing = plays();
        stepAt('20:30');
        expect(shown().cinema).toMatchObject({
            pinnedMediaKey: null,
            header: { text: 'Now Showing' },
            nowPlaying: { enabled: true, only: '7', intermission: true },
        });
        expect(night.needsSessions()).toBe(true);
        playing = [];
        stepAt('22:30');
        expect(night.needsSessions()).toBe(false);
        expect(shown().cinema).toMatchObject({
            titles: 'library',
            rotationIntervalMinutes: 3,
            header: { text: 'From Our Collection' },
        });
        stepAt('2026-01-17T00:30:00+01:00');
        expect(shown()).toMatchObject({
            displaySchedule: { enabled: true, on: '08:00', off: '00:30', days: {} },
            clockTimezone: ZONE,
        });
        await night.change({ night: 'dim' });
        expect(shown().displaySchedule).toEqual({ enabled: false });
        expect(shown().cinema.globalEffects.brightness).toBeLessThan(50);
    });

    test('every step has the same settings, so nothing stays behind from the one before', async () => {
        const keysOf = (value, path = '') =>
            value && typeof value === 'object'
                ? Object.keys(value).flatMap(key => keysOf(value[key], `${path}.${key}`))
                : [path];
        await night.change({ night: 'dim' });
        await plan();
        const seen = [];
        for (const [time, film] of [
            ['20:00', []],
            ['20:20', []],
            ['20:30', plays()],
            ['20:40', plays({ playerState: 'paused' })],
            ['22:30', []],
            ['2026-01-17T01:00:00+01:00', []],
        ]) {
            playing = film;
            stepAt(time);
            seen.push(keysOf(shown()).sort().join());
        }
        expect(new Set(seen).size).toBe(1);
    });

    test('screens hear about a step once; one that was turned off comes on at the first', async () => {
        await plan();
        expect(told).toEqual([]);
        stepAt('20:00');
        stepAt('20:01');
        expect(commands).toEqual([['hall', 'power.on']]);
        expect(told).toEqual([['hall', 'config-updated']]);
        stepAt('20:20');
        expect(commands).toHaveLength(1);
        await night.stop();
        expect(told).toHaveLength(3);
    });
});

describe('the sign at the door', () => {
    const sign = {
        cinemaMode: true,
        cinema: { design: 'door', door: { name: 'The Rialto' }, header: { text: 'Hello' } },
    };
    const door = (id = 'door') => night.settingsFor({ id }, sign);

    test('is enough for an evening when it is the only screen', async () => {
        await night.change({ screens: [] });
        expect(night.status().hasDoor).toBe(false);
        await expect(night.start({ now: true })).rejects.toThrow('Choose a screen first');
        door();
        expect(night.status().hasDoor).toBe(true);
        await night.start({ now: true });
        expect(door().cinema.door.evening).not.toBe(null);
    });

    test('goes along with every evening, without being chosen for it', async () => {
        expect(door().cinema).toMatchObject({ design: 'door', door: { evening: null } });
        await plan();
        expect(told).toContainEqual(['door', 'config-updated']);
        // Hours before, when the other screens still have their own settings
        expect(shown()).toBe(own);
        expect(door().cinema).toMatchObject({
            design: 'door',
            door: {
                name: 'The Rialto',
                evening: { startsAt: at('2026-01-16T20:30:00+01:00'), isBlind: false },
            },
            pinnedMediaKey: FILM.key,
            nowPlaying: { enabled: false },
            header: { text: 'Hello' },
        });
        playing = plays();
        told = [];
        stepAt('20:31');
        expect(told).toContainEqual(['door', 'config-updated']);
        expect(door().cinema).toMatchObject({
            design: 'door',
            door: { evening: null },
            pinnedMediaKey: null,
            nowPlaying: { enabled: true, intermission: false, intermissionText: 'Intermission' },
        });
        // A pause is for the sign itself to say: the film still counts as what is playing
        playing = plays({ playerState: 'paused', viewOffset: 40 * MINUTE });
        stepAt('21:12');
        stepAt('21:13');
        expect(door().cinema.nowPlaying.enabled).toBe(true);
        playing = plays({ viewOffset: 98 * MINUTE });
        stepAt('22:12');
        playing = [];
        stepAt('22:15');
        expect(door().cinema).toMatchObject({
            door: { evening: null },
            pinnedMediaKey: null,
            header: { enabled: true, text: DEFAULTS.texts.after },
        });
    });

    test('hears that the evening is off', async () => {
        door();
        await plan();
        told = [];
        await night.stop();
        expect(told).toEqual([['door', 'config-updated']]);
        expect(door().cinema.door.evening).toBe(null);
    });

    test('without a server that says what is playing, the clock counts', async () => {
        config.mediaServers = [];
        await plan();
        expect(door().cinema.door.evening.isBlind).toBe(true);
    });

    test('goes off at night, as the screens that take part', async () => {
        config.filmNight.night = 'off';
        await plan();
        playing = plays({ viewOffset: 98 * MINUTE });
        stepAt('20:31');
        playing = [];
        stepAt('22:15');
        stepAt('2026-01-17T02:30:00+01:00');
        expect(night.status().evening.step).toBe('night');
        expect(door().displaySchedule).toMatchObject({ enabled: true });
    });
});

test('another id for a screen, after merging it with its double', async () => {
    await plan();
    stepAt('20:00');
    await night.replaceScreen('hall', 'new-hall');
    expect(night.status().settings.screens).toContain('new-hall');
    expect(night.status().settings.screens).not.toContain('hall');
    expect(told.map(([id]) => id)).toContain('new-hall');
});

test('a text that is changed alone leaves the other texts', async () => {
    await night.change({ texts: { before: 'Vanavond', paused: 'Pauze' } });
    await night.change({ texts: { before: 'Straks' } });
    expect(night.status().settings.texts).toEqual({
        ...DEFAULTS.texts,
        before: 'Straks',
        paused: 'Pauze',
    });
});

test('coming soon has to begin before the trailer, but old numbers can stay', async () => {
    await expect(night.change({ comingMinutes: 10 })).rejects.toThrow('has to begin earlier');
    await expect(night.change({ comingMinutes: 5, before: false })).resolves.toBeTruthy();
    await expect(night.change({ before: true })).rejects.toThrow('has to begin earlier');
    config.filmNight.before = true; // As an earlier version stored it
    await expect(night.change({ comingMinutes: 5, viewer: 'ada' })).resolves.toBeTruthy();
    await expect(night.change({ beforeMinutes: 4 })).resolves.toBeTruthy();
});

describe('the lights', () => {
    const LIGHTS = { film: 'scene.film', paused: 'scene.paused', end: 'script.end' };
    beforeEach(async () => {
        config.filmNight.lights = LIGHTS;
        await plan();
    });
    const pause = () => (playing = plays({ playerState: 'paused' }));

    test('go along with the film, once for every step', async () => {
        stepAt('20:20');
        expect(lit).toEqual([]);
        playing = plays();
        stepAt('20:30');
        stepAt('20:31');
        expect(lit).toEqual(['scene.film']);
        pause();
        stepAt('21:30');
        stepAt('21:35');
        expect(lit).toEqual(['scene.film', 'scene.paused']);
        playing = plays();
        stepAt('21:40');
        playing = [];
        stepAt('22:30');
        stepAt('22:31');
        stepAt('2026-01-17T00:30:00+01:00');
        stepAt('2026-01-17T08:00:00+01:00');
        expect(lit).toEqual(['scene.film', 'scene.paused', 'scene.film', 'script.end']);
    });

    test('a film that is ready on pause turns nothing on, and neither does another film', async () => {
        pause();
        stepAt('20:20');
        expect(lit).toEqual([]);
        playing = plays();
        stepAt('20:30');
        playing = plays({ ratingKey: '9', title: 'Seven Quiet Trains', year: 2021 });
        expect(stepAt('22:00')).toBe('film');
        expect(lit).toEqual(['scene.film']);
    });

    test('a restart in the middle does not turn them on again', async () => {
        playing = plays();
        stepAt('20:30');
        open();
        expect(stepAt('20:31')).toBe('film');
        pause();
        stepAt('21:00');
        open();
        stepAt('21:01');
        expect(lit).toEqual(['scene.film', 'scene.paused']);
        // The film ended while the server was away
        playing = [];
        open();
        stepAt('21:02');
        expect(lit).toHaveLength(2);
        stepAt('21:06');
        open();
        stepAt('21:10');
        expect(lit).toEqual(['scene.film', 'scene.paused', 'script.end']);
    });

    test('a restart after a film that was stopped early does not turn on the end again', async () => {
        playing = plays({ viewOffset: 30 * 60000, duration: 120 * 60000 });
        stepAt('20:30');
        playing = [];
        stepAt('21:00');
        stepAt('21:02');
        expect(lit).toEqual(['scene.film', 'script.end']);
        open();
        stepAt('21:10');
        stepAt('23:00');
        expect(lit).toEqual(['scene.film', 'script.end']);
    });

    test('the lights stay as they are between two episodes', async () => {
        const episode = more => plays({ type: 'episode', grandparentTitle: 'Tides', ...more });
        playing = episode({ viewOffset: 10 * 60000, duration: 50 * 60000 });
        stepAt('20:30');
        playing = episode({ viewOffset: 49 * 60000, duration: 50 * 60000 });
        stepAt('21:20');
        playing = [];
        stepAt('2026-01-16T21:20:10+01:00');
        playing = episode({ ratingKey: '8', viewOffset: 1000, duration: 50 * 60000 });
        stepAt('2026-01-16T21:20:20+01:00');
        expect(lit).toEqual(['scene.film']);
    });

    test('planning again during the film leaves its light until it is over', async () => {
        playing = plays();
        stepAt('20:30');
        stepAt('21:00');
        await plan({ now: true });
        stepAt('21:01');
        expect(lit).toEqual(['scene.film']);
        // For tomorrow
        await plan();
        stepAt('21:02');
        expect(lit).toEqual(['scene.film']);
        playing = [];
        stepAt('22:30');
        stepAt('22:31');
        expect(lit).toEqual(['scene.film', 'script.end']);
    });

    test('tries once more when Home Assistant did not answer', async () => {
        jest.useFakeTimers();
        try {
            turnOn = async id => {
                lit.push(id);
                throw new Error('No answer');
            };
            playing = plays();
            stepAt('20:30');
            await jest.advanceTimersByTimeAsync(31000);
            await jest.advanceTimersByTimeAsync(120000);
            expect(lit).toEqual(['scene.film', 'scene.film']);
        } finally {
            jest.useRealTimers();
        }
    });

    test('a server that is away for a moment does not turn on the light of the end', async () => {
        playing = plays({ viewOffset: 30 * 60000, duration: 120 * 60000 });
        stepAt('20:30');
        stepAt('21:00');
        playing = [];
        stepAt('2026-01-16T21:00:30+01:00');
        playing = plays({ viewOffset: 31 * 60000, duration: 120 * 60000 });
        stepAt('21:01');
        expect(lit).toEqual(['scene.film']);
        // Near its end it is simply over
        playing = plays({ viewOffset: 115 * 60000, duration: 120 * 60000 });
        stepAt('22:25');
        playing = [];
        stepAt('2026-01-16T22:25:10+01:00');
        expect(lit).toEqual(['scene.film', 'script.end']);
    });

    test('ending the evening during the film turns on the light of the end, once', async () => {
        await night.stop();
        await plan();
        stepAt('20:20');
        await night.stop();
        expect(lit).toEqual([]);
        await plan();
        playing = plays();
        stepAt('20:30');
        await night.stop();
        await night.stop();
        expect(lit).toEqual(['scene.film', 'script.end']);
        await plan();
        stepAt('20:40');
        playing = [];
        stepAt('22:30');
        await night.stop();
        expect(lit).toEqual(['scene.film', 'script.end', 'scene.film', 'script.end']);
    });

    test('a film that was forgotten on pause at night leaves the lights as they are', async () => {
        playing = plays();
        stepAt('22:45');
        pause();
        stepAt('23:45');
        expect(stepAt('2026-01-17T00:45:00+01:00')).toBe('night');
        playing = [];
        stepAt('2026-01-17T03:00:00+01:00');
        expect(lit).toEqual(['scene.film', 'scene.paused']);
    });

    test('an empty choice is none, and a failure does not disturb the evening', async () => {
        await night.change({ lights: { paused: '' } });
        expect(night.status().settings.lights).toEqual({ ...LIGHTS, paused: '' });
        turnOn = async id => {
            lit.push(id);
            throw new Error('No answer');
        };
        playing = plays();
        expect(stepAt('20:30')).toBe('film');
        pause();
        expect(stepAt('21:00')).toBe('paused');
        playing = [];
        expect(stepAt('22:30')).toBe('after');
        stepAt('22:31');
        expect(lit).toEqual(['scene.film', 'script.end']);
    });
});

describe('storage', () => {
    describe('a restart in the middle', () => {
        const step = () => night.status().evening?.step ?? null;

        test('goes on in the same step, without turning a screen on again', async () => {
            await plan();
            stepAt('20:20');
            expect(config.filmNight.evening.begun).toBe(true);
            commands = [];
            told = [];
            open();
            expect(step()).toBe('before');
            expect(shown()).not.toBe(own);
            expect(commands).toEqual([]);
            expect(told).toEqual([['hall', 'config-updated']]);
        });

        test('during the film: waits until the media server answers again', async () => {
            await plan();
            stepAt('20:20');
            playing = plays();
            stepAt('20:30');
            clock = at('2026-01-16T21:30:00+01:00');
            playing = [];
            open();
            expect(step()).toBe('film');
            expect(shown().cinema.nowPlaying.only).toBe('7');
            expect(stepAt('21:31')).toBe('film');
            playing = plays({ viewOffset: 61 * MINUTE });
            expect(stepAt('21:31')).toBe('film');
            // Now it is known what plays, so an empty answer means that it is over
            playing = [];
            expect(stepAt('21:32')).toBe('after');
        });

        test('during the film, and it was over by then', async () => {
            await plan();
            stepAt('20:20');
            playing = plays();
            stepAt('20:30');
            playing = [];
            clock = at('2026-01-16T22:30:00+01:00');
            open();
            expect(step()).toBe('film');
            expect(stepAt('22:33')).toBe('after');
        });

        test('after the film it does not wait for that film again', async () => {
            await plan();
            stepAt('20:20');
            playing = plays();
            stepAt('20:30');
            playing = [];
            expect(stepAt('22:30')).toBe('after');
            open();
            expect(step()).toBe('after');
        });

        test('in the morning it is over', async () => {
            await plan();
            stepAt('20:20');
            clock = at('2026-01-17T09:00:00+01:00');
            open();
            expect(night.isOn()).toBe(false);
            expect(night.status().ended.reason).toBe('over');
            expect(config.filmNight.evening).toBeUndefined();
            expect(config.filmNight.screens).toEqual(['hall', 'attic']);
        });

        test('one of version 4.7.0, or a damaged one, goes on by the clock', async () => {
            for (const seen of [undefined, 'x', { film: { id: 7 }, since: 'x', watched: {} }]) {
                await plan();
                stepAt('20:20');
                config.filmNight.evening.seen = seen;
                open();
                expect(step()).toBe('before');
            }
        });
    });

    test('a restart before it begins keeps the plan; one that was missed is dropped', async () => {
        await plan();
        open();
        expect(stepAt('20:20')).toBe('before');
        await plan({ time: '21:00' });
        clock += 48 * 60 * MINUTE;
        config.filmNight.evening.begun = false;
        open();
        expect(night.isOn()).toBe(false);
        expect(night.status().ended.reason).toBe('missed');
    });

    test('damaged settings do not stop the server', () => {
        config.filmNight = { screens: 'hall', evening: { startsAt: 'x' } };
        open();
        expect(night.isOn()).toBe(false);
        expect(night.status().settings.screens).toEqual([]);
    });

    test('settings are checked and only what was sent changes', async () => {
        for (const [wrong, field] of [
            [{ time: '25:00' }, 'time'],
            [{ comingMinutes: 0 }, 'comingMinutes'],
            [{ screens: [1] }, 'screens'],
            [{ night: 'party' }, 'night'],
            [{ texts: { film: 'x'.repeat(61) } }, 'texts'],
            [{ texts: { other: 'x' } }, 'texts'],
            [{ evening: { begun: true } }, 'evening'],
            [{ lights: { film: 'light.hall' } }, 'lights'],
            [{ until: '00:30' }, 'until'],
        ]) {
            const error = await night.change(wrong).catch(e => e);
            expect(error).toBeInstanceOf(FilmNightError);
            expect(error.field).toBe(field);
        }
        await night.change({ texts: { film: 'Hush' } });
        expect(night.status().settings.texts).toEqual({ ...DEFAULTS.texts, film: 'Hush' });
        expect(config.filmNight).toEqual({ screens: ['hall', 'attic'], texts: { film: 'Hush' } });
    });

    test('an evening needs a screen and a film that is one', async () => {
        await expect(plan({ film: { key: 5 } })).rejects.toThrow('not known');
        await expect(plan({ time: 'soon' })).rejects.toThrow('20:30');
        await night.change({ screens: [] });
        await expect(plan()).rejects.toThrow('Choose a screen');
        expect(night.isOn()).toBe(false);
    });

    test('the schema refuses the same lights as film night itself', () => {
        const { pattern } = schema.properties.filmNight.properties.lights.properties.film;
        for (const id of [
            '',
            'scene.a_1',
            'script.b',
            'light.hall',
            'scene.',
            'scene.a/b',
            'xscene.a',
        ])
            expect([id, new RegExp(pattern).test(id)]).toEqual([
                id,
                problemIn({ lights: { film: id } }) === null,
            ]);
    });

    test('the schema and the example have the same defaults', () => {
        const { evening, ...properties } = schema.properties.filmNight.properties;
        expect(evening).toBeDefined();
        const defaults = Object.fromEntries(
            Object.entries(properties).map(([key, one]) => [
                key,
                one.properties
                    ? Object.fromEntries(
                          Object.entries(one.properties).map(([name, text]) => [name, text.default])
                      )
                    : one.default,
            ])
        );
        expect(defaults).toEqual(DEFAULTS);
        expect(example.filmNight).toEqual(DEFAULTS);
        expect(problemIn(DEFAULTS)).toBe(null);
        expect(settingsOf({})).toEqual(DEFAULTS);
    });
});

test('what plays on a player that does not count is not the film of the evening', () => {
    const poller = (...ids) => ({
        getSessions: () => ({ sessions: ids.map(playerId => ({ playerId })) }),
    });
    global.__posterramaSessionsPoller = poller('plex:film', 'plex:bed');
    global.__posterramaPlayerSessions = poller('kodi:player');
    const ids = nowPlaying => playingNow({ cinema: { nowPlaying } }).map(one => one.playerId);
    try {
        expect(ids(undefined)).toEqual(['plex:film', 'plex:bed', 'kodi:player']);
        const players = [{ id: 'plex:film', name: 'Film room' }];
        expect(ids({ enabled: true, players })).toEqual(['plex:film']);
        expect(ids({ enabled: false, players })).toHaveLength(3);
    } finally {
        delete global.__posterramaSessionsPoller;
        delete global.__posterramaPlayerSessions;
    }
});
