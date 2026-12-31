/**
 * Fetching Front Row: the shared rules of Countersign with its own test files, and everything that
 * can go wrong between the internet and a screen.
 */
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const licence = require('../../lib/front-row/licence');
const { TryLater, checkIndex, choose, openFile } = require('../../lib/front-row/download');
const { createFrontRow } = require('../../lib/front-row');
const {
    BUYER,
    makeKeys,
    makeLicence,
    makePackage,
    downloadOf,
    makeFolder,
} = require('../../test-support/frontRow');

describe('the test files of Countersign', () => {
    const FOLDER = path.join(__dirname, '../../test-support/countersign-download');
    const read = name => fs.readFileSync(path.join(FOLDER, name));
    const all = JSON.parse(String(read('cases.json')));
    const [raw, signature] = [read('index.json'), read('index.json.sig')];

    test('the list, only with the right signature and never an older one', () => {
        const index = checkIndex(all.product, raw, signature, all.index_keys);
        expect(index.files).toHaveLength(9);
        const check = (product, bytes, keys, seen) => () =>
            checkIndex(product, bytes, signature, keys, seen);
        expect(check(all.product, raw, all.wrong_index_keys)).toThrow(TryLater);
        expect(check(all.product, Buffer.concat([raw, raw]), all.index_keys)).toThrow(TryLater);
        expect(check('posterrama', raw, all.index_keys)).toThrow(licence.Bad);
        expect(check(all.product, raw, all.index_keys, index.serial + 1)).toThrow('older');
    });

    test.each(all.cases.map(one => [one.name, one]))('%s', (_, one) => {
        const index = checkIndex(all.product, raw, signature, all.index_keys);
        const fields = licence.read(all.product, one.licence, all.public_keys, [], null, {
            owner: one.owner,
        });
        const pick = () => choose(index, fields, { arch: one.arch, today: all.today });
        if (!one.gets) return expect(pick).toThrow(licence.Bad);
        const entry = pick();
        expect(entry.version).toBe(one.gets);
        expect(String(openFile(fields, entry, read(entry.name)))).toContain(one.gets);
    });
});

