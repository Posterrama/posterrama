/** Making posterpacks from a library: only what is new, and stopping halfway */
const express = require('express');
const fs = require('fs-extra');
const os = require('os');
const path = require('path');
const request = require('supertest');
const { initializeLocalDirectory } = require('../../lib/local-directory-init');
const { processPlexItem } = require('../../lib/plex-helpers');
const { processJellyfinItem } = require('../../lib/jellyfin-helpers');
const logger = require('../../utils/logger');

const DAY = 86400000;
const ago = days => Date.now() - days * DAY;
// Title number n was added n * 10 days ago; the last one has no date
const NUMBERS = [1, 2, 3, 4, 5];
const PLEX = NUMBERS.map(n => ({
    ratingKey: String(n),
    key: `/library/metadata/${n}`,
    type: 'movie',
    title: `Paper Comet ${n}`,
    year: 2000 + n,
    thumb: `/library/metadata/${n}/thumb/1`,
    art: `/library/metadata/${n}/art/1`,
    ...(n < 5 && { addedAt: Math.round(ago(n * 10) / 1000) }),
}));
const JELLYFIN = NUMBERS.map(n => ({
    Id: String(n),
    Type: 'Movie',
    Name: `Paper Comet ${n}`,
    ProductionYear: 2000 + n,
    ImageTags: { Primary: 'one' },
    BackdropImageTags: ['two'],
    ...(n < 5 && { DateCreated: new Date(ago(n * 10)).toISOString() }),
}));

let root;
let app;
let queue;
let refreshes;
beforeEach(async () => {
    refreshes = 0;
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'posterrama-making-'));
    const server = { enabled: true, hostname: 'attic', port: 1 };
    const config = {
        localDirectory: { enabled: true, rootPath: root },
        mediaServers: [
            { ...server, type: 'plex', name: 'Attic' },
            { ...server, type: 'jellyfin', name: 'Cellar' },
        ],
    };
    const getPlexClient = async () => ({
        query: async address => {
            const one = PLEX.find(({ ratingKey }) =>
                address.startsWith(`/library/metadata/${ratingKey}`)
            );
            if (address.endsWith('/extras')) return { MediaContainer: {} };
            const Metadata = one ? [one] : /Start=[1-9]/.test(address) ? [] : PLEX;
            return { MediaContainer: { size: Metadata.length, Metadata } };
        },
    });
    // A real server only gives the date to who asks for it
    const getJellyfinClient = async () => ({
        getItems: async ({ fields, startIndex }) => ({
            Items: (startIndex ? [] : JELLYFIN).map(({ DateCreated, ...item }) =>
                fields.includes('DateCreated') ? { ...item, DateCreated } : item
            ),
        }),
        getImageUrl: (id, kind) => `http://attic/${id}/${kind}`,
    });
    const made = initializeLocalDirectory(
        /** @type {any} */ ({
            config,
            logger,
            port: 0,
            getPlexClient,
            processPlexItem,
            getJellyfinClient,
            processJellyfinItem,
        })
    );
    queue = made.jobQueue;
    queue.downloadAsset = async () => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0]);
    app = express();
    app.use(
        require('../../routes/local-directory')({
            ...made,
            logger,
            config,
            express,
            asyncHandler: fn => (req, res, next) => fn(req, res, next).catch(next),
            isAuthenticated: (req, res, next) => next(),
            isDebug: false,
            cacheManager: { clear() {} },
            refreshPlaylistCache: async () => void refreshes++,
            fs,
            path,
            getPlexClient,
            getJellyfinClient,
        })
    );
});
afterEach(() => fs.remove(root));

const ended = id =>
    new Promise(done => {
        const look = () => {
            const job = queue.getJob(id);
            if (!['queued', 'running'].includes(job.status)) return done(job);
            setTimeout(look, 10);
        };
        look();
    });
const start = async (sourceType, filters) => {
    const key = sourceType === 'plex' ? 'filtersPlex' : 'filtersJellyfin';
    const sent = { sourceType, libraryIds: ['7'], options: { [key]: filters } };
    const preview = await request(app).post('/api/local/preview-posterpack').send(sent);
    const { body } = await request(app).post('/api/local/generate-posterpack').send(sent);
    return { counted: preview.body.summary.totalItems, id: body.jobId };
};

describe.each(['plex', 'jellyfin'])('from %s', sourceType => {
    test.each([
        ['only what is new', { recentOnly: true, recentDays: 25 }, [1, 2]],
        ['everything', { recentOnly: false, recentDays: 25 }, NUMBERS],
    ])('%s is counted and made', async (_, filters, expected) => {
        const { counted, id } = await start(sourceType, filters);
        const { results } = await ended(id);
        expect(counted).toBe(expected.length);
        expect(results.successful.map(({ item }) => item.title).sort()).toEqual(
            expected.map(n => `Paper Comet ${n}`)
        );
    });
});

const cancel = id => request(app).post(`/api/local/jobs/${id}/cancel`);

test('Stop ends a running job, and keeps what is ready', async () => {
    const make = queue.generatePosterpackForItem.bind(queue);
    let busy = 0;
    queue.generatePosterpackForItem = async (...all) => {
        const made = await make(...all);
        if (++busy === 1) expect((await cancel([...queue.activeJobs][0])).status).toBe(200);
        return made;
    };
    queue.config.localDirectory.posterpackGeneration = { itemConcurrency: 1 };
    const { id } = await start('plex', {});
    const job = await ended(id);
    expect(job.status).toBe('cancelled');
    expect(job.results.totalGenerated).toBe(1);
    const folder = path.join(root, 'complete', 'plex-export');
    expect((await fs.readdir(folder)).filter(name => name.endsWith('.zip'))).toHaveLength(1);
    // The job has ended a moment before the library is read again
    while (!refreshes) await new Promise(done => setTimeout(done, 5));
    expect(refreshes).toBe(1);
    expect((await cancel(id)).status).toBe(400);
});

test('Stop also works while the library is still being read', async () => {
    const id = await queue.addPosterpackGenerationJob('plex', ['7', '8'], {});
    expect((await cancel(id)).status).toBe(200);
    const job = await ended(id);
    expect(job).toMatchObject({ status: 'cancelled', results: null, error: null });
    expect(await fs.pathExists(path.join(root, 'complete', 'plex-export'))).toBe(false);
});

test('Stop also works for a moving poster', async () => {
    queue.on('jobProgress', job => job.progress === 30 && queue.cancelJob(job.id));
    const id = await queue.addMotionPosterpackJob({
        title: 'Paper Comet',
        year: 2021,
        posterUrlAbs:
            'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="20" height="30"/>',
    });
    expect(await ended(id)).toMatchObject({ status: 'cancelled', error: null });
    expect(await fs.readdir(path.join(root, 'motion'))).toEqual([]);
});
