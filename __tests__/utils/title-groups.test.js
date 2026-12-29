/** Reading the collections and playlists of servers that are large, slow or do not answer */
const { describeGroups, titlesInChosen } = require('../../utils/title-groups');
const { listPlexGroups } = require('../../utils/plex-groups');
const { jellyfinGroups } = require('../../utils/jellyfin-groups');

const christmas = [{ kind: 'collection', name: 'Christmas' }];

/** A Plex where every path gives this many items or fails */
const plex = answers => ({
    query: async path => {
        const url = new URL(path, 'http://plex');
        const all = answers[url.pathname];
        if (!all) throw new Error(`No answer for ${url.pathname}`);
        const start = Number(url.searchParams.get('X-Plex-Container-Start'));
        const size = Number(url.searchParams.get('X-Plex-Container-Size'));
        return {
            MediaContainer: { totalSize: all.length, Metadata: all.slice(start, start + size) },
        };
    },
});
const films = count =>
    Array.from({ length: count }, (_, i) => ({ ratingKey: i + 1, type: 'movie' }));
const box = (ratingKey, title) => ({ ratingKey, title, type: 'collection', subtype: 'movie' });
const SECTIONS = [
    { key: '1', type: 'movie' },
    { key: '2', type: 'show' },
];

test('reads a collection of Plex in pages, and counts one without a number itself', async () => {
    const client = plex({
        '/library/sections/1/collections': [box('9', 'Christmas')],
        '/library/collections/9/children': films(1201),
    });
    const listing = await listPlexGroups(client, SECTIONS.slice(0, 1), ['collection']);
    const chosen = await titlesInChosen(christmas, async () => listing);
    expect(chosen.ids.size).toBe(1201);
    expect(await describeGroups(listing)).toMatchObject({
        collections: [{ name: 'Christmas', count: 1201 }],
        partial: false,
    });
});

test('nothing is called gone when a part of the server cannot be read', async () => {
    const client = plex({ '/library/sections/1/collections': [] });
    const list = kinds => listPlexGroups(client, SECTIONS, kinds);
    expect(await titlesInChosen(christmas, list)).toMatchObject({
        missing: [],
        errors: [expect.any(Error)],
    });
    expect(await describeGroups(await list(['collection']))).toMatchObject({ partial: true });
});

test('capitals make no difference, unless there are two that only differ in that', async () => {
    const group = (name, id) => ({ kind: 'collection', name, titles: async () => [id] });
    const ask = (...groups) => titlesInChosen(christmas, async () => ({ groups, errors: [] }));
    const other = await ask(group('CHRISTMAS', '1'), group('Easter', '2'));
    expect(other).toMatchObject({ ids: new Set(['1']), missing: [] });
    expect((await ask(group('christmas', '1'), group('Christmas', '2'))).ids).toEqual(
        new Set(['2'])
    );
});

test('numbers in names are in the order of counting', async () => {
    const groups = ['Part 10', 'Part 2'].map(name => ({
        kind: 'playlist',
        name,
        count: 1,
        titles: async () => ['1'],
    }));
    const { playlists } = await describeGroups({ groups, errors: [] });
    expect(playlists.map(one => one.name)).toEqual(['Part 2', 'Part 10']);
});

test('numbers that take too long are left out', async () => {
    const group = (name, titles) => ({ kind: 'playlist', name, titles });
    const groups = [
        group('Fast', async () => ['1', '2']),
        group('Slow', () => new Promise(() => {})),
        group('Broken', () => Promise.reject(new Error('500'))),
    ];
    const { playlists } = await describeGroups({ groups, errors: [] }, 50);
    expect(playlists).toEqual([
        { name: 'Broken', count: undefined },
        { name: 'Fast', count: 2 },
        { name: 'Slow', count: undefined },
    ]);
});

/** A Jellyfin that answers /Items with a function of what is asked */
const jellyfin = (items, users) => ({
    retryRequest: ask => ask(),
    getCurrentUserId: async () => null,
    http: {
        get: async (path, { params } = {}) => {
            const refuse = () => {
                throw Object.assign(new Error('refused'), { response: { status: 403 } });
            };
            if (path === '/Users') return users ? { data: users } : refuse();
            const all = items(params) || refuse();
            const page = all.slice(params.StartIndex, params.StartIndex + params.Limit);
            return { data: { Items: page, TotalRecordCount: all.length } };
        },
    },
});
const set = { Id: 'b1', Name: 'Christmas', Type: 'BoxSet' };
const parts = Array.from({ length: 2300 }, (_, i) => ({ Id: `f${i}`, Type: 'Movie' }));

test('reads a collection of Jellyfin for somebody who may see everything', async () => {
    const users = [
        { Id: 'child', Policy: {} },
        { Id: 'off', Policy: { IsAdministrator: true, IsDisabled: true } },
        { Id: 'boss', Policy: { IsAdministrator: true, EnableAllFolders: true } },
    ];
    const client = jellyfin(
        ({ ParentId, UserId }) => (!ParentId ? [set] : UserId === 'boss' ? parts : []),
        users
    );
    const { ids } = await titlesInChosen(christmas, jellyfinGroups(client).list);
    expect(ids.size).toBe(2300);
});

test('a key that may not see the users still gets the titles', async () => {
    const client = jellyfin(({ ParentId, Recursive }) =>
        !ParentId ? [set] : Recursive ? parts.slice(0, 3) : []
    );
    const { ids, errors } = await titlesInChosen(christmas, jellyfinGroups(client).list);
    expect([...ids]).toEqual(['f0', 'f1', 'f2']);
    expect(errors).toEqual([]);
});

test('a server that refuses is a failure, not an empty collection', async () => {
    const client = jellyfin(({ ParentId }) => (!ParentId ? [set] : null));
    const { errors, missing } = await titlesInChosen(christmas, jellyfinGroups(client).list);
    expect(errors).toHaveLength(1);
    expect(missing).toEqual([]);
});
