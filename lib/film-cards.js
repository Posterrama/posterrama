/**
 * What a screen needs of the films for its film cards. Everything that is known of every film is
 * several megabytes, which takes a television seconds to read.
 */
const UNUSED = ['audioTracks', 'videoStreams', 'guids'];

const nameOf = person => (typeof person === 'string' ? person : person?.name);
const answers = new WeakMap();

/**
 * @template {Record<string, any>} T
 * @param {T[]} films
 * @returns {T[]} The same films, without what no card shows
 */
function forFilmCards(films) {
    const known = answers.get(films);
    if (known) return known;
    // A card is for somebody with several films
    const often = new Set();
    const once = new Set();
    for (const film of films)
        for (const name of new Set((Array.isArray(film?.cast) ? film.cast : []).map(nameOf)))
            (once.has(name) ? often : once).add(name);
    const answer = films.map(film => {
        const less = { ...film };
        for (const key of UNUSED) delete less[key];
        if (Array.isArray(film?.cast))
            Object.assign(less, {
                cast: film.cast
                    .filter(person => often.has(nameOf(person)))
                    .map(person =>
                        typeof person === 'string'
                            ? person
                            : { name: person.name, thumbUrl: person.thumbUrl }
                    ),
            });
        return less;
    });
    answers.set(films, answer);
    return answer;
}

module.exports = { forFilmCards };
