const JellyfinSource = require('../../sources/jellyfin');

const item = (Name, extra) => ({ Id: Name, Name, Type: 'Movie', Genres: ['Drama'], ...extra });
const video = (Width, Height) => ({
    MediaSources: [{ MediaStreams: [{ Type: 'Video', Width, Height }] }],
});

async function titles(items, server, rtMinScore = 0) {
    const client = {
        getItems: async () => ({ Items: items, TotalRecordCount: items.length }),
    };
    const source = new JellyfinSource(
        { name: 'J', type: 'jellyfin', ...server },
        async () => client,
        async raw => ({ title: raw.Name }),
        async () => new Map([['Movies', { id: 'm', type: 'movies' }]]),
        list => list,
        rtMinScore,
        false
    );
    const result = await source.fetchMedia(['Movies'], 'movie', 50);
    return result.map(m => m.title).sort();
}

test('the empty rating settings of config.example.json keep rated items', async () => {
    const items = [item('A', { OfficialRating: 'PG' }), item('B', {})];
    const server = {
        ratingFilter: [],
        ratingFilters: { minCommunityRating: 0, allowedOfficialRatings: [], minUserRating: 0 },
    };
    expect(await titles(items, server)).toEqual(['A', 'B']);
    server.ratingFilters.allowedOfficialRatings = ['R'];
    expect(await titles(items, server)).toEqual(['B']);
});

test('the quality filter recognises widescreen films', async () => {
    const items = [
        item('wide 1080', video(1920, 800)),
        item('wide 4K', video(3840, 1600)),
        item('wide 720', video(1280, 534)),
    ];
    expect(await titles(items, { qualityFilter: '4K' })).toEqual(['wide 4K']);
    expect(await titles(items, { qualityFilter: '1080p' })).toEqual(['wide 1080']);
    expect(await titles(items, { qualityFilter: '720p' })).toEqual(['wide 720']);
});

test('the Rotten Tomatoes minimum looks at the critic rating first', async () => {
    const items = [
        item('good', { CriticRating: 90, CommunityRating: 5 }),
        item('bad', { CriticRating: 40, CommunityRating: 9 }),
        item('community only', { CommunityRating: 8 }),
        item('unrated', {}),
    ];
    expect(await titles(items, {}, 70)).toEqual(['community only', 'good', 'unrated']);
});
