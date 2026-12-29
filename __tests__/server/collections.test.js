/** Only the titles of the chosen collections and playlists, asked from a started server */
const fs = require('fs');
const { startFakePlex, FILMS, ALBUMS } = require('../../test-support/fakePlex');
const { startFakeJellyfin, ...jelly } = require('../../test-support/fakeJellyfin');
const { createAppFolder, startServer } = require('../../test-support/runningServer');

const SHOWS = ['Lanterns over Vell', 'The Slow Ferry'].map((title, i) => ({
    ...FILMS[0],
    ratingKey: String(401 + i),
    key: `/library/metadata/${401 + i}/children`,
    type: 'show',
    title,
}));

let dir, plex, jellyfin, server;
beforeAll(async () => {
    plex = await startFakePlex({
        sections: [
            { key: '1', type: 'movie', title: 'Films', items: FILMS },
            { key: '2', type: 'artist', title: 'Music', items: ALBUMS },
            { key: '3', type: 'show', title: 'Series', items: SHOWS },
        ],
        collections: [
            { id: '801', title: 'Christmas', items: FILMS.slice(0, 2) },
            { id: '802', title: 'Christmas', section: '3', items: SHOWS.slice(0, 1) },
            { id: '803', title: 'Trains, and more', items: FILMS.slice(1, 2), smart: true },
            { id: '804', title: 'Nothing yet', items: [] },
        ],
        playlists: [
            { id: '811', title: 'Weekend', items: [FILMS[2], SHOWS[1]], smart: true },
            { id: '812', title: 'Quiet songs', items: ALBUMS.slice(1, 2), type: 'audio' },
        ],
    });
    jellyfin = await startFakeJellyfin({
        collections: [
            { id: 'b1', title: 'Winter', items: [jelly.FILMS[1], jelly.SHOWS[0]] },
            { id: 'b2', title: 'Nothing yet', items: [] },
        ],
        playlists: [
            { id: 'p1', title: 'Weekend', items: [jelly.FILMS[0], jelly.SHOWS[1]] },
            { id: 'p2', title: 'Of a guest', items: [jelly.FILMS[2]], owner: 'guest' },
            { id: 'p3', title: 'Songs', items: [], type: 'Audio' },
        ],
    });
    dir = createAppFolder({
        env: { ...plex.env, ...jellyfin.env },
        config: { mediaServers: [{ ...plex.server, showLibraryNames: ['Series'] }] },
    });
    server = await startServer(dir);
}, 60000);
afterAll(async () => {
    await server?.stop('SIGKILL');
    await plex.stop();
    await jellyfin.stop();
    fs.rmSync(dir, { recursive: true, force: true });
});

const ask = async (route, body = {}) => {
    const answer = await server.admin(route, { method: 'POST', body });
    return { status: answer.status, body: await answer.json() };
};
const media = async (query = '') =>
    (await fetch(`${server.url}/get-media?nocache=1${query}`)).json();
const titles = async query => (await media(query)).map(item => item.title).sort();
const names = (...items) => items.map(item => item.title || item.Name).sort();

/** Save one media server with these settings and read the library; gives what the admin hears */
const use = async (source, settings) => {
    const { config } = await (await server.admin('/api/admin/config')).json();
    config.mediaServers = [{ ...source.server, showLibraryNames: ['Series'], ...settings }];
    expect((await ask('/api/admin/config', { config, env: {} })).status).toBe(200);
    return (await ask('/api/admin/refresh-media')).body;
};

