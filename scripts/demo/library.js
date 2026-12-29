/** The made-up library: which titles are used with the settings of now, and how many there are */
const { state } = require('./state');
const { comingSoonSources } = require('../../lib/coming-soon');

const list = value =>
    (Array.isArray(value) ? value : String(value || '').split(','))
        .map(one => String(one).trim())
        .filter(Boolean);

const inYears = (year, text) =>
    !list(text).length ||
    list(text).some(part => {
        const [from, to = from] = part.split('-').map(Number);
        return year >= from && year <= to;
    });

/** Made-up collections and playlists: which titles are in them */
const COLLECTIONS = {
    'Short evenings': title => title.runtime < 105,
    'New this decade': title => title.year > 2020,
};
const PLAYLISTS = { 'For the weekend': title => title.rating >= 7.8 };

/** The names of the choices differ between a source and the pages that count */
const rulesOf = one => ({
    lists: [
        ...list(one.collectionNames ?? one.collections).map(name => COLLECTIONS[name]),
        ...list(one.playlistNames ?? one.playlists).map(name => PLAYLISTS[name]),
    ],
    years: one.yearFilter ?? one.years,
    genres: list(one.genreFilter ?? one.genres),
    ratings: list(one.ratingFilter ?? one.ratings),
    qualities: list(one.qualityFilter ?? one.qualities),
    days: (one.recentlyAddedOnly ?? one.recentOnly) ? (one.recentlyAddedDays ?? one.recentDays) : 0,
});

const fits = rules => title =>
    (!rules.lists.length || rules.lists.some(has => has?.(title))) &&
    inYears(title.year, rules.years) &&
    (!rules.genres.length || title.genres.some(one => rules.genres.includes(one))) &&
    (!rules.ratings.length || rules.ratings.includes(title.contentRating)) &&
    (!rules.qualities.length || rules.qualities.includes(title.quality)) &&
    (!rules.days || Date.now() - title.addedAtMs < rules.days * 24 * 60 * 60 * 1000);

/** All titles of a server in these libraries; without any chosen in all of them */
function of(type, names = [], rules = {}) {
    return state.library
        .filter(one => one.source === type)
        .filter(one => !names.length || names.includes(one.library))
        .filter(fits(rulesOf(rules)));
}

const isShow = one => one.type === 'show';

/** What Plex and Jellyfin give with the settings of now: { server, type, all, used } */
function servers() {
    const { movies = 300, shows = 100 } = state.config.libraryLimits || {};
    return (state.config.mediaServers || [])
        .filter(one => one.enabled && ['plex', 'jellyfin'].includes(one.type))
        .map(one => {
            const names = [...(one.movieLibraryNames || []), ...(one.showLibraryNames || [])];
            const all = of(one.type, names, one);
            return {
                server: one.name,
                type: one.type,
                all,
                used: [
                    ...all.filter(title => !isShow(title)).slice(0, movies),
                    ...all.filter(isShow).slice(0, shows),
                ],
            };
        });
}

/** Your own files: a poster is a title, named like “Title (2024).jpg” */
function files() {
    if (!state.config.localDirectory?.enabled) return [];
    return Object.entries(state.files)
        .filter(([path]) => /^posters\/.+\.(jpe?g|png|webp|gif|bmp)$/i.test(path))
        .map(([path, { url }]) => {
            const [, title, year] = /^posters\/(.+?)(?: \((\d{4})\))?\.\w+$/.exec(path);
            const known = state.library.find(one => one.posterUrl === url);
            const plain = { type: 'movie', genres: [], cast: [], directors: [], runtime: null };
            return {
                ...(known || { ...plain, addedAtMs: Date.now(), backgroundUrl: url }),
                key: `local-${path}`,
                title,
                year: Number(year) || null,
                source: 'local',
                posterUrl: url,
                thumbnailUrl: url,
            };
        });
}

const titles = () => [...servers().flatMap(one => one.used), ...files()];

function coming() {
    const types = comingSoonSources(state.config).map(one => one.type);
    const { daysAhead = 60, maxItems = 20 } = state.config.comingSoon || {};
    const until = Date.now() + daysAhead * 24 * 60 * 60 * 1000;
    return state.coming
        .filter(one => types.includes(one.source) && Date.parse(one.releaseDate) < until)
        .slice(0, maxItems);
}

const playlist = () => [...titles(), ...coming()];

/** The answer after reading the library */
function counts() {
    const numbers = titles => ({
        movies: titles.filter(one => !isShow(one)).length,
        shows: titles.filter(isShow).length,
    });
    const items = playlist();
    return {
        success: true,
        message: `Media playlist successfully refreshed. ${items.length} items found.`,
        refreshing: false,
        itemCount: items.length,
        lastRefresh: Date.now(),
        missingLibraries: [],
        failedSources: [],
        libraryCounts: servers().map(({ server, type, all, used }) => {
            const [available, now] = [numbers(all), numbers(used)];
            return {
                server,
                type,
                movies: { available: available.movies, used: now.movies },
                shows: { available: available.shows, used: now.shows },
            };
        }),
    };
}

/** Each value once, with how often it is there: [[value, count]] */
function tally(type, read) {
    const found = new Map();
    for (const title of of(type))
        for (const value of [read(title)].flat()) found.set(value, (found.get(value) || 0) + 1);
    return [...found].sort(([a], [b]) => a.localeCompare(b));
}

/** What there is to choose from, as the server tells it */
function groups(type) {
    const choices = lists =>
        Object.keys(lists).map(name => ({ name, count: of(type).filter(lists[name]).length }));
    return {
        collections: choices(COLLECTIONS),
        playlists: choices(PLAYLISTS),
        musicPlaylists: [],
        partial: false,
    };
}

module.exports = { of, groups, list, titles, coming, playlist, counts, tally };
