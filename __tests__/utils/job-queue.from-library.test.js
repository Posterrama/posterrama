/**
 * Making posterpacks from a library: what is asked of the media server, and which one when there
 * are two of a kind
 */
const fs = require('fs-extra');
const http = require('http');
const os = require('os');
const path = require('path');
const JSZip = require('jszip');
const { initializeLocalDirectory } = require('../../lib/local-directory-init');
const plexHelpers = require('../../lib/plex-helpers');
const jellyfinHelpers = require('../../lib/jellyfin-helpers');
const JobQueue = require('../../utils/job-queue');
const logger = require('../../utils/logger');

const PICTURE = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0]);
let root;
beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'posterrama-library-'));
});
afterEach(async () => {
    jest.restoreAllMocks();
    await fs.remove(root);
});

/** A queue that reads from these Plex servers, by name a function that answers an address */
const queueOf = (plexServers, more = {}) => {
    const config = {
        localDirectory: { enabled: true, rootPath: root },
        mediaServers: Object.keys(plexServers).map(name => ({
            type: 'plex',
            name,
            enabled: true,
            hostname: 'attic',
            port: 1,
        })),
    };
    const getPlexClient = async ({ name }) => ({
        query: async address => ({ MediaContainer: await plexServers[name](address) }),
    });
    const { jobQueue } = initializeLocalDirectory(
        /** @type {any} */ ({
            config,
            logger,
            port: 0,
            getPlexClient,
            processPlexItem: plexHelpers.processPlexItem,
            ...more,
        })
    );
    jobQueue.downloadAsset = async () => PICTURE;
    return jobQueue;
};
const run = async (queue, libraries, options) => {
    const id = await queue.addPosterpackGenerationJob('plex', libraries, options);
    while (['queued', 'running'].includes(queue.getJob(id).status))
        await new Promise(resolve => setTimeout(resolve, 5));
    return queue.getJob(id);
};
const titlesOf = job => job.results.successful.map(({ item }) => item.title);

describe('a large Plex library', () => {
    const FILMS = Array.from({ length: 1200 }, (_, i) => ({
        ratingKey: String(i + 1),
        key: `/library/metadata/${i + 1}`,
        type: 'movie',
        title: `Film ${i + 1}`,
        year: 1900 + (i % 100),
        thumb: '/thumb',
        art: '/art',
        contentRating: 'PG',
        // A listing gives two genres at most
        Genre: [{ tag: 'Comedy' }, { tag: 'Short' }],
        Media: [{ videoResolution: i % 2 ? '4k' : '1080' }],
    }));
    let asked;
    const answer = address => {
        asked.push(address);
        const url = new URL(address, 'http://plex');
        const one = /metadata\/(\d+)$/.exec(url.pathname);
        if (one) {
            const film = FILMS[one[1] - 1];
            return { Metadata: [{ ...film, Genre: [...film.Genre, { tag: 'Drama' }] }] };
        }
        if (url.pathname.endsWith('/extras')) return {};
        if (url.pathname.endsWith('/genre')) return { Directory: [{ key: '9', title: 'Drama' }] };
        const start = Number(url.searchParams.get('X-Plex-Container-Start'));
        const size = Number(url.searchParams.get('X-Plex-Container-Size') || FILMS.length);
        return { totalSize: FILMS.length, Metadata: FILMS.slice(start, start + size) };
    };
    const detailsOf = () =>
        new Set(asked.filter(a => /metadata/.test(a)).map(a => a.split('/')[3]));
    beforeEach(() => {
        asked = [];
    });

    test('is read in pages, and only the titles that are made are looked at', async () => {
        const job = await run(queueOf({ Attic: answer }), ['7'], {
            yearFilter: '1950-1951',
            filtersPlex: { qualities: '4K', genres: 'drama', ratings: 'pg' },
            limit: 3,
        });
        // The first ones that fit, in the order of the library
        expect(titlesOf(job).sort()).toEqual(['Film 152', 'Film 252', 'Film 52']);
        expect([...detailsOf()].sort()).toEqual(['152', '252', '52']);
        const sizes = asked.map(a => /Container-Size=(\d+)/.exec(a)?.[1]).filter(Boolean);
        expect(new Set(sizes)).toEqual(new Set(['500']));
    });

    test('the limit counts for all libraries together', async () => {
        const job = await run(queueOf({ Attic: answer }), ['7', '8'], { limit: 2 });
        expect(titlesOf(job).sort()).toEqual(['Film 1', 'Film 2']);
        expect(detailsOf().size).toBe(2);
    });
});

test('a library that cannot be read is told as that', async () => {
    const queue = queueOf({
        Attic: () => {
            throw new Error('Status 500');
        },
    });
    const job = await run(queue, ['7'], {});
    expect(job.status).toBe('failed');
    expect(job.error).toContain('Status 500');
});

