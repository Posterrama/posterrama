const { publicItems } = require('../../routes/helpers/public-item');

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
