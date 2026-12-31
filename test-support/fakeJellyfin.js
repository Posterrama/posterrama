/**
 * A tiny Jellyfin server with a made-up library: films, series, collections, playlists and a poster
 * for each. Answers what Posterrama asks a real one, over HTTP.
 */
const http = require('http');
const sharp = require('sharp');

const make = (Type, first, titles) =>
    titles.map((Name, index) => ({
        Id: `${first + index}`.padStart(32, 'a'),
        Name,
        Type,
        ProductionYear: 2001 + index,
        Overview: `${Name} is made up.`,
        CommunityRating: 7.5,
        OfficialRating: 'PG',
        Genres: [index ? 'Drama' : 'Comedy'],
        ImageTags: { Primary: 'one' },
        BackdropImageTags: ['two'],
        DateCreated: '2024-01-01T00:00:00Z',
        MediaSources: [{ MediaStreams: [{ Type: 'Video', Width: 3840, Height: 2160 }] }],
    }));
const FILMS = make('Movie', 101, ['The Glass Orchard', 'Nine Winters', 'A Bell for Marrow Hill']);
const SHOWS = make('Series', 401, ['The Tin Harbour', 'Lamps of Quill Street']);
const API_KEY = 'made-up-jellyfin-key';

/** What a playlist has of a title: a film itself, two episodes of a series */
const partsOf = item =>
    item.Type === 'Series'
        ? [1, 2].map(n => ({
              Id: `${item.Id}${n}`,
              Name: `Part ${n}`,
              Type: 'Episode',
              SeriesId: item.Id,
          }))
        : [item];

/**
 * Returns { server, env, url, asked, collections, playlists, setTrouble, stop }: server is its entry
 * for mediaServers and env its key.
 *
 * `collections` are { id, title, items } and `playlists` { id, title, items, owner, type }, with the
 * titles themselves as items; both can be changed afterwards. As with a real one, a list without
 * Recursive is empty for a key without a user, and somebody else's playlist is empty for a user.
 * setTrouble(status) answers everything with that; setTrouble() ends it.
 * @param {{films?: any[], shows?: any[], collections?: any[], playlists?: any[], picture?: Function, keepAsked?: boolean}} [options]
 */
async function startFakeJellyfin({
    films = FILMS,
    shows = SHOWS,
    collections = [],
    playlists = [],
    picture,
    keepAsked = true,
} = {}) {
    const folders = [
        { ItemId: 'f1', Name: 'Films', CollectionType: 'movies', items: films },
        { ItemId: 'f2', Name: 'Series', CollectionType: 'tvshows', items: shows },
        { ItemId: 'f3', Name: 'Collections', CollectionType: 'boxsets', items: [] },
    ];
    const users = [
        { Id: 'guest', Name: 'Guest', Policy: { IsAdministrator: false, IsDisabled: false } },
        { Id: 'ada', Name: 'Ada', Policy: { IsAdministrator: true, EnableAllFolders: true } },
    ];
    const asked = [];
    const posters = {};
    let trouble = 0;

    const poster = async (id, wide) => {
        const own = picture?.(id, wide);
        const create = {
            width: wide ? 1280 : 400,
            height: wide ? 720 : 600,
            channels: /** @type {3} */ (3),
            background: { r: (Number(id.slice(-3)) * 47) % 200, g: 60, b: 120 },
        };
        return (posters[`${id}${wide}`] ||= await sharp(own || { create })
            .jpeg()
            .toBuffer());
    };

    const itemsFor = params => {
        const ids = params.get('Ids')?.split(',');
        if (ids) return folders.flatMap(one => one.items).filter(one => ids.includes(one.Id));
        const parent = params.get('ParentId');
        const types = (params.get('IncludeItemTypes') || '').split(',').filter(Boolean);
        const isRecursive = params.get('Recursive') === 'true';
        const user = params.get('UserId');
        const ofType = all => all.filter(one => !types.length || types.includes(one.Type));
        const folder = folders.find(one => one.ItemId === parent);
        if (folder) return ofType(folder.items);
        const box = collections.find(one => one.id === parent);
        const playlist = playlists.find(one => one.id === parent);
        if (box || playlist) {
            if (user && playlist && (playlist.owner || 'ada') !== user) return [];
            if (!user && !isRecursive) return [];
            return ofType((box || playlist).items.flatMap(playlist ? partsOf : one => one));
        }
        if (parent) return [];
        if (types[0] === 'BoxSet')
            return collections.map(({ id, title }) => ({ Id: id, Name: title, Type: 'BoxSet' }));
        if (types[0] === 'Playlist')
            return playlists
                .filter(one => !user || (one.owner || 'ada') === user)
                .map(({ id, title, type = 'Video' }) => ({
                    Id: id,
                    Name: title,
                    Type: 'Playlist',
                    MediaType: type,
                }));
        return ofType([...films, ...shows]);
    };

    const listener = http.createServer(async (req, res) => {
        const { pathname, searchParams } = new URL(String(req.url), 'http://jellyfin');
        if (keepAsked) asked.push(`${req.method} ${req.url}`);
        if (trouble) return res.writeHead(trouble).end('Made-up problem');
        const answer = body => {
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(body));
        };
        const image = /^\/Items\/(\w+)\/Images\/(\w+)/.exec(pathname);
        if (image) {
            res.setHeader('content-type', 'image/jpeg');
            return res.end(await poster(image[1], image[2] === 'Backdrop'));
        }
        const info = { ServerName: 'Made-up Jellyfin', Version: '10.10.0', Id: 'made-up' };
        if (pathname === '/System/Info/Public') return answer(info);
        if (searchParams.get('api_key') !== API_KEY && req.headers['x-emby-token'] !== API_KEY)
            return res.writeHead(401).end();
        if (pathname === '/System/Info') return answer(info);
        if (pathname === '/Users') return answer(users);
        // A key belongs to nobody
        if (pathname === '/Users/Me') return res.writeHead(400).end();
        if (pathname === '/Sessions') return answer([]);
        if (pathname === '/Library/VirtualFolders')
            return answer(folders.map(({ items: _items, ...folder }) => folder));
        if (pathname === '/Items') {
            const all = itemsFor(searchParams);
            const start = Number(searchParams.get('StartIndex')) || 0;
            const limit = Number(searchParams.get('Limit') ?? 1000);
            return answer({
                Items: all.slice(start, start + limit),
                TotalRecordCount: all.length,
                StartIndex: start,
            });
        }
        const one = [...films, ...shows].find(item => pathname.endsWith(`/Items/${item.Id}`));
        return one ? answer(one) : res.writeHead(404).end();
    });
    await new Promise(resolve => listener.listen(0, '127.0.0.1', () => resolve(undefined)));
    const { port } = /** @type {import('net').AddressInfo} */ (listener.address());
    return {
        url: `http://127.0.0.1:${port}`,
        asked,
        collections,
        playlists,
        server: {
            name: 'Attic',
            type: 'jellyfin',
            enabled: true,
            hostname: '127.0.0.1',
            port,
            tokenEnvVar: 'JELLYFIN_API_KEY',
            movieLibraryNames: ['Films'],
            showLibraryNames: ['Series'],
        },
        env: { JELLYFIN_API_KEY: API_KEY },
        setTrouble: (status = 0) => {
            trouble = status;
        },
        stop: () => {
            const closed = new Promise(resolve => listener.close(resolve));
            listener.closeAllConnections();
            return closed;
        },
    };
}

module.exports = { FILMS, SHOWS, startFakeJellyfin };
