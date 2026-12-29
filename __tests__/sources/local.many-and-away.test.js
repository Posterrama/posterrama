/** More files than are shown, folders that can only be read, and drives that are away for a while */
const fs = require('fs-extra');
const os = require('os');
const path = require('path');
const LocalDirectorySource = require('../../sources/local');
const { getPlaylistMedia, resetPreviousItems } = require('../../lib/media-aggregator');
const logger = require('../../utils/logger');

let main;
let nas;
beforeEach(async () => {
    main = await fs.mkdtemp(path.join(os.tmpdir(), 'posterrama-main-'));
    nas = await fs.mkdtemp(path.join(os.tmpdir(), 'posterrama-nas-'));
    resetPreviousItems();
});
afterEach(async () => {
    jest.restoreAllMocks();
    await fs.remove(main);
    await fs.remove(nas);
});

const put = (root, folder, name) => fs.outputFile(path.join(root, folder, `${name}.jpg`), 'x');
const sourceOf = (...watchDirectories) =>
    new LocalDirectorySource({ enabled: true, rootPath: main, watchDirectories });
const titlesOf = items => items.map(({ title }) => title).sort();

describe('more files than are shown', () => {
    const NAMES = Array.from({ length: 60 }, (_, i) => `Film ${100 + i}`);

    test('every file gets its turn', async () => {
        for (const name of NAMES) await put(main, 'posters', name);
        const source = sourceOf();
        const seen = new Set();
        for (let i = 0; i < 40; i++) {
            const items = await source.fetchMedia([], 'poster', 20);
            expect(items).toHaveLength(20);
            for (const { title } of items) seen.add(title);
        }
        expect(seen.size).toBe(NAMES.length);
    });

    test('a background comes with the poster of the same name', async () => {
        for (const name of NAMES) {
            await put(main, 'posters', name);
            await put(main, 'backgrounds', name);
        }
        const source = sourceOf();
        const choices = [];
        for (let i = 0; i < 3; i++) {
            const [posters, backgrounds] = await Promise.all([
                source.fetchMedia([], 'poster', 20),
                source.fetchMedia([], 'background', 10),
            ]);
            expect(titlesOf(posters)).toEqual(expect.arrayContaining(titlesOf(backgrounds)));
            choices.push(titlesOf(posters).join());
        }
        expect(new Set(choices).size).toBe(3);
    });

    test('when everything fits the order stays', async () => {
        const files = NAMES.map(name => ({ name }));
        expect(sourceOf().draw(files, 'poster', 60)).toEqual(files);
    });
});

/** Writing in this folder fails, also for a test that runs as root */
const makeReadOnly = folder => {
    for (const method of ['ensureDir', 'outputJson', 'writeJson']) {
        const real = fs[method];
        jest.spyOn(fs, method).mockImplementation(async (file, ...rest) => {
            if (String(file).startsWith(folder))
                throw Object.assign(new Error('EROFS: read-only file system'), { code: 'EROFS' });
            return real(file, ...rest);
        });
    }
};

test('files in a folder that can only be read are shown, and the others are watched', async () => {
    await put(main, 'posters', 'Own');
    await put(nas, 'posters', 'Paper Comet (2021)');
    await put(nas, 'posters', 'Quiet Trains (2019)');
    makeReadOnly(nas);
    const source = sourceOf(nas);
    const warned = jest.spyOn(logger, 'warn');
    await source.initialize();
    try {
        expect(source.watcher).toBeTruthy();
        const items = await source.fetchMedia([], 'poster', 150);
        expect(titlesOf(items)).toEqual(['Own', 'Paper Comet', 'Quiet Trains']);
        expect(warned.mock.calls.filter(([text]) => /save metadata/.test(text))).toHaveLength(1);
        expect(await source.rescan()).toMatchObject({ success: true, metadataCreated: 0 });
    } finally {
        await source.stopFileWatcher();
    }
});

test('a main folder that cannot be made is still an error', async () => {
    makeReadOnly(main);
    await expect(sourceOf().createDirectoryStructure()).rejects.toThrow('read-only');
});

describe('a drive that is away', () => {
    const refresh = async source => {
        const { media, errors } = await getPlaylistMedia({
            config: { mediaServers: [], localDirectory: { enabled: true, rootPath: main } },
            shuffleArray: list => list,
            localDirectorySource: source,
            processPlexItem: undefined,
            logger,
            isDebug: false,
        });
        return { titles: titlesOf(media), errors: errors.map(({ message }) => message) };
    };

    test.each([
        ['is gone', () => fs.remove(nas)],
        ['is empty, as a place without its drive', () => fs.emptyDir(nas)],
    ])('its titles stay when the folder %s, until it is back', async (_name, takeAway) => {
        await put(main, 'posters', 'Own');
        await put(nas, 'posters', 'Paper Comet');
        const source = sourceOf(nas);
        expect(await refresh(source)).toEqual({ titles: ['Own', 'Paper Comet'], errors: [] });

        await takeAway();
        const away = await refresh(source);
        expect(away.titles).toEqual(['Own', 'Paper Comet']);
        expect(away.errors).toEqual([expect.stringContaining(nas)]);

        await put(nas, 'posters', 'Quiet Trains');
        expect(await refresh(source)).toEqual({ titles: ['Own', 'Quiet Trains'], errors: [] });
    });

    test('files that were really removed go', async () => {
        await put(main, 'posters', 'Own');
        await put(main, 'posters', 'Paper Comet');
        const source = sourceOf();
        await refresh(source);
        await fs.emptyDir(path.join(main, 'posters'));
        expect(await refresh(source)).toEqual({ titles: [], errors: [] });
    });
});
