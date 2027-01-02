const { linkOwnMotion, withoutMotion } = require('../../lib/own-motion');

const film = (title, year, more = {}) => ({
    key: `plex-${title}-${year}`,
    title,
    year,
    type: 'movie',
    posterUrl: '/p.jpg',
    ...more,
});
const moving = (title, year, more = {}) => ({
    key: `local-${title}`,
    title,
    year,
    type: 'motion',
    isMotionPoster: true,
    motionPosterUrl: `/m/${title}.mp4`,
    source: 'local',
    ...more,
});

describe('moving posters of your own', () => {
    test('belong to the film they are of, which comes by once', () => {
        const media = [
            film('Paper Cómet', 2021),
            film('Glass Harbour', 2022),
            moving('paper comet', '2021'),
        ];
        const all = linkOwnMotion(media);
        expect(all.map(one => one.key)).toEqual([
            'plex-Paper Cómet-2021',
            'plex-Glass Harbour-2022',
        ]);
        expect(all[0].motionPosterUrl).toBe('/m/paper comet.mp4');
        expect(all[0].isMotionPoster).toBeUndefined();
        expect(all[1].motionPosterUrl).toBeUndefined();
        // What the sources gave stays as it was, as it is kept for the next time
        expect(media[0].motionPosterUrl).toBeUndefined();
    });

    test('stay a title of their own when the film is not there, or is another one', () => {
        for (const media of [
            [film('Glass Harbour', 2022), moving('Paper Comet', 2021)],
            [film('Paper Comet', 1961), moving('Paper Comet', 2021)],
            [film('Paper Comet', 2021, { comingSoon: true }), moving('Paper Comet', 2021)],
            [film('Paper Comet', 2021, { type: 'game' }), moving('Paper Comet', 2021)],
        ])
            expect(linkOwnMotion(media)).toEqual(media);
    });

    test('without a year only when there is one film with that name', () => {
        const one = linkOwnMotion([film('Paper Comet', 2021), moving('Paper Comet', null)]);
        expect(one).toHaveLength(1);
        const two = [
            film('Paper Comet', 2021),
            film('Paper Comet', 1961),
            moving('Paper Comet', null),
        ];
        expect(linkOwnMotion(two)).toEqual(two);
    });

    test('a film in two libraries gets it in both', () => {
        const all = linkOwnMotion([
            film('Paper Comet', 2021),
            film('Paper Comet', 2021, { key: 'jellyfin-1' }),
            moving('Paper Comet', 2021),
        ]);
        expect(all.map(one => one.motionPosterUrl)).toEqual([
            '/m/Paper Comet.mp4',
            '/m/Paper Comet.mp4',
        ]);
    });

    test('outside cinema the film is there, and its moving poster is not', () => {
        const all = withoutMotion([
            film('Paper Comet', 2021, { motionPosterUrl: '/m/a.mp4' }),
            moving('Glass Harbour', 2022),
            null,
        ]);
        expect(all).toEqual([film('Paper Comet', 2021)]);
    });
});
