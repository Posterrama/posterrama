/**
 * Libraries of more than one page: every page asks for the same fields, movies and shows of a
 * mixed library are not confused, and the deduplicator leaves no timers behind.
 */
jest.mock('../../utils/logger', () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
}));

const JellyfinSource = require('../../sources/jellyfin');
const { RequestDeduplicator } = require('../../utils/request-deduplicator');

describe('Jellyfin paging', () => {
    const createSource = getItems =>
        new JellyfinSource(
            { name: 'JF' },
            async () => ({ getItems }),
            async item => ({ key: item.Id }),
            async () => new Map([['Mixed', { id: 'lib' }]]),
            items => items,
            0,
            false
        );

    test('later pages request the same fields as the first', async () => {
        const getItems = jest.fn(async ({ startIndex, ids }) => ({
            TotalRecordCount: 2500,
            Items: (ids || [String(startIndex)]).map(Id => ({ Id })),
        }));
        await createSource(getItems).fetchMedia(['Mixed'], 'movie', 10);

        const fields = getItems.mock.calls
            .filter(([query]) => !query.ids)
            .map(([query]) => query.fields);
        expect(fields).toHaveLength(3);
        expect(fields[0]).toContain('DateCreated');
        expect(fields[1]).toEqual(fields[0]);
        expect(fields[2]).toEqual(fields[0]);
    });

    describe('a list without the heavy parts, and everything only of the chosen titles', () => {
        const heavy = Id => ({
            Id,
            Name: `Film ${Id}`,
            Type: 'Movie',
            ImageTags: { Primary: 'a' },
            Genres: ['Drama'],
            Overview: 'Long',
            People: [{ Name: 'Ada' }],
            MediaSources: [
                { Path: '/x', MediaStreams: [{ Type: 'Audio' }, { Type: 'Video', Height: 1080 }] },
            ],
        });
        const list = Array.from({ length: 1000 }, (_, i) => heavy(String(i)));
        const run = async (count, details) => {
            const used = [];
            const getItems = jest.fn(async ({ ids }) =>
                ids ? details(ids) : { TotalRecordCount: 1000, Items: list }
            );
            const source = createSource(getItems);
            source.processJellyfinItem = async item => (used.push(item), { key: item.Id });
            const items = await source.fetchMedia(['Mixed'], 'movie', count);
            const asked = getItems.mock.calls.map(([query]) => query).filter(query => query.ids);
            return { source, items, used, asked };
        };

        test('in parts, and in the order they were chosen', async () => {
            const { items, used, asked, source } = await run(250, ids => ({
                // A server gives them back in an order of its own
                Items: ids.map(heavy).reverse(),
            }));
            expect(items.map(item => item.key)).toEqual(list.slice(0, 250).map(item => item.Id));
            expect(asked.map(query => query.ids.length)).toEqual([100, 100, 50]);
            expect(asked[0].fields).toEqual(expect.arrayContaining(['People', 'Overview']));
            expect(used.every(item => item.People && item.Overview)).toBe(true);
            expect(source.fetchErrors).toEqual([]);
        });

        test('titles whose details do not come still hang on the wall', async () => {
            const { items, used, source } = await run(3, ids => ({
                Items: ids.slice(1).map(heavy),
            }));
            expect(items).toHaveLength(3);
            const bare = used.find(item => item.Id === '0');
            expect(bare).toEqual({
                Id: '0',
                Name: 'Film 0',
                Type: 'Movie',
                Genres: ['Drama'],
                ImageTags: { Primary: 'a' },
                MediaSources: [{ MediaStreams: [{ Type: 'Video', Height: 1080 }] }],
            });
            expect(source.fetchErrors).toEqual([
                { type: 'movie', message: '1 titles without details', minor: false },
            ]);
        });
    });

    test('movies and shows of the same library are fetched separately', async () => {
        const getItems = jest.fn(async ({ startIndex, ids, includeItemTypes: [type] = [] }) => {
            await new Promise(resolve => setTimeout(resolve, 5));
            if (ids) return { Items: ids.map(Id => ({ Id })) };
            return { TotalRecordCount: 1500, Items: [{ Id: `${type}-${startIndex}` }] };
        });
        const source = createSource(getItems);

        const [movies, shows] = await Promise.all([
            source.fetchMedia(['Mixed'], 'movie', 10),
            source.fetchMedia(['Mixed'], 'show', 10),
        ]);

        expect(movies.map(m => m.key).sort()).toEqual(['Movie-0', 'Movie-1000']);
        expect(shows.map(s => s.key).sort()).toEqual(['Series-0', 'Series-1000']);
    });

    test.each([
        ['success', async () => 'ok'],
        [
            'failure',
            async () => {
                throw new Error('down');
            },
        ],
    ])('the deduplicator clears its timeout after %s', async (_name, request) => {
        jest.useFakeTimers();
        try {
            const deduplicator = new RequestDeduplicator({ timeout: 60000 });
            const before = jest.getTimerCount();
            await deduplicator.deduplicate('key', request).catch(() => {});
            expect(jest.getTimerCount()).toBe(before);
        } finally {
            jest.useRealTimers();
        }
    });
});
