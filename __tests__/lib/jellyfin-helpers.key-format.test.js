const { processJellyfinItem } = require('../../lib/jellyfin-helpers');

describe('jellyfin-helpers: processed item key format', () => {
    test('includes server name in key when available', async () => {
        const client = {
            getImageUrl: jest.fn(() => 'http://example.invalid/image'),
        };
        const serverConfig = {
            name: 'MyServer',
        };
        const item = {
            Id: '171',
            Name: 'Example Movie',
            Type: 'Movie',
            ImageTags: { Primary: 'tag1' },
            BackdropImageTags: [],
        };

        const processed = await processJellyfinItem(item, serverConfig, client);
        expect(processed).toBeTruthy();
        expect(processed.key).toBe('jellyfin_MyServer_171');
        expect(processed.serverName).toBe('MyServer');
    });

    test('a trailer on YouTube that the server knows comes along', async () => {
        const client = { getImageUrl: () => 'http://example.invalid/image' };
        const item = { Id: '1', Name: 'Tin Kites', Type: 'Movie', ImageTags: { Primary: 'a' } };
        const trailerOf = async RemoteTrailers =>
            (await processJellyfinItem({ ...item, RemoteTrailers }, { name: 'Den' }, client))
                .youtubeTrailerId;
        const other = { Url: 'https://videos.example/tin-kites' };
        const onYouTube = { Url: 'https://www.youtube.com/watch?v=madeUpFilm1' };
        expect(await trailerOf([other, onYouTube])).toBe('madeUpFilm1');
        expect(await trailerOf([other])).toBeUndefined();
        expect(await trailerOf(undefined)).toBeUndefined();
    });

    test('falls back to legacy key when server name is missing', async () => {
        const client = {
            getImageUrl: jest.fn(() => 'http://example.invalid/image'),
        };
        const serverConfig = {
            name: '',
        };
        const item = {
            Id: '171',
            Name: 'Example Movie',
            Type: 'Movie',
            ImageTags: { Primary: 'tag1' },
            BackdropImageTags: [],
        };

        const processed = await processJellyfinItem(item, serverConfig, client);
        expect(processed).toBeTruthy();
        expect(processed.key).toBe('jellyfin_171');
    });
});
