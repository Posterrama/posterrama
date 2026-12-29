const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');
const createFrontendPagesRouter = require('../../routes/frontend-pages');

const open = ({
    admin = false,
    media = false,
    rootRoute,
    ipAddress = '192.0.2.7',
    versions = {},
    log = false,
} = {}) => {
    const app = express();
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    app.use(
        createFrontendPagesRouter({
            isAdminSetup: () => admin,
            isAuthenticated: (req, res, next) => next(),
            getAssetVersions: () => versions,
            ASSET_VERSION: 'test',
            logger,
            publicDir: path.join(__dirname, '../../public'),
            getConfig: () => ({ rootRoute, clientDebugViewer: { enabled: log } }),
            hasMedia: () => media,
            ipAddress,
        })
    );
    return request(app);
};
const SCREENS = ['/cinema', '/wallart', '/screensaver'];

describe('before there is an admin account', () => {
    test('the plain address leads to setup', async () => {
        const answer = await open().get('/').set('x-forwarded-prefix', '/wall');
        expect(answer.status).toBe(302);
        expect(answer.headers.location).toBe('/wall/admin/setup');
        // Or the browser would go there forever
        expect(answer.headers['cache-control']).toBe('no-store');
    });

    test('also when it normally shows posters', async () => {
        const rootRoute = { behavior: 'redirect', defaultMode: 'cinema' };
        expect((await open({ rootRoute }).get('/')).headers.location).toBe('/admin/setup');
    });

    test.each(SCREENS)('%s says where to finish, and looks again by itself', async page => {
        const answer = await open().get(page).set('Host', 'attic:4000');
        expect(answer.text).toContain('Finish setting up at <b class="where">attic:4000/admin</b>');
        expect(answer.text).toContain('http-equiv="refresh"');
        expect(answer.headers['cache-control']).toBe('no-store');
    });

    test('opened on the computer itself it gives the address in the network', async () => {
        const answer = await open().get('/cinema').set('Host', 'localhost:4000');
        expect(answer.text).toContain('>192.0.2.7:4000/admin<');
    });

    test('an address with other things in it does not come on the page', async () => {
        const answer = await open().get('/cinema').set('Host', '<script>x</script>');
        expect(answer.text).not.toContain('<script>x');
    });

    test.each(SCREENS)('%s just plays when there are posters already', async page => {
        expect((await open({ media: true }).get(page)).text).not.toContain('Finish setting up');
    });
});

describe('after setup', () => {
    test('the plain address and the screens are as before', async () => {
        const root = await open({ admin: true }).get('/');
        expect(root.status).toBe(200);
        for (const page of SCREENS)
            expect((await open({ admin: true }).get(page)).text).not.toContain('Finish setting up');
    });
});

describe('the files of a display page', () => {
    const { getAssetVersions, refreshAssetVersions } = require('../../lib/init');
    const root = path.join(__dirname, '../..');

    test.each(SCREENS)('%s/ goes on to the address without the slash', async page => {
        const answer = await open({ admin: true }).get(`${page}/?preview=1&a=b`);
        expect(answer.status).toBe(302);
        // Relative, so also right behind a proxy that puts a folder before it
        const to = from => new URL(answer.headers.location, `http://attic.test${from}/`).href;
        expect(to(page)).toBe(`http://attic.test${page}?preview=1&a=b`);
        expect(to(`/wall${page}`)).toBe(`http://attic.test/wall${page}?preview=1&a=b`);
    });

    test.each(SCREENS)('%s asks for a changed file under another address', async page => {
        await refreshAssetVersions(root);
        const before = getAssetVersions(root);
        const after = Object.fromEntries(Object.keys(before).map(file => [file, 'changed']));
        const addresses = async versions =>
            (await open({ admin: true, versions }).get(page)).text.match(
                /[\w./-]+\.(?:js|css)\?v=[^"'\s>]+/g
            );
        const [old, now] = [await addresses({ ...before }), await addresses(after)];

        expect(old.length).toBeGreaterThan(5);
        // Else a browser goes on with the old file in a new page, and the screen stays black
        expect(now.filter(address => old.includes(address))).toEqual([]);
    });

    test('files that are loaded later, with the version of core.js, count for that version', async () => {
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-versions-'));
        const later = [
            'burn-in-prevention.js',
            'cinema/timeline-border.js',
            'promo/promo-box.css',
            'promo/promo-box-overlay.js',
        ];
        const change = (file, seconds) => {
            fs.mkdirSync(path.dirname(path.join(folder, 'public', file)), { recursive: true });
            fs.writeFileSync(path.join(folder, 'public', file), '');
            fs.utimesSync(path.join(folder, 'public', file), seconds, seconds);
        };
        const version = async () => {
            await refreshAssetVersions(folder);
            return getAssetVersions(folder)['core.js'];
        };
        try {
            ['core.js', ...later].forEach(file => change(file, 1000000));
            const seen = [await version()];
            for (const [i, file] of later.entries()) {
                change(file, 1000100 + i);
                seen.push(await version());
            }
            expect(new Set(seen).size).toBe(5);
        } finally {
            fs.rmSync(folder, { recursive: true, force: true });
            await refreshAssetVersions(root);
        }
    });
});

test('the first screen after a start gets the log on the screen as well', async () => {
    const screen = open({ admin: true, media: true, log: true });
    await new Promise(resolve => setTimeout(resolve, 200)); // The server has started
    expect((await screen.get('/screensaver')).text).toContain('src="/debug-viewer.js');
});
