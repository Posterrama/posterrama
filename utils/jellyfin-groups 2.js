/**
 * The collections (box sets) and playlists of a Jellyfin or Emby server.
 */
const { AT_ONCE, once } = require('./title-groups');
const { mapLimit } = require('./map-limit');

const PAGE_SIZE = 1000;
const TYPES = { collection: 'BoxSet', playlist: 'Playlist' };

/** Not for this key or this user, which says nothing about the server */
const isRefusal = error => [400, 401, 403, 404].includes(error?.response?.status);

/** The title in the library that something on a list belongs to: a film or a series */
const titleOf = item => (['Season', 'Episode'].includes(item.Type) ? item.SeriesId : item.Id);

/**
 * @param {any} client - JellyfinHttpClient
 */
function jellyfinGroups(client) {
    const readAll = async params => {
        const items = [];
        for (let total = 1; items.length < total;) {
            const page = await client.retryRequest(
                async () =>
                    (
                        await client.http.get('/Items', {
                            params: {
                                EnableImages: false,
                                EnableUserData: false,
                                SortBy: 'SortName',
                                ...params,
                                StartIndex: items.length,
                                Limit: PAGE_SIZE,
                            },
                        })
                    ).data
            );
            if (!Array.isArray(page?.Items)) throw new Error('Unreadable answer from Jellyfin');
            items.push(...page.Items);
            total = page.Items.length ? Number(page.TotalRecordCount) || 0 : 0;
        }
        return items;
    };

    /** Somebody who may see everything: a collection has titles for a user, not for a key */
    const user = once(async () => {
        try {
            const { data } = await client.http.get('/Users');
            const able = (Array.isArray(data) ? data : []).filter(one => !one?.Policy?.IsDisabled);
            const admins = able.filter(one => one?.Policy?.IsAdministrator);
            const best = admins.find(one => one.Policy.EnableAllFolders !== false) || admins[0];
            const id = (best || able[0])?.Id;
            if (id) return String(id);
        } catch (_) {
            // The key of somebody who may not see the users
        }
        return client.getCurrentUserId();
    });

    /** The first way of asking that gives anything; servers differ in which one does */
    const firstOf = async ways => {
        let failure = null;
        let hasAnswered = false;
        for (const way of ways) {
            const params = await way();
            if (!params) continue;
            try {
                const items = await readAll(params);
                if (items.length > 0) return items;
                hasAnswered = true;
            } catch (error) {
                if (!isRefusal(error)) throw error;
                failure = error;
            }
        }
        if (failure && !hasAnswered) throw failure;
        return [];
    };

    const asUser = async params => {
        const UserId = await user();
        return UserId ? { ...params, UserId } : null;
    };

    const titlesIn = id =>
        once(async () => {
            const params = { ParentId: id, IncludeItemTypes: 'Movie,Series,Season,Episode' };
            const items = await firstOf([
                () => asUser(params),
                // A playlist of somebody else
                async () => ({ ...params, Recursive: true }),
            ]);
            return [...new Set(items.map(titleOf).filter(Boolean).map(String))];
        });

    const listers = Object.fromEntries(
        Object.entries(TYPES).map(([kind, type]) => [
            kind,
            once(async () => {
                const params = { IncludeItemTypes: type, Recursive: true };
                const found = await firstOf([async () => params, () => asUser(params)]);
                return found
                    .filter(one => one.Id && one.Name && one.MediaType !== 'Audio')
                    .map(one => ({
                        kind: /** @type {'collection'|'playlist'} */ (kind),
                        name: String(one.Name),
                        id: String(one.Id),
                        titles: titlesIn(one.Id),
                    }));
            }),
        ])
    );

    /**
     * @param {string[]} kinds
     * @returns {Promise<import('./title-groups').Listing>}
     */
    const list = async kinds => {
        const errors = [];
        const lists = await Promise.all(
            kinds
                .filter(kind => listers[kind])
                .map(kind =>
                    listers[kind]().catch(error => {
                        errors.push(error);
                        return [];
                    })
                )
        );
        return { groups: lists.flat(), errors };
    };

    /**
     * The collections that each title is in: Jellyfin does not tell that with the title itself.
     * `names` is filled while `done` is waited for, so that a slow server holds nothing up.
     */
    const byTitle = () => {
        /** @type {Map<string, Array<{name: string, id: string}>>} */
        const names = new Map();
        const read = async () => {
            const { groups } = await list(['collection']);
            await mapLimit(groups, AT_ONCE, async group => {
                const { name, id } = /** @type {any} */ (group);
                for (const title of await group.titles().catch(() => [])) {
                    if (!names.has(title)) names.set(title, []);
                    names.get(title)?.push({ name, id });
                }
            });
        };
        return { names, done: read() };
    };

    return { list, byTitle };
}

module.exports = { jellyfinGroups };
