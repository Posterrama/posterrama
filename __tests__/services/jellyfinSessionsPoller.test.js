jest.mock('../../utils/logger', () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
}));

const JellyfinSessionsPoller = require('../../services/jellyfinSessionsPoller');

describe('JellyfinSessionsPoller', () => {
    let poller;
    let get;
    const config = {
        mediaServers: [{ type: 'jellyfin', enabled: true, name: 'Living room' }],
    };
    const session = item => ({ Id: 's1', UserName: 'kim', NowPlayingItem: item });

    beforeEach(() => {
        jest.useFakeTimers();
        get = jest.fn();
        poller = new JellyfinSessionsPoller({
            getJellyfinClient: async () => ({ http: { get } }),
            config,
        });
    });

    afterEach(() => {
        poller.stop();
        jest.useRealTimers();
    });

    test('an episode carries its series, the series poster and the server name', async () => {
        get.mockResolvedValue({
            data: [
                session({
                    Id: 'ep1',
                    Type: 'Episode',
                    Name: 'Pilot',
                    SeriesId: 'series1',
                    SeriesName: 'Show',
                    ParentBackdropItemId: 'series1',
                }),
            ],
        });

        poller.start();
        await jest.advanceTimersByTimeAsync(0);

        expect(poller.getSessions().sessions[0]).toMatchObject({
            thumb: '/Items/ep1/Images/Primary',
            grandparentRatingKey: 'series1',
            grandparentThumb: '/Items/series1/Images/Primary',
            art: '/Items/series1/Images/Backdrop',
            serverName: 'Living room',
        });
    });

    test('a movie has its own backdrop and no series poster', async () => {
        get.mockResolvedValue({ data: [session({ Id: 'm1', Type: 'Movie', Name: 'Film' })] });

        poller.start();
        await jest.advanceTimersByTimeAsync(0);

        expect(poller.getSessions().sessions[0]).toMatchObject({
            grandparentThumb: null,
            art: '/Items/m1/Images/Backdrop',
        });
    });

    test('tells which players there are, also while nothing plays on them', async () => {
        const players = [];
        poller.on('players', list => players.push(...list));
        get.mockResolvedValue({
            data: [
                {
                    ...session({ Id: 'm1', Type: 'Movie', Name: 'Film' }),
                    DeviceId: 'tv-1',
                    DeviceName: 'Film room',
                    Client: 'Made-up TV',
                },
                { DeviceId: 'tv-2', DeviceName: 'Bedroom', PlayableMediaTypes: ['Video'] },
                { DeviceId: 'remote', DeviceName: 'Remote', PlayableMediaTypes: [] },
            ],
        });
        poller.start();
        await jest.advanceTimersByTimeAsync(0);
        expect(players.map(one => [one.id, one.name])).toEqual([
            ['jellyfin:tv-1', 'Film room'],
            ['jellyfin:tv-2', 'Bedroom'],
        ]);
        expect(poller.getSessions().sessions[0].playerId).toBe('jellyfin:tv-1');
    });

    test('asks for the library once for each film, and only when a display wants it', async () => {
        get.mockImplementation(async url =>
            url === '/Sessions'
                ? { data: [session({ Id: 'm1', Type: 'Movie', Name: 'Film' })] }
                : { data: [{ Type: 'Folder' }, { Type: 'CollectionFolder', Name: 'Films' }] }
        );
        poller.start();
        await jest.advanceTimersByTimeAsync(20000);
        expect(new Set(get.mock.calls.map(([url]) => url))).toEqual(new Set(['/Sessions']));
        poller.wantsLibraries = true;
        await jest.advanceTimersByTimeAsync(30000);
        expect(poller.getSessions().sessions[0].library).toBe('Films');
        expect(get.mock.calls.filter(([url]) => url === '/Items/m1/Ancestors')).toHaveLength(1);
    });

    test('describes the picture and sound, and names artist and album of a track', () => {
        const poller = new JellyfinSessionsPoller({ getJellyfinClient: jest.fn(), config: {} });
        const processed = item => poller.processSession({ NowPlayingItem: item }, { name: 'J' });

        expect(
            processed({
                Id: 'm',
                Type: 'Movie',
                Name: 'Film',
                Overview: 'Plot',
                Taglines: ['Line'],
                Genres: ['Mystery'],
                OfficialRating: 'PG-13',
                MediaStreams: [
                    {
                        Type: 'Video',
                        Codec: 'hevc',
                        Width: 3840,
                        Height: 1600,
                        VideoRange: 'HDR',
                        VideoRangeType: 'DOVIWithHDR10',
                    },
                    { Type: 'Audio', Codec: 'eac3', Channels: 6 },
                ],
            })
        ).toMatchObject({
            summary: 'Plot',
            tagline: 'Line',
            genres: ['Mystery'],
            contentRating: 'PG-13',
            resolution: '4K',
            audioCodec: 'Dolby Digital+',
            audioChannels: '5.1',
            hasHDR: true,
            hasDolbyVision: true,
        });
        expect(
            processed({
                Id: 't',
                Type: 'Audio',
                Name: 'Track',
                AlbumArtist: 'Artist',
                Album: 'Album',
                AlbumId: 'a',
                AlbumPrimaryImageTag: 'x',
            })
        ).toMatchObject({
            type: 'track',
            grandparentTitle: 'Artist',
            parentTitle: 'Album',
            thumb: '/Items/a/Images/Primary',
        });
    });

    test('survives an outage: backs off, drops stale sessions and recovers', async () => {
        get.mockResolvedValue({ data: [session({ Id: 'm1', Type: 'Movie', Name: 'Film' })] });
        const emitted = [];
        poller.on('sessions', sessions => emitted.push(sessions.length));
        poller.start();
        await jest.advanceTimersByTimeAsync(0);

        get.mockRejectedValue(new Error('offline'));
        await jest.advanceTimersByTimeAsync(5 * 10000);
        expect(poller.getSessions()).toMatchObject({ sessions: [], isActive: true });

        await jest.advanceTimersByTimeAsync(60 * 60 * 1000);
        expect(poller.getNextDelay()).toBe(5 * 60 * 1000);

        get.mockResolvedValue({ data: [session({ Id: 'm2', Type: 'Movie', Name: 'Other' })] });
        await jest.advanceTimersByTimeAsync(5 * 60 * 1000);
        expect(poller.getSessions().sessions).toHaveLength(1);
        expect(poller.getNextDelay()).toBe(10000);
        expect(emitted).toEqual([1, 0, 1]);
    });

    test('drops sessions when the server is disabled', async () => {
        get.mockResolvedValue({ data: [session({ Id: 'm1', Type: 'Movie', Name: 'Film' })] });
        poller.start();
        await jest.advanceTimersByTimeAsync(0);
        poller.config = { mediaServers: [] };
        await jest.advanceTimersByTimeAsync(10000);

        expect(poller.getSessions().sessions).toEqual([]);
    });
});
