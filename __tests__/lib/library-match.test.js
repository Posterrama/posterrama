/** The poster of your own library for what plays somewhere else, and never that of another film */
const { createLibraryMatch, withPoster } = require('../../lib/library-match');

const film = (title, year, more) => ({ type: 'movie', title, year, thumb: `/t/${year}`, ...more });
const listed = (title, year) => ({ type: 'movie', title, year, posterUrl: `/list/${year}` });
let query;
let titles;
const make = () =>
    createLibraryMatch({
        config: { mediaServers: [{ type: 'plex', name: 'Home', enabled: true }] },
        getTitles: () => titles,
        getPlexClient: async () => ({ query }),
        getJellyfinClient: jest.fn(),
    });
const inPlex = (...films) =>
    (query = jest.fn(async () => ({ MediaContainer: { Metadata: films } })));
const yearOf = found => found?.year ?? null;

beforeEach(() => {
    titles = [];
    inPlex();
});
afterEach(() => jest.useRealTimers());

test('needs the same title and year', async () => {
    inPlex(film('Nine Umbrellas', 1961), film('Nine Umbrellas', 2021), film('Nine', 2021));
    const find = make();
    const ask = (title, year) => find({ title, year, kind: 'movie' }).then(yearOf);
    expect(await ask('Nine Umbrellas', 2021)).toBe(2021);
    expect(await ask('nine umbrellas!', 1961)).toBe(1961);
    expect(await ask('Nine Umbrellas', 1999)).toBeNull();
    expect(await find({ title: 'Nine Umbrellas', year: 2021, kind: 'show' })).toBeNull();
});

test('a year next to it is the same film, when there is no other with that name', async () => {
    inPlex(film('Slow Weather', 2003));
    const ask = year => make()({ title: 'Slow Weather', year, kind: 'movie' }).then(yearOf);
    expect([await ask(2002), await ask(2004), await ask(2005)]).toEqual([2003, 2003, null]);
    inPlex(film('Slow Weather', 2003), film('Slow Weather', 1950));
    expect(await ask(2004)).toBeNull();
    // The playlist is only a part of the library: there can be a better one
    titles = [listed('Slow Weather', 2003)];
    inPlex(film('Slow Weather', 2003), film('Slow Weather', 2004));
    expect(await ask(2004)).toBe(2004);
});

test('without a year only when there is no doubt, also outside the playlist', async () => {
    titles = [listed('Slow Weather', 2003)];
    inPlex(film('Slow Weather', 2003));
    expect(yearOf(await make()({ title: 'Slow Weather', kind: 'movie' }))).toBe(2003);
    inPlex(film('Slow Weather', 2003), film('Slow Weather', 1950));
    expect(await make()({ title: 'Slow Weather', kind: 'movie' })).toBeNull();
});

test('a film in the playlist needs no question, and an answer is remembered', async () => {
    titles = [listed('Slow Weather', 2003)];
    const find = make();
    expect(yearOf(await find({ title: 'Slow Weather', year: 2003, kind: 'movie' }))).toBe(2003);
    expect(query).not.toHaveBeenCalled();
    await find({ title: 'Unknown', year: 2003, kind: 'movie' });
    await find({ title: 'Unknown', year: 2003, kind: 'movie' });
    expect(query).toHaveBeenCalledTimes(1);
});

test('does not wait for a server that is off, and asks again later', async () => {
    jest.useFakeTimers();
    query = jest.fn(() => new Promise(() => {}));
    const find = make();
    let answer;
    void find({ title: 'Slow Weather', year: 2003, kind: 'movie' }).then(one => (answer = one));
    await jest.advanceTimersByTimeAsync(7000);
    expect(answer).toBeNull();
    query = jest.fn(async () => {
        throw new Error('away');
    });
    await jest.advanceTimersByTimeAsync(61000);
    expect(await find({ title: 'Slow Weather', year: 2003, kind: 'movie' })).toBeNull();
    inPlex(film('Slow Weather', 2003));
    await jest.advanceTimersByTimeAsync(61000);
    expect(yearOf(await find({ title: 'Slow Weather', year: 2003, kind: 'movie' }))).toBe(2003);
});

describe('what a session gets', () => {
    const playing = { type: 'movie', title: 'Slow Weather', year: 2003, otherPicture: '/still' };
    let find;
    beforeEach(() => {
        find = jest.fn(async ({ kind }) =>
            kind === 'show'
                ? { posterUrl: '/show', genres: ['Drama'], year: 2010 }
                : { posterUrl: '/film', genres: ['Mystery'], year: 2003, tagline: 'Rain' }
        );
    });

    test('the poster and what else is known, without losing what the player told', async () => {
        expect(await withPoster({ ...playing, summary: 'Own' }, find)).toEqual({
            type: 'movie',
            title: 'Slow Weather',
            year: 2003,
            summary: 'Own',
            posterUrl: '/film',
            genres: ['Mystery'],
            tagline: 'Rain',
        });
    });

    test('an episode is looked up by its series', async () => {
        const episode = { ...playing, type: 'episode', grandparentTitle: 'Harbour Lights' };
        expect((await withPoster(episode, find)).posterUrl).toBe('/show');
        expect(find).toHaveBeenCalledWith(
            expect.objectContaining({ title: 'Harbour Lights', kind: 'show' })
        );
    });

    test('music, a video from elsewhere and a poster of its own are left alone', async () => {
        expect((await withPoster({ ...playing, type: 'track' }, find)).posterUrl).toBe('/still');
        expect((await withPoster({ ...playing, isElsewhere: true }, find)).posterUrl).toBe(
            '/still'
        );
        expect((await withPoster({ ...playing, posterUrl: '/own' }, find)).posterUrl).toBe('/own');
        expect(find).not.toHaveBeenCalled();
    });

    test('without any picture there is nothing to show', async () => {
        const nothing = async () => null;
        expect(await withPoster({ ...playing, otherPicture: null }, nothing)).toBeNull();
        expect(await withPoster(playing, nothing)).toMatchObject({
            posterUrl: '/still',
            isStill: true,
        });
    });

    test('a picture that the player does not have is no picture', async () => {
        const nothing = async () => null;
        const gone = async () => false;
        expect(await withPoster({ ...playing, posterUrl: '/own' }, nothing, gone)).toBeNull();
        expect((await withPoster({ ...playing, posterUrl: '/own' }, find, gone)).posterUrl).toBe(
            '/film'
        );
    });
});
