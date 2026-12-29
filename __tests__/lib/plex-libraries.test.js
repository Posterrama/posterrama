/** Libraries with the same name, and genres of a large library, against a made-up Plex server */
// Its library can only be imported, which Jest cannot do
jest.mock('../../utils/plex-client-ctrl', () => ({
    createCompatiblePlexClient: async ({ hostname, port }) => ({
        query: async path => {
            const answer = await fetch(`http://${hostname}:${port}${path}`);
            if (!answer.ok) throw new Error(`Status ${answer.status}`);
            return answer.json();
        },
    }),
}));
const { startFakePlex } = require('../../test-support/fakePlex');
const helpers = require('../../lib/plex-helpers');
const PlexSource = require('../../sources/plex');

const titleOf = (type, id, genre) => ({
    ratingKey: String(id),
    key: `/library/metadata/${id}`,
    type,
    title: `${type} ${id}`,
    Genre: [{ tag: genre }],
    Media: [{ videoResolution: type === 'movie' ? '1080' : '4k' }],
});
const FILMS = { key: '1', type: 'movie', title: 'Kids', items: [titleOf('movie', 1, 'Comedy')] };
const SERIES = { key: '2', type: 'show', title: 'Kids', items: [titleOf('show', 2, 'Drama')] };

let plex;
const start = async options => {
    plex = await startFakePlex(options);
    Object.assign(process.env, plex.env);
    // Clients are remembered by name
    return { ...plex.server, name: `Home ${plex.server.port}` };
};
const sourceOf = server =>
    new PlexSource(
        server,
        helpers.getPlexClient,
        async item => item,
        helpers.getPlexLibraries,
        list => list,
        0,
        false
    );
afterEach(() => plex.disconnect());

describe.each([
    ['films first', [FILMS, SERIES]],
    ['series first', [SERIES, FILMS]],
])('a film and a series library with the same name, %s', (_name, sections) => {
    test('each is read for its own kind', async () => {
        const server = await start({ sections });
        const titles = async type =>
            (await sourceOf(server).fetchMedia(['Kids'], type, 10)).map(({ title }) => title);
        expect(await titles('movie')).toEqual(['movie 1']);
        expect(await titles('show')).toEqual(['show 2']);
    });

    test('both are counted', async () => {
        const server = {
            ...(await start({ sections })),
            movieLibraryNames: ['Kids'],
            showLibraryNames: ['Kids'],
        };
        expect(await helpers.getPlexGenres(server)).toEqual(['Comedy', 'Drama']);
        expect((await helpers.getPlexGenresWithCounts(server)).genres).toEqual([
            { genre: 'Comedy', count: 1 },
            { genre: 'Drama', count: 1 },
        ]);
        expect((await helpers.getPlexQualitiesWithCounts(server)).qualities).toEqual([
            { quality: '1080p', count: 1 },
        ]);
    });
});

test('a genre of a large library is read in pages', async () => {
    const items = Array.from({ length: 1200 }, (_, i) => titleOf('movie', i + 1, 'Drama'));
    const server = await start({ sections: [{ ...FILMS, items }] });
    const found = await sourceOf({ ...server, genreFilter: 'Drama' }).fetchMedia(
        ['Kids'],
        'movie',
        2000
    );
    expect(found).toHaveLength(1200);
    const sizes = plex.asked
        .filter(address => /genre=/.test(address))
        .map(address => Number(/Container-Size=(\d+)/.exec(address)?.[1]));
    expect(sizes).toEqual([500, 500, 500]);
});
