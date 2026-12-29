/**
 * An installation that got its posters from online lists, which are gone: it starts, tells how to
 * connect a source, and saving works. What was stored stays, but nothing uses it.
 */
const fs = require('fs');
const path = require('path');
const { startFakeInternet } = require('../../test-support/fakeInternet');
const { createAppFolder, startServer } = require('../../test-support/runningServer');

const KEY = 'made-up-key-of-an-online-list';
const promotional = {
    showWatchProviders: true,
    qrCode: { enabled: true, urlType: 'tmdb' },
    trailer: { enabled: true },
};
const old = {
    cinemaMode: true,
    mediaServers: [],
    tmdbSource: {
        enabled: true,
        apiKey: KEY,
        category: 'popular',
        watchRegion: 'NL',
        movieCount: 9,
    },
    streamingSources: [{ enabled: true, category: 'streaming_netflix', watchRegion: 'NL' }],
};
let dir, internet, server;

const stored = name => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
const visit = route => fetch(`${server.url}${route}`, { redirect: 'manual' });
const save = async (route, body, method = 'POST') => {
    const answer = await server.admin(route, { method, body });
    return { status: answer.status, body: await answer.json() };
};

beforeAll(async () => {
    internet = await startFakeInternet();
    const example = require('../../config.example.json');
    dir = createAppFolder({
        config: { ...old, cinema: { ...example.cinema, promotional } },
        env: { TMDB_API_KEY: KEY },
    });
    fs.writeFileSync(
        path.join(dir, 'profiles.json'),
        JSON.stringify([
            { id: 'foyer', name: 'Foyer', settings: { cinema: { promotional } }, order: 0 },
        ])
    );
    server = await startServer(dir, { env: internet.env });
}, 60000);
afterAll(async () => {
    await server?.stop('SIGKILL');
    await internet?.stop();
    fs.rmSync(dir, { recursive: true, force: true });
});

test('it starts without a complaint about the settings, and keeps them', () => {
    expect(server.ready).toBe(true);
    expect(server.output()).not.toMatch(/invalid|tmdb/i);
    expect(stored('config.json')).toMatchObject({
        tmdbSource: old.tmdbSource,
        streamingSources: old.streamingSources,
    });
    expect(fs.readFileSync(path.join(dir, '.env'), 'utf8')).toContain(`TMDB_API_KEY=${KEY}`);
});

test('without another source the displays get the page that asks for one', async () => {
    const titles = await (await visit('/get-media')).json();
    expect(titles).toEqual([]);
    expect((await visit('/cinema')).status).toBe(200);
    const page = await visit('/no-media.html');
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('connect Plex, Jellyfin, Emby or RomM');
    const { cinema } = await (await visit('/get-config')).json();
    expect(cinema.promotional.qrCode).toMatchObject({ enabled: true, urlType: 'trailer' });
});

test('the admin can save, and does not see the key', async () => {
    const shown = await (await server.admin('/api/admin/config')).json();
    expect(JSON.stringify(shown)).not.toMatch(/tmdb|streaming_|made-up-key/i);
    const answer = await save('/api/admin/config', {
        config: { ...shown.config, clockWidget: false },
        env: {},
    });
    expect(answer).toMatchObject({ status: 200, body: { success: true } });
    expect(stored('config.json')).toMatchObject({ ...old, clockWidget: false });
});

test('so can a profile with such a code', async () => {
    const [profile] = await (await server.admin('/api/profiles')).json();
    const answer = await save(
        '/api/profiles/foyer',
        { name: 'Hall', settings: profile.settings },
        'PATCH'
    );
    expect(answer.status).toBe(200);
    expect(stored('profiles.json')[0].name).toBe('Hall');
});

test('reading the library asks nothing from the internet', async () => {
    expect((await save('/api/admin/refresh-media')).body).toMatchObject({ success: true });
    expect(internet.asked.filter(one => !one.startsWith('api.github.com/'))).toEqual([]);
});
