const { genreMatcher, ratingMatcher } = require('../../utils/content-filters');

test.each([
    ['Music', 'music', true],
    ['Music', 'Musical', false],
    ['Drama, War', 'War', true],
    ['War', 'War & Politics', false],
    [['Sci-Fi'], 'sci-fi', true],
    // One genre with a comma in its name, stored between others
    ['Drama,Food, Home and Garden,War', 'Food, Home and Garden', true],
    ['Drama,Food', 'Food, Home and Garden', false],
])('genre filter %j and genre %j', (filter, genre, expected) => {
    expect(genreMatcher(filter)(genre)).toBe(expected);
});

test('nothing chosen is no filter', () => {
    for (const empty of ['', ' , ', null, undefined, []]) {
        expect(genreMatcher(empty)).toBeNull();
        expect(ratingMatcher(empty)).toBeNull();
    }
});

test('age ratings: any case, one string or a list, with or without unrated titles', () => {
    expect(ratingMatcher('PG,PG-13')('pg-13')).toBe(true);
    expect(ratingMatcher(['PG'])('R')).toBe(false);
    expect(ratingMatcher(['PG'])(null)).toBe(true);
    expect(ratingMatcher(['PG'], false)('')).toBe(false);
});
