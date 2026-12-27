/** Regressions found by running against real Plex and Jellyfin servers. */
const { execFileSync } = require('child_process');
const path = require('path');
const { JellyfinHttpClient } = require('../../utils/jellyfin-http-client');
const { processJellyfinItem, enrichJellyfinItemWithExtras } = require('../../lib/jellyfin-helpers');

test('a failed Plex connection keeps its error code and follows an https:// address', async () => {
    const server = require('net').createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    await new Promise(resolve => server.close(resolve));

    // @ctrl/plex is an ES module, which jest cannot load
    const script = `
        const { createModernPlexClient } = require('./utils/plex-client-ctrl');
        const options = { hostname: process.argv[1], port: ${port}, token: 'x', timeout: 2000 };
        createModernPlexClient(options).catch(e => console.log('RESULT', e.code, e.message));`;
    for (const [hostname, url] of [
        ['127.0.0.1', `http://127.0.0.1:${port}`],
        ['https://127.0.0.1', `https://127.0.0.1:${port}`],
    ]) {
        const output = execFileSync(process.execPath, ['-e', script, hostname], {
            cwd: path.join(__dirname, '..', '..'),
            encoding: 'utf8',
        });
        expect(output).toContain('RESULT ECONNREFUSED');
        expect(output).toContain(url);
    }
});

test('Jellyfin counts are only partial when a library is larger than the sample', async () => {
    const client = new JellyfinHttpClient({ hostname: 'h', port: 1, apiKey: 'k' });
    const answer = total => ({ Items: [{ Genres: ['Drama'] }], TotalRecordCount: total });
    for (const [total, partial] of [
        [14, false],
        [51, true],
    ]) {
        client.http = { get: async () => ({ data: answer(total) }) };
        client.getItems = async () => answer(total);
        expect(await client.getGenresWithCounts(['l'])).toMatchObject({ partial });
        expect(await client.getQualitiesWithCounts(['l'])).toMatchObject({ partial });
    }
});

test('only people with a photo get an image address', async () => {
    const item = await processJellyfinItem(
        {
            Id: 'm',
            Name: 'Movie',
            Type: 'Movie',
            ImageTags: { Primary: 't' },
            People: [
                { Id: 'a', Name: 'A', Type: 'Actor', PrimaryImageTag: 'x' },
                { Id: 'b', Name: 'B', Type: 'Actor' },
            ],
        },
        { name: 'J', type: 'jellyfin' },
        {}
    );
    expect(item.cast[0].thumbUrl).toContain('/image?server=J');
    expect(item.cast[1].thumbUrl).toBeUndefined();
});

describe('Jellyfin with an API key, which belongs to no user', () => {
    // Jellyfin 12 answers 400 to these requests when no user is given
    const client = new JellyfinHttpClient({
        hostname: 'h',
        port: 1,
        apiKey: 'k',
        retryMaxRetries: 0,
    });
    beforeEach(() => {
        client.http = {
            get: async (url, { params } = {}) => {
                if (url === '/Users') return { data: [{ Id: 'u1' }] };
                if (url === '/Users/u1/Items/i1') return { data: { Id: 'i1' } };
                if (params?.userId === 'u1') return { data: [{ Id: url }] };
                throw Object.assign(new Error('400'), { response: { status: 400 } });
            },
        };
    });

    test('details, trailers and extras of an item can be read', async () => {
        expect(await client.getItem('i1')).toEqual({ Id: 'i1' });
        expect(await client.getLocalTrailers('i1')).toEqual([{ Id: '/Items/i1/LocalTrailers' }]);
        expect(await client.getSpecialFeatures('i1')).toEqual([
            { Id: '/Items/i1/SpecialFeatures' },
        ]);
    });
});

test('posterpack items, which only have an id, get their trailer and theme', async () => {
    const client = {
        getLocalTrailers: async id => [{ Id: `${id}-trailer`, Name: 'Trailer' }],
        getSpecialFeatures: async () => [],
        getThemeSongs: async id => [{ Id: `${id}-theme` }],
    };
    const item = await enrichJellyfinItemWithExtras(
        { id: 'jellyfin_abc', title: 'Movie' },
        { name: 'J', type: 'jellyfin' },
        client
    );
    expect(item.extras[0].key).toBe('abc-trailer');
    expect(item.themeSongs[0].Id).toBe('abc-theme');
});
