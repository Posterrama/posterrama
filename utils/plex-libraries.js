/**
 * The libraries of a Plex server by name. A film library and a series library can have the same
 * name, such as "Kids", so finding one takes its type as well.
 */

/**
 * @param {Array<{title: string, type: string, key: string}>} sections - As Plex lists them
 * @returns {Map<string, any>} One library per name; the others with that name are in `sameName`
 */
function librariesByName(sections) {
    const byName = new Map();
    for (const section of sections) {
        const others = (byName.get(section.title) || []).filter(one => one.type !== section.type);
        byName.set(section.title, [section, ...others]);
    }
    return new Map(
        [...byName].map(([name, [library, ...sameName]]) => [
            name,
            sameName.length ? { ...library, sameName } : library,
        ])
    );
}

/**
 * Every library, also those that share their name.
 * @param {Map<string, any>} libraries
 * @returns {Array<[string, any]>}
 */
const allLibrariesOf = libraries =>
    [...libraries].flatMap(([name, library]) =>
        [library, ...(library?.sameName || [])].map(
            one => /** @type {[string, any]} */ ([name, one])
        )
    );

/**
 * The library with this name; of several, the one of this type.
 * @param {Map<string, any>} libraries
 * @param {string} name
 * @param {string} type - 'movie', 'show' or 'artist'
 */
const findLibrary = (libraries, name, type) => {
    const library = libraries.get(name);
    return library?.sameName?.find(one => one.type === type) || library;
};

module.exports = { librariesByName, allLibrariesOf, findLibrary };
