const { countPlexTitles, countJellyfinTitles } = require('../../utils/filter-count');

const libraries = new Map([
    ['Films', { key: '1', id: '1' }],
    ['Series', { key: '2', id: '2' }],
]);

describe('filter preview counts', () => {
    describe('Plex', () => {
        const listing = {
            1: [
                {
                    ratingKey: '1',
                    type: 'movie',
                    year: 1999,
                    contentRating: 'PG',
                    audienceRating: 9.1,
                    rating: 3.1,
                    ratingImage: 'rottentomatoes://image.rating.rotten',
                    Media: [{ videoResolution: '1080' }],
                },
                { ratingKey: '2', type: 'movie', year: 2020, Media: [{ videoResolution: '4k' }] },
            ],
            2: [{ ratingKey: '3', type: 'show', year: 2020 }],
        };
        const client = {
            query: async path => {
                const section = path.match(/sections\/(\d)/)[1];
                if (/\/genre/.test(path)) {
                    return {
                        MediaContainer: {
                            Directory: section === '1' ? [{ key: '9', title: 'Drama' }] : [],
                        },
                    };
                }
                // The listing itself does not name the genre, asking per genre does
                if (/genre=9/.test(path)) return { MediaContainer: { Metadata: [listing[1][0]] } };
                return { MediaContainer: { Metadata: listing[section] } };
            },
        };
        const count = (filters, rtMinScore, server) =>
            countPlexTitles(
                { name: 'filter-count', type: 'plex', yearFilter: '1900', ...server },
                { movies: ['Films'], shows: ['Series'] },
                filters,
                {
                    getClient: async () => client,
                    getLibraries: async () => libraries,
                    rtMinScore,
                }
            );

        test.each([
            ['no filters: not even the stored ones', {}, 3],
            ['years', { years: '2015-2025' }, 2],
            ['quality, which shows do not have', { qualities: '4K' }, 2],
            ['a genre that is missing in the listing', { genres: 'Drama' }, 1],
        ])('%s', async (_name, filters, expected) => {
            expect(await count(filters)).toBe(expected);
        });

        test('the minimum Rotten Tomatoes score', async () => {
            expect(await count({}, 30)).toBe(3);
            expect(await count({}, 60)).toBe(2);
        });

        test('titles without an age rating, as the form or else the server says', async () => {
            const no = { includeUnrated: false };
            expect(await count({ ratings: 'PG' })).toBe(3);
            expect(await count({ ratings: 'PG', ...no })).toBe(1);
            expect(await count({ ratings: 'PG' }, 0, no)).toBe(1);
            expect(await count({ ratings: 'PG', includeUnrated: true }, 0, no)).toBe(3);
        });
    });

    test('Jellyfin counts quality and the minimum score', async () => {
        const film = (Height, CriticRating) => ({
            Name: `film ${Height}`,
            CriticRating,
            MediaSources: [{ MediaStreams: [{ Type: 'Video', Width: (Height * 16) / 9, Height }] }],
        });
        const items = [film(1080, 90), film(1080, 20), film(2160, 90)];
        const count = (filters, rtMinScore) =>
            countJellyfinTitles(
                { name: 'filter-count', type: 'jellyfin' },
                { movies: ['Films'] },
                filters,
                {
                    getClient: async () => ({
                        getItems: async () => ({ Items: items, TotalRecordCount: 3 }),
                    }),
                    getLibraries: async () => libraries,
                    rtMinScore,
                }
            );

        expect(await count({}, 0)).toBe(3);
        expect(await count({ qualities: '1080p' }, 0)).toBe(2);
        expect(await count({ qualities: '1080p' }, 60)).toBe(1);
    });
});
