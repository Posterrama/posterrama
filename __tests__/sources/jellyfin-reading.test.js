/** Which titles the Jellyfin source gives, and what it says about the ones it cannot give. */
const JellyfinSource = require('../../sources/jellyfin');
const { processJellyfinItem, getJellyfinLibraries } = require('../../lib/jellyfin-helpers');
const { DEFAULT_RETRY_CONFIG } = require('../../utils/source-error-handler');

let nextServer = 0;
const film = (id, extra) => ({ Id: `${id}`, Name: `Film ${id}`, Type: 'Movie', ...extra });
function createSource(getItems, { libraries, process, ...server } = {}) {
    return new JellyfinSource(
        { name: `JF ${++nextServer}`, type: 'jellyfin', ...server },
        async () => ({ getItems, getImageUrl: () => '/i' }),
        process || processJellyfinItem,
        async () => new Map(libraries || [['Films', { id: 'lib', type: 'movies' }]]),
        items => items,
        0,
        false
    );
}
const answer = items => async () => ({ TotalRecordCount: items.length, Items: items });
const titles = items => items.map(item => item.title);

beforeAll(() => {
    DEFAULT_RETRY_CONFIG.maxRetries = 0;
    jest.spyOn(console, 'error').mockImplementation(() => {});
});

test('an unreadable answer is a failure, not an empty library', async () => {
    const source = createSource(async () => '<html>');
    expect(await source.fetchMedia(['Films'], 'movie', 5)).toEqual([]);
    expect(source.fetchErrors).toHaveLength(1);
    expect(source.emptyLibraries).toEqual([]);
});

test('reports libraries that are gone or empty', async () => {
    const source = createSource(answer([]), {
        libraries: [['Films', { id: 'lib', type: 'movies', scanning: true }]],
    });
    await source.fetchMedia(['Films', 'Old films'], 'movie', 5);
    expect(source.missingLibraries).toEqual([{ type: 'movie', name: 'Old films' }]);
    expect(source.emptyLibraries).toEqual([{ type: 'movie', name: 'Films', scanning: true }]);
});

test('counts what passes the filters and what cannot be read', async () => {
    const items = [1, 2, 3, 4].map(id => film(id, { Genres: [id === 4 ? 'Musical' : 'Music'] }));
    const source = createSource(answer(items), {
        genreFilter: 'music',
        process: async item => (item.Id === '2' ? null : { title: item.Name }),
    });
    const media = await source.fetchMedia(['Films'], 'movie', 10);
    expect(titles(media)).toEqual(['Film 1', 'Film 3']);
    expect(source.available.movie).toBe(3);
    expect(source.fetchErrors).toHaveLength(1);
});

test('titles without a poster are left out before the wanted number is taken', async () => {
    const items = [1, 2, 3].map(id => film(id, { ImageTags: id === 1 ? {} : { Primary: 'a' } }));
    const source = createSource(answer(items));
    expect(titles(await source.fetchMedia(['Films'], 'movie', 1))).toEqual(['Film 2']);
    expect(source.available.movie).toBe(2);
});

test('titles without an age rating pass a filter, unless the server says otherwise', async () => {
    const items = [film(1, { OfficialRating: 'PG' }), film(2), film(3, { OfficialRating: 'R' })];
    const keep = async server =>
        titles(await createSource(answer(items), server).fetchMedia(['Films'], 'movie', 9));
    expect(await keep({ ratingFilter: ['PG'] })).toEqual(['Film 1', 'Film 2']);
    expect(await keep({ ratingFilter: ['PG'], includeUnrated: false })).toEqual(['Film 1']);
});

test('gives the aspect ratio and names Atmos only when the stream does', async () => {
    const MediaStreams = [
        { Type: 'Video', Width: 1920, Height: 804, AspectRatio: '2.39:1' },
        { Type: 'Audio', Codec: 'truehd', Channels: 8, DisplayTitle: 'English - TrueHD - 7.1' },
        { Type: 'Audio', Codec: 'truehd', Channels: 8, Profile: 'Dolby TrueHD + Dolby Atmos' },
    ];
    const items = [film(1, { MediaStreams, MediaSources: [{ MediaStreams }] })];
    const [item] = await createSource(answer(items)).fetchMedia(['Films'], 'movie', 1);
    expect(item.aspectRatio).toBe('2.39');
    expect(item.audioTracks.map(track => track.atmos)).toEqual([false, true]);
});

test('a library list that is no list is a failure', async () => {
    const client = { getLibraries: async () => '<html>' };
    const server = { name: 'JF', _directClient: client };
    await expect(getJellyfinLibraries(server)).rejects.toThrow();
});
