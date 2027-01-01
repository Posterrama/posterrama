/**
 * A tiny Plex server with a made-up library: films, albums and a poster for each. Answers what
 * Posterrama asks a real one, over HTTP.
 */
const http = require('http');
const sharp = require('sharp');

const FILMS = ['The Paper Moon Hotel', 'Seven Quiet Trains', 'A Lighthouse for Two'].map(
    (title, index) => ({
        ratingKey: String(101 + index),
        key: `/library/metadata/${101 + index}`,
        type: 'movie',
        title,
        year: 2001 + index,
        summary: `${title} is a made-up film.`,
        tagline: 'It never existed',
        rating: 8.1,
        duration: 6000000,
        contentRating: 'PG',
        thumb: `/library/metadata/${101 + index}/thumb/1`,
        art: `/library/metadata/${101 + index}/art/1`,
        addedAt: 1700000000 + index,
        Genre: [{ tag: index ? 'Drama' : 'Comedy' }],
        Media: [{ width: 3840, height: 2160, videoResolution: '4k', Part: [] }],
    })
);
const ALBUMS = [
    ['Songs for Empty Rooms', 'The Paper Boats', 'Rock'],
    ['Slow Weather', 'Ada Quill Trio', 'Jazz'],
    ['Copper Tides', 'The Paper Boats', 'Rock'],
].map(([title, parentTitle, genre], index) => ({
    ratingKey: String(201 + index),
    key: `/library/metadata/${201 + index}/children`,
    type: 'album',
    title,
    parentTitle,
    parentKey: `/library/metadata/${301 + index}`,
    parentRatingKey: String(301 + index),
    year: 1990 + index,
    userRating: 8,
    thumb: `/library/metadata/${201 + index}/thumb/1`,
    Genre: [{ tag: genre }],
}));
const SECTIONS = [
    { key: '1', type: 'movie', title: 'Films', items: FILMS },
    { key: '2', type: 'artist', title: 'Music', items: ALBUMS },
];

/** The plain colour of a poster, to recognise it in a picture of a page */
const posterColor = id => ({ r: (Number(id) * 47) % 200, g: 90, b: (Number(id) * 83) % 200 });

/** What a playlist has of a title: a film itself, two episodes of a series, two songs of an album */
const partsOf = item => {
    const parts = { show: 'episode', album: 'track' }[item.type];
    if (!parts) return [item];
    const parent = parts === 'track' ? 'parentRatingKey' : 'grandparentRatingKey';
    return [1, 2].map(n => ({
        ratingKey: `${item.ratingKey}00${n}`,
        type: parts,
        title: `Part ${n}`,
        [parent]: item.ratingKey,
    }));
};

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Returns { server, env, url, asked, play, stop }: server is its entry for mediaServers, env its
 * token, and play(film, more) puts a film on; play() stops it, and playAll([[film, more]]) puts
 * several on. `player` in more is { id, name }.
 * `picture(id, wide)` can give other pictures than plain colours.
 *
 * For a test that takes long: other `sections`, `jpeg(id, wide)` for posters that are sent as they
 * are, and `keepAsked: false` to not remember every request. With `setTrouble` the server gets
 * problems: `{ slowMs }` answers late, `{ status }` answers with an error (with `only` for some
 * addresses), `{ silent: true }` never answers. disconnect() and connect() make it disappear and return at the same address.
 * `trailer` is a video that the first film has with it.
 *
 * `collections` are { id, title, section, items, smart }, with the titles themselves as items, and
 * `playlists` { id, title, items, smart, type }: of a series they have two episodes, of an album two
 * songs. Both can be changed afterwards in what this returns.
 * @param {{collections?: any[], playlists?: any[], films?: any[], sections?: any[], picture?: Function, jpeg?: (id: string, wide: boolean) => Buffer, keepAsked?: boolean, trailer?: Buffer}} [options]
 */