describe('two servers of a kind', () => {
    test('a chosen title of the second one gets its trailer and theme from there', async () => {
        const asked = [];
        const server = http.createServer((req, res) => {
            asked.push(new URL(String(req.url), 'http://plex').pathname);
            if (/\.mp[34]$/.test(asked[asked.length - 1])) return res.end(Buffer.alloc(20000, 1));
            res.setHeader('content-type', 'application/json');
            const Metadata = [{ Media: [{ Part: [{ key: '/parts/trailer.mp4' }] }] }];
            res.end(JSON.stringify({ MediaContainer: { Metadata } }));
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
        const { port } = /** @type {import('net').AddressInfo} */ (server.address());
        const film = {
            ratingKey: '5',
            key: '/library/metadata/5',
            type: 'movie',
            title: 'Paper Comet',
            year: 2021,
            thumb: '/thumb',
            art: '/art',
            theme: '/themes/5.mp3',
        };
        const queue = queueOf({
            Attic: () => ({}),
            Cellar: address =>
                address.endsWith('/extras')
                    ? { Metadata: [{ type: 'clip', title: 'Trailer', key: '/trailers/5' }] }
                    : { Metadata: [film] },
        });
        // The address can have its protocol with it; a guess of http://http:// does not work
        Object.assign(queue.config.mediaServers[1], {
            hostname: 'http://127.0.0.1',
            port,
            token: 'made-up',
        });
        queue.config.mediaServers[0].token = 'made-up';
        try {
            const job = await run(queue, [], {
                itemIds: ['plex-Cellar-5'],
                includeAssets: { trailer: true, theme: true },
            });
            expect(titlesOf(job)).toEqual(['Paper Comet']);
            expect(asked).toEqual(['/trailers/5', '/parts/trailer.mp4', '/themes/5.mp3']);
            const zip = await JSZip.loadAsync(
                await fs.readFile(job.results.successful[0].outputPath)
            );
            expect(Object.keys(zip.files)).toEqual(
                expect.arrayContaining(['trailer.mp4', 'theme.mp3'])
            );
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });

    test('extras, trailer and theme of a Jellyfin title come from its own server', async () => {
        const asked = [];
        const clientOf = name => {
            const get = async address => {
                asked.push(`${name}${address}`);
                return { status: 200, data: Buffer.alloc(20000, 1), headers: {} };
            };
            return {
                http: { get },
                getLocalTrailers: async () =>
                    name === 'Cellar' ? [{ Id: 'trailer', Name: 'Trailer' }] : [],
                getSpecialFeatures: async () => [],
                getThemeSongs: async () => (name === 'Cellar' ? [{ Id: 'song' }] : []),
                getImageUrl: () => '/picture',
                getItem: async Id => ({
                    Id,
                    Type: 'Movie',
                    Name: 'Paper Comet',
                    ProductionYear: 2021,
                    ImageTags: { Primary: 'one' },
                    BackdropImageTags: ['two'],
                }),
            };
        };
        const queue = queueOf(
            {},
            {
                getJellyfinClient: async ({ _directClient }) => _directClient,
                processJellyfinItem: jellyfinHelpers.processJellyfinItem,
            }
        );
        queue.config.mediaServers.push(
            ...['Attic', 'Cellar'].map(name => ({
                type: 'jellyfin',
                name,
                enabled: true,
                hostname: 'attic',
                port: 1,
                // What getJellyfinClient of the helpers gives as well
                _directClient: clientOf(name),
            }))
        );
        const id = await queue.addPosterpackGenerationJob('jellyfin', [], {
            itemIds: ['jellyfin_Cellar_a1'],
            includeAssets: { trailer: true, theme: true },
        });
        while (['queued', 'running'].includes(queue.getJob(id).status))
            await new Promise(resolve => setTimeout(resolve, 5));
        expect(queue.getJob(id).results.totalGenerated).toBe(1);
        expect(asked).toEqual(['Cellar/Items/trailer/Download', 'Cellar/Items/song/Download']);
    });

    test('a picture without a server is asked of the server of its title', async () => {
        const mediaServers = ['Attic', 'Cellar'].map(name => ({ type: 'plex', name }));
        const queue = new JobQueue({ mediaServers });
        const get = jest.fn(async () => ({ status: 200, data: PICTURE }));
        queue.httpClients = { plex: { get } };
        await queue.downloadAsset('/thumb', 'plex', null, { serverName: 'Cellar' });
        await queue.downloadAsset('/thumb', 'plex', null, { serverName: 'Gone' });
        expect(get.mock.calls.map(([address]) => address)).toEqual([
            '/image?server=Cellar&path=%2Fthumb',
            '/image?server=Attic&path=%2Fthumb',
        ]);
    });
});

test.each([
    ['...And Justice', 'And Justice (2001).zip'],
    ['Wait... What', 'Wait... What (2001).zip'],
    ['.hack', 'hack (2001).zip'],
])('the file of "%s" is not a hidden one', (title, name) => {
    expect(new JobQueue({}).generatePosterpackFilename({ title, year: 2001 })).toBe(name);
});
