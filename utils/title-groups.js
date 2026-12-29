/**
 * Collections and playlists of a media server as the choice of what to show. How a server lists
 * them is in plex-groups.js and jellyfin-groups.js; what is done with the list is the same.
 *
 * @typedef {object} Group
 * @property {'collection'|'playlist'|'musicPlaylist'} kind
 * @property {string} name
 * @property {number} [count] - Number of titles, when the list already tells
 * @property {() => Promise<string[]>} titles - The ids of its titles in the library. Asks once
 *
 * @typedef {{groups: Group[], errors: Error[]}} Listing - errors: what could not be read
 */
const { mapLimit } = require('./map-limit');

const AT_ONCE = 4;

/** Where a server in the settings keeps the chosen names */
const SETTINGS = { collection: 'collectionNames', playlist: 'playlistNames' };

const namesIn = value => (Array.isArray(value) ? value.map(String).filter(Boolean) : []);

/** The collections and playlists that are chosen for films and series: [{ kind, name }] */
const chosenGroups = server =>
    Object.entries(SETTINGS).flatMap(([kind, key]) =>
        namesIn(server?.[key]).map(name => ({ kind, name }))
    );

/** Remembers the answer of a request; a failure is asked again */
function once(ask) {
    let answer;
    return () =>
        (answer ||= ask().catch(error => {
            answer = undefined;
            throw error;
        }));
}

/**
 * The titles in the chosen collections and playlists. Never rejects.
 * @param {Array<{kind: string, name: string}>} chosen
 * @param {(kinds: string[]) => Promise<Listing>} list
 * @returns {Promise<{ids: Set<string>, missing: Array<{kind: string, name: string}>, errors: Error[]}|null>}
 *   null when nothing is chosen, so everything may come by. missing: no longer on the server
 */
async function titlesInChosen(chosen, list) {
    if (chosen.length === 0) return null;
    const ids = new Set();
    try {
        const { groups, errors: unread } = await list([...new Set(chosen.map(one => one.kind))]);
        const errors = [...unread];
        const of = one => {
            const same = groups.filter(({ kind }) => kind === one.kind);
            const exact = same.filter(({ name }) => name === one.name);
            // As with libraries, capitals make no difference
            return exact.length
                ? exact
                : same.filter(({ name }) => name.toLowerCase() === one.name.toLowerCase());
        };
        await mapLimit(chosen.flatMap(of), AT_ONCE, async group => {
            try {
                for (const id of await group.titles()) ids.add(id);
            } catch (error) {
                errors.push(new Error(`${group.name}: ${error.message}`));
            }
        });
        // After a failure it is not known what is gone
        const missing = unread.length ? [] : chosen.filter(one => of(one).length === 0);
        return { ids, missing, errors };
    } catch (error) {
        return { ids, missing: [], errors: [error] };
    }
}

/**
 * What there is to choose from, with the number of titles. Groups with the same name are one choice.
 * @param {Listing} listing
 * @param {number} [withinMs] - After this long the numbers that are not known yet are left out
 * @returns {Promise<{collections: object[], playlists: object[], musicPlaylists: object[], partial: boolean}>}
 */
async function describeGroups({ groups, errors }, withinMs = 15000) {
    const counts = new Map();
    let isLate = false;
    const counting = mapLimit(groups, AT_ONCE, async group => {
        if (isLate) return;
        const count = group.count ?? (await group.titles().catch(() => null))?.length;
        if (!isLate && count !== undefined) counts.set(group, count);
    });
    await within(counting, withinMs);
    isLate = true;
    const choices = kind => {
        const found = new Map();
        for (const group of groups.filter(one => one.kind === kind)) {
            const { name } = group;
            const before = found.has(name) ? found.get(name).count : 0;
            const count = counts.has(group) ? before + counts.get(group) : undefined;
            found.set(name, { name, count: Number.isFinite(count) ? count : undefined });
        }
        return [...found.values()].sort((a, b) =>
            a.name.localeCompare(b.name, undefined, { numeric: true })
        );
    };
    return {
        collections: choices('collection'),
        playlists: choices('playlist'),
        musicPlaylists: choices('musicPlaylist'),
        partial: errors.length > 0,
    };
}

/** Wait for something, but not longer than this */
async function within(promise, ms) {
    let timer;
    await Promise.race([
        promise,
        new Promise(resolve => {
            timer = setTimeout(resolve, ms);
        }),
    ]);
    clearTimeout(timer);
}

module.exports = { AT_ONCE, namesIn, chosenGroups, once, titlesInChosen, describeGroups, within };
