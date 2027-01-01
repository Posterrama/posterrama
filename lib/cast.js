/**
 * Who plays in a film or series, and in which other titles at home: for "Where do I know this face
 * from?" in the app on the phone.
 */

const logger = require('../utils/logger');
const { homeOf } = require('./play');
const { isArtworkUrl } = require('../routes/helpers/image-origin');
const {
    askPlex,
    askJellyfin,
    plexParts,
    jellyfinParts,
    jellyfinViewer,
    imageOf,
    plexTile,
    jellyfinTile,
} = require('./home-library');

// The names after these are hardly ever the face that somebody means
const MOST_PEOPLE = 16;
const MOST_TITLES = 40;
const AT_ONCE = 6;
// Somebody waits for this with the phone in the hand
const WAIT_MS = 6000;
const KEEP = 30;
const FOUND_FOR_MS = 15 * 60 * 1000;

const byNewest = (a, b) =>
    Number(b.isSeen) - Number(a.isSeen) ||
    (b.year || 0) - (a.year || 0) ||
    (a.key < b.key ? -1 : 1);

/** Asked when the first one needs it, so that a failure always arrives somewhere */
const onlyOnce = ask => {
    let answer;
    return () => (answer ||= ask());
};

/** One person can have two parts in a film */
function once(people) {
    const found = new Map();
    for (const one of people) {
        const before = found.get(one.id);
        if (!before) found.set(one.id, one);
        else if (one.role && !before.role.split(' / ').includes(one.role))
            before.role = [before.role, one.role].filter(Boolean).join(' / ');
    }
    return [...found.values()].slice(0, MOST_PEOPLE);
}

const readers = {
    async plex({ server, id }) {
        const [item] = [(await askPlex(server, `/library/metadata/${id}`)).Metadata].flat();
        if (!item?.title) return null;
        const photo = path => {
            if (!path) return null;
            if (!/^https?:/i.test(path)) return imageOf(server, path);
            // Not from a website that the image route does not read
            return isArtworkUrl(path, [server]) ? `/image?url=${encodeURIComponent(path)}` : null;
        };
        const people = [item.Role]
            .flat()
            .filter(one => one?.tag && /^\d+$/.test(one.id))
            .map(one => ({
                id: String(one.id),
                name: String(one.tag),
                role: String(one.role || ''),
                photoUrl: photo(String(one.thumb || '')),
            }));
        const parts = onlyOnce(() => plexParts(server));
        return {
            item: plexTile(server, item),
            people,
            titlesOf: async person => {
                const lists = await Promise.all(
                    (await parts()).map(part =>
                        askPlex(
                            server,
                            `/library/sections/${part.id}/all?type=${part.kind === 'movie' ? 1 : 2}` +
                                `&actor=${person}&X-Plex-Container-Start=0&X-Plex-Container-Size=${MOST_TITLES}`
                        )
                    )
                );
                return lists
                    .flatMap(one => one.Metadata || [])
                    .map(one => ({
                        ...plexTile(server, one),
                        isSeen: Number(one.viewCount) > 0 || Number(one.viewedLeafCount) > 0,
                    }));
            },
        };
    },

    async jellyfin({ server, id }, getJellyfinClient) {
        const client = await getJellyfinClient(server);
        const IncludeItemTypes = 'Movie,Series';
        const found = await askJellyfin(client, '/Items', {
            Ids: id,
            IncludeItemTypes,
            Recursive: true,
            Fields: 'People',
        });
        const item = found?.Items?.[0];
        if (!item?.Name) return null;
        const people = (item.People || [])
            .filter(one => one?.Type === 'Actor' && one.Id && one.Name)
            .map(one => ({
                id: String(one.Id),
                name: String(one.Name),
                role: String(one.Role || ''),
                photoUrl: one.PrimaryImageTag
                    ? imageOf(server, `/Items/${one.Id}/Images/Primary`)
                    : null,
            }));
        const about = onlyOnce(() =>
            Promise.all([jellyfinParts(client, server), jellyfinViewer(client)])
        );
        return {
            item: jellyfinTile(server, item),
            people,
            titlesOf: async person => {
                const [parts, viewer] = await about();
                const lists = await Promise.all(
                    parts.map(part =>
                        askJellyfin(client, '/Items', {
                            PersonIds: person,
                            ParentId: part.id,
                            IncludeItemTypes,
                            Recursive: true,
                            Limit: MOST_TITLES,
                            ...(viewer && { UserId: viewer }),
                        })
                    )
                );
                return lists
                    .flatMap(one => one?.Items || [])
                    .map(one => ({
                        ...jellyfinTile(server, one),
                        isSeen: one.UserData?.Played === true || one.UserData?.PlayCount > 0,
                    }));
            },
        };
    },
};

/**
 * @param {Object} deps
 * @param {any} deps.config
 * @param {(server: any) => Promise<any>} deps.getJellyfinClient
 * @param {() => any[]|null} deps.getTitles - The playlist
 * @param {number} [deps.waitMs]
 */
function createCast({ config, getJellyfinClient, getTitles, waitMs = WAIT_MS }) {
    /** @type {Map<string, {until: number, answer: any}>} */
    const kept = new Map();

    async function read(key) {
        const place = homeOf(config, getTitles(), key);
        const found = place && (await readers[place.type](place, getJellyfinClient));
        if (!found) return { title: '', people: [] };
        const { item } = found;
        // The same film can be there twice, in two qualities
        const isSelf = one =>
            one.key === item.key || (one.title === item.title && one.year === item.year);
        const people = once(found.people).map(one => ({
            ...one,
            /** Not known when the server was too slow
             * @type {any[]|null} */
            titles: null,
        }));
        const end = Date.now() + waitMs;
        const waiting = [...people];
        const work = async () => {
            for (let one = waiting.shift(); one && Date.now() < end; one = waiting.shift())
                try {
                    const all = new Map((await found.titlesOf(one.id)).map(two => [two.key, two]));
                    one.titles = [...all.values()].filter(two => !isSelf(two)).sort(byNewest);
                } catch (error) {
                    logger.debug('[Cast] Could not look for other titles', {
                        error: error?.message,
                    });
                }
        };
        let timer;
        await Promise.race([
            Promise.all(Array.from({ length: AT_ONCE }, work)),
            new Promise(resolve => (timer = setTimeout(resolve, waitMs))),
        ]);
        clearTimeout(timer);
        // What still comes in does not change an answer that was given
        return { title: item.title, people: people.map(one => ({ ...one })) };
    }

    /**
     * @param {string} key - As in /get-media
     * @returns {Promise<{title: string, people: any[]}>} Nobody when it is not known
     */
    return async function castOf(key) {
        const before = kept.get(key);
        if (before && before.until > Date.now()) return before.answer;
        const answer = await read(key);
        kept.delete(key);
        if (answer.people.length && answer.people.every(one => one.titles)) {
            kept.set(key, { until: Date.now() + FOUND_FOR_MS, answer });
            if (kept.size > KEEP) kept.delete(kept.keys().next().value ?? '');
        }
        return answer;
    };
}

module.exports = { createCast };
