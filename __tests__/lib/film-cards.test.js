const { forFilmCards } = require('../../lib/film-cards');

const person = (name, thumbUrl) => ({ name, thumbUrl, id: 7, role: 'Somebody' });

test('film cards get only what they show, and only who is in more than one film', () => {
    const films = [
        {
            title: 'One',
            directors: ['A. Maker'],
            cast: [person('Often', '/often.jpg'), person('Once', null), null],
            audioTracks: [{ codec: 'dts' }],
            videoStreams: [{}],
            guids: ['made-up://1'],
        },
        { title: 'Two', cast: ['Often', 'Also once'] },
        { title: 'Three' },
    ];
    const before = structuredClone(films);
    const answer = forFilmCards(films);
    expect(answer).toEqual([
        {
            title: 'One',
            directors: ['A. Maker'],
            cast: [{ name: 'Often', thumbUrl: '/often.jpg' }],
        },
        { title: 'Two', cast: ['Often'] },
        { title: 'Three' },
    ]);
    expect(films).toEqual(before);
    expect(forFilmCards(films)).toBe(answer); // Made once for all screens
});
