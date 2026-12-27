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
        const getItems = jest.fn(async ({ startIndex }) => ({
            TotalRecordCount: 2500,
            Items: [{ Id: String(startIndex) }],
        }));
        await createSource(getItems).fetchMedia(['Mixed'], 'movie', 10);

        const fields = getItems.mock.calls.map(([query]) => query.fields);
        expect(fields).toHaveLength(3);
        expect(fields[0]).toContain('DateCreated');
        expect(fields[1]).toEqual(fields[0]);
        expect(fields[2]).toEqual(fields[0]);
    });

    test('movies and shows of the same library are fetched separately', async () => {
        const getItems = jest.fn(async ({ startIndex, includeItemTypes: [type] }) => {
            await new Promise(resolve => setTimeout(resolve, 5));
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
