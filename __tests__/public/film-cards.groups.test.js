/** Lists of people and genres can come from a posterpack of somebody else */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

let win;
beforeAll(() => {
    win = new JSDOM('<!DOCTYPE html><body></body>', { runScripts: 'outside-only' }).window;
    win.console = { log() {}, warn() {}, error() {} };
    win.eval(fs.readFileSync(path.join(__dirname, '../../public/wallart/film-cards.js'), 'utf8'));
});
afterAll(() => win.close());

const films = [
    { title: 'A', cast: [null, 'Ada', { name: 'Bo' }], directors: [null, 'Cy'], genres: ['Drama'] },
    { title: 'B', cast: 'Ada', directors: { name: 'Cy' }, genres: [{}, 7, 'Drama'] },
    { title: 'C', cast: [{ name: { a: 1 } }, {}], directors: [''], genres: null },
    null,
];
const groups = mode =>
    Object.fromEntries(
        [...win.FilmCards.groupFilms(films, mode, 1)].map(([key, group]) => [
            key,
            group.films.length,
        ])
    );

test('holes and things of another kind do not count', () => {
    expect(groups('actor')).toEqual({ Ada: 1, Bo: 1 });
    expect(groups('director')).toEqual({ Cy: 1 });
    expect(groups('genre')).toEqual({ Drama: 2 });
});