describe('fetching by itself', () => {
    const keys = makeKeys();
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const text = makeLicence(keys.sale, { download: downloadOf(keys) });
    const pack = (version, built, server = 'exports.start = () => {};', more = {}) => ({
        version,
        built,
        bytes: makePackage(keys.pack, { version, built, server, ...more }),
    });
    const ONE = pack('1.0.0', '2027-01-10');
    const TWO = pack('1.1.0', '2027-03-10');
    let dir, web, url, folder, asked, answer;
    let made = [];

    const make = (more = {}) => {
        const one = createFrontRow({
            dir,
            keys: { ...keys.trusted, downloadUrl: url },
            logger,
            isAuthenticated: (req, res, next) => next(),
            app: { getTitles: () => [], onRefresh: () => {}, evening: () => null },
            ...more,
        });
        made.push(one);
        one.begin();
        return one;
    };
    const until = async check => {
        for (let i = 0; i < 300; i++) {
            if (check()) return;
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw new Error('It did not happen');
    };
    const ready = one => until(() => !one.status().busy);
    const fillIn = async (one, licence = text) => {
        one.setLicence({ licence, ...BUYER });
        expect(one.status().busy).toBe(true);
        await ready(one);
        return one.status();
    };
    const files = () => asked.filter(name => name.endsWith('.sealed'));

    beforeEach(async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'front-row-'));
        [asked, answer] = [[], null];
        folder = makeFolder(keys, [ONE]);
        web = http.createServer((req, res) => {
            const name = req.url.split('/').pop();
            asked.push(name);
            if (answer?.(name, res, req)) return;
            if (!folder[name]) return res.writeHead(404).end();
            res.end(folder[name]);
        });
        await new Promise(resolve => web.listen(0, '127.0.0.1', resolve));
        url = `http://127.0.0.1:${web.address().port}/front-row`;
    });
    afterEach(async () => {
        for (const one of made) one.stop();
        made = [];
        web.closeAllConnections();
        await new Promise(resolve => web.close(resolve));
        fs.rmSync(dir, { recursive: true, force: true });
        jest.clearAllMocks();
    });

    test('after the licence it comes by itself, and nothing of the buyer goes out', async () => {
        const heads = [];
        answer = (name, res, req) => void heads.push(JSON.stringify([req.url, req.headers]));
        const now = await fillIn(make());
        expect(now).toMatchObject({ state: 'on', version: '1.0.0', fetches: true, busy: false });
        expect(now.problem).toBeUndefined();
        expect(asked).toEqual(['index.json', 'index.json.sig', 'posterrama-1.0.0-all-1.sealed']);
        for (const said of [BUYER.name, BUYER.mail, BUYER.order, 'PR-2026', 'cookie'])
            expect(heads.join()).not.toContain(said);
        // On the disk is the open file, so that it starts without internet
        const later = make({ keys: { ...keys.trusted, downloadUrl: 'http://127.0.0.1:1/' } });
        expect(later.status()).toMatchObject({ state: 'on', version: '1.0.0' });
    });

    test('a newer one replaces it; the same one is not fetched again', async () => {
        const one = make();
        await fillIn(one);
        await one.look();
        expect(files()).toHaveLength(1);
        folder = makeFolder(keys, [ONE, TWO]);
        await one.look();
        expect(one.status()).toMatchObject({ state: 'on', version: '1.1.0' });
        // An old list that was signed once does not hide it
        folder = makeFolder(keys, [ONE]);
        await one.look();
        expect(one.status().version).toBe('1.1.0');
        expect(logger.warn).toHaveBeenCalledWith('[Front Row] Not fetched', {
            reason: 'the list of files is older than the one before',
        });
        // Nobody has to know that now, unless somebody asked
        expect(one.status().problem).toBeUndefined();
        expect(one.status({ isAsked: true }).problem).toBe(
            'The list of files is older than the one before'
        );
    });

    test('two on the same day: the higher number, whatever the order in the list', async () => {
        const [nine, ten] = [pack('1.9.0', '2027-03-10'), pack('1.10.0', '2027-03-10')];
        folder = makeFolder(keys, [nine]);
        const one = make();
        await fillIn(one);
        folder = makeFolder(keys, [ten, nine]);
        await one.look();
        expect(one.status().version).toBe('1.10.0');
        // And not back
        folder = makeFolder(keys, [nine], { serial: 3 });
        await one.look();
        expect(one.status().version).toBe('1.10.0');
    });

    test('looks by itself, and not in the middle of a film', async () => {
        let step = 'film';
        let startsAt = 0;
        const app = {
            getTitles: () => [],
            onRefresh: () => {},
            evening: () => ({ step, startsAt }),
        };
        const one = make({ app, soon: () => 5 });
        await fillIn(one);
        folder = makeFolder(keys, [ONE, TWO]);
        await new Promise(resolve => setTimeout(resolve, 100));
        expect(one.status().version).toBe('1.0.0');
        // Nor when the guests are at the door
        [step, startsAt] = ['own', Date.now() + 30 * 60 * 1000];
        await new Promise(resolve => setTimeout(resolve, 100));
        expect(one.status().version).toBe('1.0.0');
        startsAt = Date.now() + 5 * 60 * 60 * 1000;
        await until(() => one.status().version === '1.1.0');
    });

    test('updates that are over: the newest that belongs to it', async () => {
        folder = makeFolder(keys, [ONE, TWO]);
        const short = makeLicence(keys.sale, {
            updates_until: '2027-02-01',
            download: downloadOf(keys, '2027-02'),
        });
        expect(await fillIn(make(), short)).toMatchObject({ state: 'on', version: '1.0.0' });
    });

    test('a repair counts as the version that it repairs', async () => {
        const repair = pack('1.0.1', '2027-06-01', undefined, { fixFor: '2027-01-10' });
        folder = makeFolder(keys, [ONE, TWO, { ...repair, fix_for: '2027-01-10' }]);
        const short = makeLicence(keys.sale, {
            updates_until: '2027-02-01',
            download: downloadOf(keys, '2027-02'),
        });
        const one = make();
        expect(await fillIn(one, short)).toMatchObject({ state: 'on', version: '1.0.1' });
        await one.look();
        expect(files()).toHaveLength(1);
    });

    test('no internet: it says so, tries again and then it works', async () => {
        answer = (name, res) => res.destroy() || true;
        const one = make({ soon: ms => (ms > 3600000 ? ms : 40) });
        const now = await fillIn(one);
        expect(now).toMatchObject({
            state: 'no-file',
            problem: 'The extras could not be downloaded. Posterrama tries again by itself',
        });
        answer = null;
        await until(() => one.status().state === 'on');
        expect(one.status().problem).toBeUndefined();
    });

    test('what was changed on the way is never used', async () => {
        const name = 'posterrama-1.0.0-all-1.sealed';
        const one = make();
        const good = folder;
        for (const wrong of [
            { ...good, [name]: Buffer.from(good[name]).fill(1, 40, 60) },
            {
                ...good,
                'index.json': Buffer.from(String(good['index.json']).replace('1.0.0', '9.9.9')),
            },
            { ...good, 'index.json.sig': crypto.randomBytes(384) },
            makeFolder(makeKeys(), [ONE]),
            makeFolder({ ...makeKeys(), list: keys.list }, [ONE]),
            // Right in every way, but not signed by who makes Front Row
            makeFolder(keys, [
                { ...ONE, bytes: makePackage(makeKeys().pack, { built: ONE.built }) },
            ]),
            // The list says another version than the file
            makeFolder(keys, [{ ...TWO, bytes: ONE.bytes }]),
        ]) {
            folder = wrong;
            const now = await fillIn(one);
            expect(now.state).toBe('no-file');
            expect(now.problem).toBeTruthy();
            expect(fs.existsSync(path.join(dir, 'front-row.prpack'))).toBe(false);
        }
    });

    test('a version that does not work leaves the one before, and is not fetched again', async () => {
        const one = make();
        await fillIn(one);
        folder = makeFolder(keys, [ONE, pack('1.1.0', '2027-03-10', 'nothing that runs')]);
        await one.look();
        await one.look();
        expect(one.status()).toMatchObject({ state: 'on', version: '1.0.0' });
        expect(files()).toHaveLength(2);
        const problem = 'Version 1.1.0 did not work on your server, so version 1.0.0 stays on';
        expect(one.status().problem).toBe(problem);
        expect(logger.info).toHaveBeenCalledWith('[Front Row] Looked for a newer version', {
            found: '1.1.0',
            runs: '1.0.0',
            skipped: 'it did not work here before',
        });
        // Also after a restart. Only who asks for it gets another try
        one.stop();
        const later = make();
        await later.look();
        expect(files()).toHaveLength(2);
        await later.look({ again: true });
        expect(files()).toHaveLength(3);
        expect(later.status({ isAsked: true }).problem).toBe(problem);
        folder = makeFolder(keys, [ONE, TWO, pack('1.2.0', '2027-04-10')]);
        await later.look();
        expect(later.status()).toMatchObject({ version: '1.2.0' });
        expect(later.status().problem).toBeUndefined();
    });

    test('who asks while it is looking gets what came out just now', async () => {
        const one = make();
        await fillIn(one);
        let go;
        answer = (name, res) => {
            if (name !== 'index.json.sig') return false;
            const old = folder[name];
            go = () => res.end(old);
            return true;
        };
        const daily = one.look();
        await until(() => go);
        answer = null;
        folder = makeFolder(keys, [ONE, TWO]);
        const asked = one.look({ again: true });
        go();
        await Promise.all([daily, asked]);
        expect(one.status()).toMatchObject({ version: '1.1.0', busy: false });
    });

    test('a newer one that the key of the licence does not open: it says so', async () => {
        const one = make();
        const until = month => makeLicence(keys.sale, { download: downloadOf(keys, month) });
        expect((await fillIn(one, until('2027-01'))).problem).toBeUndefined();
        folder = makeFolder(keys, [ONE, TWO]);
        await one.look();
        const problem =
            'Version 1.1.0 is there, but your licence does not open it. Please ask for a new licence';
        expect(one.status()).toMatchObject({ state: 'on', version: '1.0.0', problem });
        // And when there is nothing else
        one.removeLicence();
        fs.rmSync(path.join(dir, 'front-row.prpack'));
        folder = makeFolder(keys, [TWO], { serial: 2 });
        expect(await fillIn(one, until('2027-01'))).toMatchObject({ state: 'no-file', problem });
        expect((await fillIn(one, until('2027-03'))).problem).toBeUndefined();
    });

    test('a newer file by hand in the meantime stays', async () => {
        const one = make();
        await fillIn(one);
        folder = makeFolder(keys, [ONE, TWO]);
        let go;
        answer = (name, res) => {
            if (!name.endsWith('.sealed')) return false;
            go = () => res.end(folder[name]);
            return true;
        };
        const looking = one.look();
        await until(() => go);
        one.setPackage(pack('1.2.0', '2027-04-10').bytes);
        go();
        await looking;
        expect(one.status().version).toBe('1.2.0');
    });

    test('went wrong too often: trying again also works without internet', async () => {
        await fillIn(make());
        for (let i = 0; i < 3; i++) make();
        const one = make();
        expect(one.status().state).toBe('off');
        answer = (name, res) => res.destroy() || true;
        await one.look({ again: true });
        expect(one.status()).toMatchObject({ state: 'on', version: '1.0.0' });
    });

    test('went wrong too often: it is not off for good', async () => {
        await fillIn(make());
        for (let i = 0; i < 3; i++) make();
        const one = make();
        await one.look();
        expect(one.status().state).toBe('off');
        const now = Date.now();
        const clock = jest.spyOn(Date, 'now').mockImplementation(() => now + 2 * 60 * 60 * 1000);
        await one.look();
        clock.mockRestore();
        expect(one.status()).toMatchObject({ state: 'on', version: '1.0.0' });
    });

    test('a first version that does not work says that', async () => {
        folder = makeFolder(keys, [pack('1.0.0', '2027-01-10', 'nothing that runs')]);
        expect(await fillIn(make())).toMatchObject({
            state: 'off',
            problem: 'Front Row could not start',
        });
    });

    test('taking the licence away while it comes: nothing starts', async () => {
        let go;
        answer = (name, res) => {
            if (!name.endsWith('.sealed')) return false;
            go = () => res.end(folder[name]);
            return true;
        };
        const one = make();
        one.setLicence({ licence: text, ...BUYER });
        await until(() => go);
        one.removeLicence();
        go();
        await new Promise(resolve => setTimeout(resolve, 60));
        expect(one.status()).toEqual({ available: true, state: 'none' });
        expect(fs.existsSync(path.join(dir, 'front-row.prpack'))).toBe(false);
    });

    test('a licence of before the download: by hand, as it was', async () => {
        const one = make();
        const now = await fillIn(one, makeLicence(keys.sale));
        expect(now.problem).toBe(
            'This licence has no key for the download, please ask for a new one'
        );
        one.setPackage(ONE.bytes);
        expect(one.status().state).toBe('on');
        expect(one.status().problem).toBeUndefined();
    });

    test('without an address nothing is asked', async () => {
        const one = make({ keys: keys.trusted });
        one.setLicence({ licence: text, ...BUYER });
        expect(one.status()).toMatchObject({ state: 'no-file', fetches: false, busy: false });
        expect(asked).toEqual([]);
    });
});
