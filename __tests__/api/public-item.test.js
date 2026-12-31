const { publicItems, screenItems, pickSome } = require('../../routes/helpers/public-item');

const film = (title, extra) => ({
    title,
    cast: [...Array.from({ length: 30 }, (_, i) => ({ name: `${title} actor ${i}` })), ...extra],
});

test('an actor with small parts in several films stays, so the film cards find all of them', () => {
    const extra = { name: 'Someone Small', role: 'Waiter', thumbUrl: '/image?x' };
    const [one, two, three] = publicItems([film('A', [extra]), film('B', [extra]), film('C', [])]);

    expect(one.cast).toHaveLength(21);
    expect(two.cast.at(-1)).toEqual(extra);
    expect(three.cast).toHaveLength(20);
});

test('a screen gets of each title only what it shows', () => {
    const cast = Array.from({ length: 50 }, (_, i) => ({
        name: `P${i}`,
        role: 'R',
        thumbUrl: '/t',
    }));
    const [item] = screenItems([
        {
            title: 'A',
            posterUrl: '/p',
            tagline: null,
            cast,
            guids: ['x'],
            collections: ['y'],
            audioTracks: [{ codec: 'eac3' }, { codec: 'aac' }],
        },
    ]);
    expect(item).toEqual({
        title: 'A',
        posterUrl: '/p',
        cast: ['P0', 'P1', 'P2', 'P3', 'P4'].map(name => ({ name })),
        audioTracks: [{ codec: 'eac3' }],
    });
});

test('a part of the library is different titles, and all of it when it is small', () => {
    const items = Array.from({ length: 100 }, (_, i) => i);
    const some = pickSome(items, 30);
    expect(new Set(some).size).toBe(30);
    expect(items).toEqual(Array.from({ length: 100 }, (_, i) => i)); // Left as it was
    expect(pickSome(items, 100)).toBe(items);
    expect(pickSome(items, 2, () => 0.999)).toEqual([99, 0]);
});