describe('Plex', () => {
    test('tells what there is to choose, with the number of titles', async () => {
        const { status, body } = await ask('/api/admin/plex-collections');
        expect(status).toBe(200);
        expect(body).toEqual({
            // The same name in two libraries is one choice
            collections: [
                { name: 'Christmas', count: 3 },
                { name: 'Nothing yet', count: 0 },
                { name: 'Trains, and more', count: 1 },
            ],
            // Two episodes of a series are one title
            playlists: [{ name: 'Weekend', count: 2 }],
            musicPlaylists: [{ name: 'Quiet songs', count: 1 }],
            partial: false,
        });
        const anybody = await fetch(`${server.url}/api/admin/plex-collections`, { method: 'POST' });
        expect(anybody.status).toBe(401);
    });

    test('without a choice everything comes by', async () => {
        await use(plex, {});
        expect(await titles()).toEqual(names(...FILMS, ...SHOWS));
    });

    test('with a choice only those titles, together with the filters', async () => {
        await use(plex, { collectionNames: ['Christmas'] });
        expect(await titles()).toEqual(names(FILMS[0], FILMS[1], SHOWS[0]));
        await use(plex, { collectionNames: ['Trains, and more'], playlistNames: ['Weekend'] });
        expect(await titles()).toEqual(names(FILMS[1], FILMS[2], SHOWS[1]));
        const answer = await use(plex, { collectionNames: ['Christmas'], genreFilter: 'Drama' });
        expect(await titles()).toEqual(names(FILMS[1]));
        expect(answer.libraryCounts[0].movies).toEqual({ available: 1, used: 1 });
        // Also for the cards with films
        expect(await titles('&filmCards=1')).toEqual(names(FILMS[1]));
    });

    test('the count in the admin is what the screens will get', async () => {
        const count = async filtersPlex =>
            (
                await ask('/api/admin/filter-preview', {
                    plex: { movies: ['Films'], shows: ['Series'] },
                    filtersPlex,
                })
            ).body.counts.plex;
        expect(await count({ collections: ['Christmas'] })).toBe(3);
        expect(await count({ collections: ['Trains, and more'], playlists: ['Weekend'] })).toBe(3);
        expect(await count({ collections: ['Christmas'], genres: 'Drama' })).toBe(1);
        expect(await count({ collections: ['Gone'] })).toBe(0);
        expect(await count({})).toBe(5);
    });

    test('says what is gone, and never shows the whole library instead', async () => {
        const gone = { server: 'Home', type: 'plex', name: 'Gone' };
        const some = await use(plex, { collectionNames: ['Gone', 'Christmas'] });
        expect(some.missingLibraries).toEqual([{ ...gone, kind: 'collection' }]);
        expect(await titles()).toHaveLength(3);
        const all = await use(plex, { playlistNames: ['Gone'] });
        expect(all.missingLibraries).toEqual([{ ...gone, kind: 'playlist' }]);
        expect(await titles()).toEqual([]);
        const empty = await use(plex, { collectionNames: ['Nothing yet'] });
        expect(empty).toMatchObject({ itemCount: 0, missingLibraries: [] });
        expect(empty.failedSources).toBeUndefined();
    });

    test('a collection that changes is followed', async () => {
        await use(plex, { collectionNames: ['Christmas'] });
        plex.collections[0].items = [FILMS[2]];
        await ask('/api/admin/refresh-media');
        expect(await titles()).toEqual(names(FILMS[2], SHOWS[0]));
    });

    test('keeps its titles while the collections cannot be read', async () => {
        await use(plex, { collectionNames: ['Christmas'] });
        const before = await titles();
        plex.setTrouble({ status: 500, only: /collections/ });
        const { body } = await ask('/api/admin/refresh-media');
        plex.setTrouble(null);
        expect(body.failedSources).toEqual(['Home']);
        expect(body.missingLibraries).toEqual([]);
        expect(await titles()).toEqual(before);
    }, 30000);

    test('music: only albums with a song in the playlist', async () => {
        const music = { genres: [], artists: [] };
        await use(plex, { musicFilters: music });
        expect(await titles('&musicMode=1')).toHaveLength(ALBUMS.length);
        await use(plex, { musicFilters: { ...music, playlists: ['Quiet songs'] } });
        expect(await titles('&musicMode=1')).toEqual(names(ALBUMS[1]));
        await use(plex, { musicFilters: { ...music, playlists: ['Gone'] } });
        expect(await titles('&musicMode=1')).toEqual([]);
    });
});

describe('Jellyfin', () => {
    test('tells what there is to choose, also a playlist of somebody else', async () => {
        await use(jellyfin, {});
        const { body } = await ask('/api/admin/jellyfin-collections');
        expect(body).toMatchObject({
            collections: [
                { name: 'Nothing yet', count: 0 },
                { name: 'Winter', count: 2 },
            ],
            playlists: [
                { name: 'Of a guest', count: 1 },
                { name: 'Weekend', count: 2 },
            ],
            partial: false,
        });
    });

    test('shows only those titles, together with the filters', async () => {
        const [first, second, third] = jelly.FILMS;
        await use(jellyfin, { collectionNames: ['Winter'] });
        expect(await titles()).toEqual(names(second, jelly.SHOWS[0]));
        await use(jellyfin, { playlistNames: ['Weekend', 'Of a guest'] });
        expect(await titles()).toEqual(names(first, third, jelly.SHOWS[1]));
        await use(jellyfin, { playlistNames: ['Weekend'], yearFilter: '2002' });
        expect(await titles()).toEqual(names(jelly.SHOWS[1]));
        const { body } = await ask('/api/admin/filter-preview', {
            jellyfin: { movies: ['Films'], shows: ['Series'] },
            filtersJellyfin: { collections: ['Winter'] },
        });
        expect(body.counts.jellyfin).toBe(2);
    });

    test('says what is gone, and never shows the whole library instead', async () => {
        const answer = await use(jellyfin, { collectionNames: ['Gone'] });
        expect(answer.missingLibraries).toEqual([
            { server: 'Attic', type: 'jellyfin', name: 'Gone', kind: 'collection' },
        ]);
        expect(await titles()).toEqual([]);
    });

    test('tells of each title in which collections it is, for the cards by collection', async () => {
        await use(jellyfin, {});
        const found = Object.fromEntries((await media()).map(one => [one.title, one.collections]));
        expect(found[jelly.FILMS[1].Name]).toEqual([{ name: 'Winter', id: 'b1' }]);
        expect(found[jelly.SHOWS[0].Name]).toEqual([{ name: 'Winter', id: 'b1' }]);
        expect(found[jelly.FILMS[0].Name]).toBeUndefined();
    });

    test('changes nothing on the server', () => {
        expect(jellyfin.asked.filter(line => !line.startsWith('GET '))).toEqual([]);
    });
});
