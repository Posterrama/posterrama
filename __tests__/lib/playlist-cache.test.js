jest.mock('../../utils/logger', () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
}));

describe('playlist cache', () => {
    let cache;
    const keepOrder = arr => arr;
    const refresh = getPlaylistMediaWrapper =>
        cache.refreshPlaylistCache({
            getPlaylistMediaWrapper,
            shuffleArray: keepOrder,
            totalCap: 100,
        });
    const deferred = () => {
        let resolve;
        const promise = new Promise(r => (resolve = r));
        return { promise, resolve };
    };

    beforeEach(() => {
        jest.resetModules();
        cache = require('../../lib/playlist-cache');
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('a running refresh is not mistaken for a stuck one while the playlist is fresh', async () => {
        await refresh(async () => [{ id: 1 }]);

        const slow = deferred();
        const running = refresh(() => slow.promise);
        expect(cache.isPlaylistRefreshing()).toBe(true);

        const second = jest.fn(async () => []);
        const joined = refresh(second);
        slow.resolve([{ id: 2 }]);
        await Promise.all([running, joined]);

        expect(second).not.toHaveBeenCalled();
        expect(cache.getPlaylistCache().cache).toEqual([{ id: 2 }]);
        expect(cache.isPlaylistRefreshing()).toBe(false);
    });

    test('a refresh that was given up on does not disturb the next one', async () => {
        const slow = deferred();
        const abandoned = refresh(() => slow.promise);
        cache.resetRefreshState();

        const next = deferred();
        const running = refresh(() => next.promise);

        // Finishes first: better than nothing, and the newer refresh stays registered
        slow.resolve([{ id: 'old' }]);
        await abandoned;
        expect(cache.getPlaylistCache().cache).toEqual([{ id: 'old' }]);
        expect(cache.isPlaylistRefreshing()).toBe(true);

        next.resolve([{ id: 'new' }]);
        await running;
        expect(cache.getPlaylistCache().cache).toEqual([{ id: 'new' }]);
        expect(cache.isPlaylistRefreshing()).toBe(false);
    });

    test('an outdated refresh does not overwrite a newer playlist', async () => {
        const slow = deferred();
        const abandoned = refresh(() => slow.promise);
        cache.resetRefreshState();
        await refresh(async () => [{ id: 'new' }]);

        slow.resolve([{ id: 'old' }]);
        await abandoned;

        expect(cache.getPlaylistCache().cache).toEqual([{ id: 'new' }]);
    });

    test('a failed refresh keeps the playlist and rejects for nobody', async () => {
        await refresh(async () => [{ id: 1 }]);

        const failing = async () => {
            throw new Error('boom');
        };
        await expect(Promise.all([refresh(failing), refresh(failing)])).resolves.toBeDefined();

        expect(cache.getPlaylistCache().cache).toEqual([{ id: 1 }]);
    });

    test('onRefresh runs after a successful refresh only, and survives a failing callback', async () => {
        const seen = [];
        cache.onRefresh(() => {
            throw new Error('callback failed');
        });
        const unsubscribe = cache.onRefresh(({ items }) =>
            seen.push([items, cache.getPlaylistCache().cache.length])
        );

        await refresh(async () => [{ id: 1 }, { id: 2 }]);
        await refresh(async () => {
            throw new Error('boom');
        });
        expect(seen).toEqual([[2, 2]]);

        unsubscribe();
        await refresh(async () => []);
        expect(seen).toHaveLength(1);
    });
});
