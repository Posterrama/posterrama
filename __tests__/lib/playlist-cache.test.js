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

    describe('trying again after a failure', () => {
        const SECOND = 1000;
        const failed = { media: [], errors: [{ source: 'Home', message: 'down' }] };
        const wait = seconds => jest.advanceTimersByTimeAsync(seconds * SECOND);
        let answer;
        let asked;

        beforeEach(() => {
            jest.useFakeTimers();
            asked = [];
            answer = failed;
            cache.enableRefreshRetries(() => cache.refreshPlaylistCache({ reason: 'retry' }));
        });
        afterEach(() => {
            cache.stopRefreshRetries();
            jest.useRealTimers();
        });
        const start = () =>
            refresh(async ({ onlyFailed }) => {
                asked.push(onlyFailed);
                if (answer instanceof Error) throw answer;
                return answer;
            });

        test('after 15 seconds, then less often up to 2 minutes, until it works', async () => {
            await start();
            expect(asked).toEqual([false]);
            for (const seconds of [15, 30, 60, 120, 120]) {
                const before = asked.length;
                await wait(seconds - 1);
                expect(asked).toHaveLength(before);
                await wait(1);
                expect(asked).toHaveLength(before + 1);
            }
            expect(asked.slice(1).every(Boolean)).toBe(true);

            answer = { media: [{ id: 1 }], errors: [] };
            await wait(120);
            const done = asked.length;
            expect(cache.getPlaylistCache().cache).toEqual([{ id: 1 }]);
            await wait(3600);
            expect(asked).toHaveLength(done);
        });

        test('and remembers since when a source fails', async () => {
            jest.setSystemTime(1000000);
            await start();
            const since = () => cache.getPlaylistCache().errors.map(error => error.since);
            expect(since()).toEqual([1000000]);
            await wait(15);
            expect(since()).toEqual([1000000]);

            answer = { media: [{ id: 1 }], errors: [] };
            await wait(30);
            answer = failed;
            jest.setSystemTime(9000000);
            await start();
            expect(since()).toEqual([9000000]);
        });

        test('also after a refresh that failed altogether', async () => {
            answer = new Error('boom');
            await start();
            await wait(15);
            expect(asked).toHaveLength(2);
        });

        test('not for a few titles that cannot be read', async () => {
            answer = {
                media: [{ id: 1 }],
                errors: [{ source: 'Home', message: 'x', minor: true }],
            };
            await start();
            await wait(3600);
            expect(asked).toHaveLength(1);
            expect(cache.getPlaylistCache().errors).toHaveLength(1);
        });

        test('not while a refresh runs, and not after shutdown', async () => {
            await start();
            const slow = deferred();
            const running = refresh(() => slow.promise);
            await wait(600);
            expect(asked).toHaveLength(1);
            slow.resolve(failed);
            await running;

            cache.stopRefreshRetries();
            await wait(600);
            expect(asked).toHaveLength(1);
            expect(jest.getTimerCount()).toBe(0);
        });
    });

    test('settings saved during a refresh lead to one more refresh, that waiters wait for', async () => {
        const seen = [];
        cache.onRefresh(({ reason, changed }) => seen.push([reason, changed]));
        const slow = deferred();
        let titles = 'old settings';
        let running = 0;
        const read = async () => {
            expect(++running).toBe(1);
            const id = titles;
            if (id === 'old settings') await slow.promise;
            running--;
            return [{ id }];
        };
        const first = refresh(read);
        await Promise.resolve();
        titles = 'new settings';
        const saved = [
            cache.refreshPlaylistCache({ reason: 'settings' }),
            cache.refreshPlaylistCache({ reason: 'settings' }),
        ];
        slow.resolve();
        await Promise.all([first, ...saved]);
        expect(cache.getPlaylistCache().cache).toEqual([{ id: 'new settings' }]);
        expect(seen).toEqual([
            ['refresh', true],
            ['settings', true],
        ]);
    });

    test('files that are added while the library is being read are read as well', async () => {
        const slow = deferred();
        let files = ['one'];
        let reads = 0;
        const read = async () => {
            const found = files.map(id => ({ id }));
            if (++reads === 1) await slow.promise;
            return found;
        };
        const first = refresh(read);
        await Promise.resolve();
        files = ['one', 'two'];
        const added = cache.refreshPlaylistCache({ reason: 'files' });
        slow.resolve();
        await Promise.all([first, added]);
        expect(cache.getPlaylistCache().cache).toHaveLength(2);
        expect(reads).toBe(2);
    });
});