async function startFakePlex({
    films = FILMS,
    sections = SECTIONS.map(one => (one.key === '1' ? { ...one, items: films } : one)),
    picture: other,
    jpeg,
    keepAsked = true,
    trailer,
    collections = [],
    playlists = [],
} = {}) {
    const EXTRA = '/library/metadata/900';
    if (trailer)
        sections = sections.map(one => ({
            ...one,
            items: one.items.map((item, i) =>
                i || item.type !== 'movie' ? item : { ...item, primaryExtraKey: EXTRA }
            ),
        }));
    const posters = {};
    let playing = [];
    const poster = async (id, wide) => {
        if (jpeg) return jpeg(id, wide);
        const own = other?.(id, wide);
        if (own) return (posters[`${id}${wide}`] ||= await sharp(own).jpeg().toBuffer());
        const create = {
            width: wide ? 1280 : 400,
            height: wide ? 720 : 600,
            channels: /** @type {3} */ (3),
            background: posterColor(id),
        };
        return (posters[`${id}${wide}`] ||= await sharp({ create }).jpeg().toBuffer());
    };
    const asked = [];
    /** @type {{ slowMs?: number, status?: number, silent?: boolean, only?: RegExp } | null} */
    let trouble = null;
    const listener = http.createServer(async (req, res) => {
        const { pathname, searchParams } = new URL(String(req.url), 'http://plex');
        if (keepAsked) asked.push(req.url);
        if (trouble?.silent) return;
        if (trouble?.slowMs) await wait(trouble.slowMs);
        if (trouble?.status && (!trouble.only || trouble.only.test(pathname)))
            return res.writeHead(trouble.status).end('Made-up problem');
        const container = more => {
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ MediaContainer: { machineIdentifier: 'made-up', ...more } }));
        };
        const picture = /(?:metadata\/(\d+)\/(thumb|art))/.exec(
            searchParams.get('url') || pathname
        );
        if (picture) {
            res.setHeader('content-type', 'image/jpeg');
            return res.end(await poster(picture[1], picture[2] === 'art'));
        }
        if (trailer && pathname === EXTRA) {
            const media = (height, id) => ({
                height,
                Part: [{ key: `/library/parts/${id}/a.mp4` }],
            });
            const Metadata = [{ subtype: 'trailer', Media: [media(2160, 9), media(1080, 1)] }];
            return container({ size: 1, Metadata });
        }
        if (trailer && pathname === '/library/parts/1/a.mp4') {
            if (req.headers['x-plex-token'] !== 'made-up-plex-token')
                return res.writeHead(401).end();
            const [, from, to] = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '') || [];
            const part = trailer.subarray(Number(from) || 0, to ? Number(to) + 1 : undefined);
            res.writeHead(from ? 206 : 200, {
                'content-type': 'video/mp4',
                'content-length': part.length,
                ...(from && {
                    'content-range': `bytes ${from}-${Number(from) + part.length - 1}/${trailer.length}`,
                }),
            });
            return res.end(part);
        }
        /** A list in pages, as Plex gives any list */
        const paged = all => {
            const start = Number(searchParams.get('X-Plex-Container-Start')) || 0;
            const size = Number(searchParams.get('X-Plex-Container-Size') || 1000);
            const Metadata = all.slice(start, start + size);
            return container({ size: Metadata.length, totalSize: all.length, Metadata });
        };
        const listed = /^\/(library\/collections|playlists)\/(\w+)\/(children|items)$/.exec(
            pathname
        );
        if (listed) {
            const all = listed[1] === 'playlists' ? playlists : collections;
            const list = all.find(one => one.id === listed[2]);
            if (!list) return res.writeHead(404).end();
            return paged(all === playlists ? list.items.flatMap(partsOf) : list.items);
        }
        if (pathname === '/playlists')
            return paged(
                playlists
                    .filter(({ type = 'video' }) => type === searchParams.get('playlistType'))
                    .map(({ id, title, items, smart = false, type = 'video' }) => ({
                        ratingKey: id,
                        key: `/playlists/${id}/items`,
                        type: 'playlist',
                        playlistType: type,
                        title,
                        smart,
                        leafCount: items.flatMap(partsOf).length,
                    }))
            );
        const [, sectionKey, what] = /^\/library\/sections\/(\d+)\/(\w+)/.exec(pathname) || [];
        const section = sections.find(one => one.key === sectionKey);
        if (section && what === 'collections')
            return paged(
                collections
                    .filter(one => (one.section || '1') === sectionKey)
                    .map(({ id, title, items, smart = false }) => ({
                        ratingKey: id,
                        key: `/library/collections/${id}/children`,
                        type: 'collection',
                        subtype: section.type,
                        title,
                        smart,
                        childCount: items.length,
                    }))
            );
        if (section && what === 'genre') {
            const tags = [...new Set(section.items.map(item => item.Genre[0].tag))];
            return container({
                Directory: tags.map(tag => ({ key: tag, title: tag, type: 'genre' })),
            });
        }
        if (section && what === 'onDeck')
            return paged(section.items.filter(item => item.viewOffset));
        if (section) {
            const actor = searchParams.get('actor');
            if (actor)
                return paged(
                    section.items.filter(item => item.Role?.some(one => String(one.id) === actor))
                );
            const genre = searchParams.get('genre');
            const all = section.items.filter(item => !genre || item.Genre[0].tag === genre);
            return paged(all);
        }
        if (pathname.startsWith('/library/sections'))
            return container({
                size: sections.length,
                Directory: sections.map(({ items: _items, ...directory }) => directory),
            });
        if (pathname.startsWith('/library/metadata/')) {
            const ids = pathname.split('/')[3].split(',');
            const Metadata = sections
                .flatMap(one => one.items)
                .filter(item => ids.includes(item.ratingKey));
            return container({ size: Metadata.length, Metadata });
        }
        if (pathname === '/search') {
            const word = String(searchParams.get('query')).toLowerCase();
            const Metadata = sections
                .flatMap(one => one.items)
                .filter(item => item.title.toLowerCase().includes(word));
            return container({ size: Metadata.length, Metadata });
        }
        if (pathname === '/devices')
            return container({
                Device: [
                    { id: 5, name: 'Bedroom', platform: 'tvOS', clientIdentifier: 'made-up-bed' },
                    { id: 6, name: 'Old phone', platform: 'iOS', clientIdentifier: 'made-up-old' },
                ],
            });
        if (pathname === '/status/sessions/history/all')
            return container({
                Metadata: [{ deviceID: 5, viewedAt: Math.round(Date.now() / 1000) - 86400 }],
            });
        if (pathname === '/status/sessions')
            return container({ size: playing.length, Metadata: playing });
        return container({ friendlyName: 'Made-up Plex', ownerFeatures: '', version: '1.40.0' });
    });
    const connect = (port = 0) =>
        new Promise(resolve => listener.listen(port, '127.0.0.1', () => resolve(undefined)));
    await connect();
    const { port } = /** @type {import('net').AddressInfo} */ (listener.address());
    const stop = () => {
        const closed = new Promise(resolve => listener.close(resolve));
        listener.closeAllConnections();
        return closed;
    };
    const put = (film, { state = 'playing', at = 0, user = 'ada', player } = {}) => ({
        ...film,
        sessionKey: '1',
        viewOffset: at,
        librarySectionTitle: sections.find(one => one.items.includes(film))?.title,
        User: { id: '1', title: user },
        Player: {
            state,
            title: player?.name || 'Projector',
            machineIdentifier: player?.id || 'made-up',
        },
        Session: { id: 'made-up' },
    });
    return {
        url: `http://127.0.0.1:${port}`,
        asked,
        collections,
        playlists,
        server: {
            name: 'Home',
            type: 'plex',
            enabled: true,
            hostname: '127.0.0.1',
            port,
            tokenEnvVar: 'PLEX_TOKEN',
            movieLibraryNames: ['Films'],
            showLibraryNames: [],
            musicLibraryNames: ['Music'],
        },
        env: { PLEX_TOKEN: 'made-up-plex-token' },
        play: (film, more) => {
            playing = film ? [put(film, more)] : [];
        },
        playAll: list => {
            playing = list.map(([film, more]) => put(film, more));
        },
        setTrouble: (/** @type {typeof trouble} */ next) => {
            // What is waiting for an answer that never comes
            if (trouble?.silent) listener.closeAllConnections();
            trouble = next;
        },
        disconnect: stop,
        connect: () => connect(port),
        stop,
    };
}

module.exports = { ALBUMS, FILMS, posterColor, startFakePlex };
