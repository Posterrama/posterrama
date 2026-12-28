/**
 * The made-up house of the online demo: its films, screens, profiles and files. The films and their
 * posters are those of the website; nothing here exists.
 */
const { POSTERS } = require('../../website/posters');
const { CD_COVERS, GAMES } = require('./covers');
const example = require('../../config.example.json');
const deepMerge = require('../../utils/deep-merge');

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const START = Date.now();
const ago = ms => new Date(START - ms).toISOString();

/* What the website does not say about its films: tagline, story, rating, age, director, cast */
const MORE = {
    'orbit-nine': [
        'Eight came back',
        'A repair crew finds a ninth ring around a station that was built with eight.',
        8.1,
        'PG-13',
        'Mara Lindqvist',
        ['Ivo Brandt', 'Selma Oduya'],
    ],
    'the-last-lighthouse': [
        'Keep the light on',
        'The keeper of a lighthouse without ships sees a signal from the sea.',
        7.8,
        'PG',
        'Jonah Abbott',
        ['Greta Maas', 'Ivo Brandt'],
    ],
    salt: [
        'Water is worth more than gold',
        'Two sisters bring one barrel of water across the white desert.',
        7.4,
        'PG-13',
        'Jonah Abbott',
        ['Selma Oduya', 'Pim Achterberg'],
    ],
    'paper-tigers': [
        'The perfect crime needs perfect folding',
        'A club of origami lovers steals the smallest painting in the world.',
        7.6,
        'PG',
        'Ines Carvalho',
        ['Pim Achterberg', 'Noor Haddad'],
    ],
    moth: [
        'Do not turn on the lamp',
        'Something in the attic comes a little closer with every light in the house.',
        6.9,
        'R',
        'Mara Lindqvist',
        ['Noor Haddad', 'Greta Maas'],
    ],
    fathom: [
        'Down is the only way out',
        'A diver hears someone knock on the outside of the hull.',
        7.9,
        'PG-13',
        'Mara Lindqvist',
        ['Selma Oduya', 'Ivo Brandt'],
    ],
    'the-cartographer': [
        'Every map has an edge',
        'A mapmaker draws an island for fun, and is asked to come and rule it.',
        8.3,
        'PG',
        'Jonah Abbott',
        ['Ivo Brandt', 'Noor Haddad'],
    ],
    'night-bus': [
        'Last stop: maybe',
        'Two strangers fall asleep on the wrong bus, three nights in a row.',
        7.2,
        'PG',
        'Ines Carvalho',
        ['Noor Haddad', 'Pim Achterberg'],
    ],
    static: [
        'Someone is on channel zero',
        'A television repairer gets messages from a station that closed in 1981.',
        7.7,
        'TV-14',
        'Mara Lindqvist',
        ['Greta Maas', 'Pim Achterberg'],
    ],
    'two-minutes-to-dawn': [
        'One night. One bridge.',
        'A small unit has until sunrise to bring a whole village across the river.',
        8.0,
        'R',
        'Jonah Abbott',
        ['Ivo Brandt', 'Selma Oduya'],
    ],
    'the-understudy': [
        'Know every line but your own',
        'On opening night the star does not appear, and nobody seems to notice.',
        7.5,
        'PG-13',
        'Ines Carvalho',
        ['Greta Maas', 'Noor Haddad'],
    ],
    'down-the-well': [
        'Make a wish. Then run.',
        'A girl climbs down for her coin and finds everybody else’s wishes.',
        7.8,
        'PG',
        'Ines Carvalho',
        ['Selma Oduya', 'Greta Maas'],
    ],
    avalanche: [
        'The mountain remembers',
        'A rescue team hears its own voices in the snow.',
        null,
        'PG-13',
        'Mara Lindqvist',
        ['Ivo Brandt', 'Greta Maas'],
    ],
    glasshouse: [
        'Everybody can see in',
        'Each season another family moves into a house without walls.',
        8.2,
        'TV-14',
        'Ines Carvalho',
        ['Noor Haddad', 'Selma Oduya'],
    ],
    'red-kites': [
        'Hold on tight',
        'A brother and sister follow a kite that will not come down.',
        7.6,
        'G',
        'Jonah Abbott',
        ['Pim Achterberg', 'Selma Oduya'],
    ],
    'cold-harvest': [
        'The field gives back',
        'After a long winter a farmer finds footprints that begin in the middle of the field.',
        null,
        'PG-13',
        'Jonah Abbott',
        ['Greta Maas', 'Ivo Brandt'],
    ],
};
const SERIES = ['static', 'glasshouse'];
const IN_JELLYFIN = ['red-kites', 'night-bus', 'salt', 'glasshouse'];
const IN_FILES = ['moth', 'down-the-well'];
/* On its way: days from now */
const COMING = { avalanche: 12, 'cold-harvest': 26, glasshouse: 6 };

const minutesOf = text => {
    const [, hours, minutes] = /(\d+)h (\d+)m/.exec(text);
    return hours * 60 + Number(minutes);
};

/** @param {string} base - The address of the demo, ending in a slash */
function titles(base) {
    const all = POSTERS.map((one, index) => {
        const [tagline, overview, rating, contentRating, director, cast] = MORE[one.slug] || [];
        const poster = `${base}posters/${one.slug}.webp`;
        const isSeries = SERIES.includes(one.slug);
        const from = IN_FILES.includes(one.slug)
            ? 'local'
            : IN_JELLYFIN.includes(one.slug)
              ? 'jellyfin'
              : 'plex';
        const sharp = index % 3 !== 2;
        const added = START - (index * 9 + 1) * DAY;
        return {
            key: `${from}-Home-${one.slug}`,
            slug: one.slug,
            type: isSeries ? 'show' : 'movie',
            title: one.title,
            year: one.year,
            tagline,
            overview,
            rating,
            contentRating,
            genres: [one.genre],
            directors: [director],
            directorsDetailed: [{ name: director, thumbUrl: null }],
            cast: (cast || []).map(name => ({ name, thumbUrl: null })),
            studios: ['Paper Moon Pictures'],
            runtime: minutesOf(one.runtime),
            runtimeMs: minutesOf(one.runtime) * MINUTE,
            posterUrl: poster,
            thumbnailUrl: poster,
            backgroundUrl: one.wide ? `${base}posters/${one.slug}-wide.webp` : poster,
            clearLogoUrl: null,
            quality: sharp ? '4K' : '1080p',
            qualityLabel: sharp ? '4K' : '1080p',
            hasHDR: sharp,
            hasDolbyVision: false,
            audioTracks: [{ codec: 'truehd', channels: 8, language: 'English' }],
            aspectRatio: '2.39',
            library: isSeries ? 'Series' : 'Films',
            source: from,
            guids: [],
            addedAt: added,
            addedAtMs: added,
        };
    });
    const library = all.filter(one => !(one.slug in COMING) || one.type === 'show');
    const coming = all
        .filter(one => one.slug in COMING)
        .map(one => {
            const date = new Date(START + COMING[one.slug] * DAY);
            const isSeries = one.type === 'show';
            const source = isSeries ? 'sonarr' : 'radarr';
            return {
                ...one,
                key: `${source}_${one.slug}`,
                source,
                comingSoon: true,
                year: isSeries ? one.year : date.getFullYear(),
                releaseDate: isSeries ? date.toISOString() : date.toISOString().slice(0, 10),
                releaseKind: isSeries ? 'episode' : 'cinema',
                ...(isSeries && { releaseSeason: 3, releaseEpisode: 1 }),
                rating: null,
            };
        })
        .sort((a, b) => a.releaseDate.localeCompare(b.releaseDate));
    return { library, coming };
}

const albums = base =>
    CD_COVERS.map(({ file, title, artist, year, genre }, index) => ({
        key: `plex-Home-album-${index}`,
        type: 'music',
        source: 'plex',
        title,
        year,
        artist,
        artistPhoto: null,
        artistGenres: [genre],
        genres: [genre],
        posterUrl: `${base}covers/${file}`,
        thumbnailUrl: `${base}covers/${file}`,
        backgroundUrl: null,
        rating: 8,
    }));

const games = base =>
    GAMES.map(({ file, title, year, platform }, index) => ({
        key: `romm-Home-${index}`,
        type: 'game',
        source: 'romm',
        title,
        year,
        platform,
        platforms: [platform],
        posterUrl: `${base}covers/${file}`,
        thumbnailUrl: `${base}covers/${file}`,
        backgroundUrl: null,
    }));

/** The settings: the example with sources that look connected. `true` is a key nobody can see. */
const settings = () =>
    deepMerge({}, example, {
        cinemaMode: false,
        wallartMode: { enabled: true, density: 'medium' },
        cinema: { metadata: { specs: { style: 'icons-text' } } },
        serverName: 'Posterrama demo',
        mediaServers: [
            {
                ...example.mediaServers[0],
                name: 'Home',
                enabled: true,
                hostname: '192.168.1.20',
                movieLibraryNames: ['Films'],
                showLibraryNames: ['Series'],
                musicLibraryNames: ['Music'],
                libraries: undefined,
            },
            {
                ...example.mediaServers[1],
                name: 'Upstairs',
                enabled: true,
                hostname: '192.168.1.21',
                port: 8096,
                movieLibraryNames: ['Films'],
                showLibraryNames: ['Series'],
            },
            {
                name: 'RomM',
                type: 'romm',
                enabled: false,
                url: 'http://192.168.1.22:8080',
                username: 'posters',
                password: true,
                selectedPlatforms: [],
            },
        ],
        tmdbSource: { apiKey: true },
        streamingSources: { enabled: false, region: 'US', minRating: 0, newReleases: false },
        comingSoon: {
            enabled: true,
            sources: [
                { type: 'radarr', enabled: true, url: 'http://192.168.1.20:7878', apiKey: true },
                { type: 'sonarr', enabled: true, url: 'http://192.168.1.20:8989', apiKey: true },
            ],
        },
        localDirectory: { enabled: true },
        baseUrl: '',
        mqtt: {
            enabled: true,
            broker: { host: '192.168.1.10', username: 'posterrama', password: true },
            externalUrl: '',
        },
        filmNight: { screens: ['hall', 'living-room'] },
    });

const profiles = () => [
    {
        id: 'cinema-poster',
        name: 'Cinema poster',
        description: 'One big poster, like in the hall of a cinema',
        settings: {
            cinemaMode: true,
            wallartMode: { enabled: false },
            cinema: {
                header: { text: 'Now Playing' },
                nowPlaying: { enabled: true },
                ambilight: { enabled: true, strength: 70 },
            },
        },
    },
    {
        id: 'quiet',
        name: 'Quiet',
        description: 'A slow screensaver without a clock',
        settings: {
            cinemaMode: false,
            wallartMode: { enabled: false },
            clockWidget: false,
            transitionIntervalSeconds: 60,
        },
    },
];

const BROWSERS = {
    tv: 'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.0.0 Safari/537.36',
    pi: 'Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    ipad: 'Mozilla/5.0 (iPad; CPU OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/604.1',
};

const screens = () =>
    [
        ['living-room', 'Living room', 'Above the sofa', 'tv', 1920, 1080],
        ['hall', 'Hall', 'Next to the door', 'pi', 1080, 1920, { profileId: 'cinema-poster' }],
        ['kitchen', 'Kitchen', 'On the fridge', 'ipad', 1180, 820, { profileId: 'quiet' }],
        ['home-cinema', 'Home cinema', 'Attic', 'tv', 1920, 1080, { isDark: true }],
        ['study', 'Study', '', 'pi', 1920, 1080, { isAway: true, profileId: 'quiet' }],
    ]
        .map(([id, name, location, browser, w, h, more], index) => ({
            id,
            name,
            location,
            tags: [],
            profileId: null,
            settingsOverride: {},
            plexUsername: null,
            createdAt: ago((200 - index * 20) * DAY),
            lastSeenAt: ago(more?.isAway ? 140 * MINUTE : 0),
            clientInfo: { userAgent: BROWSERS[browser], screen: { w, h, dpr: 1 } },
            // Only of the demo: what somebody did with it by hand
            by: { step: index * 3, paused: false, isDark: false, isAway: false, isNew: false },
            ...more,
        }))
        .map(({ isDark = false, isAway = false, ...one }) => ({
            ...one,
            by: { ...one.by, isDark, isAway },
        }));

/** Your own files: path → { size, url }, the url for the ones that are pictures */
function files(base) {
    const poster = slug => `${base}posters/${slug}.webp`;
    const size = (index, large) => (large ? 2400000 : 310000) + index * 48211;
    const all = {};
    const add = (folder, slug, file = slug) => {
        const { title, year } = POSTERS.find(one => one.slug === slug);
        const count = Object.keys(all).length;
        all[`${folder}/${title} (${year}).webp`] = { size: size(count), url: poster(file) };
    };
    for (const slug of IN_FILES) add('posters', slug);
    for (const slug of ['moth', 'red-kites']) add('backgrounds', slug, `${slug}-wide`);
    for (const [index, one] of POSTERS.slice(0, 5).entries())
        all[`complete/plex-export/${one.title} (${one.year}).zip`] = {
            size: size(index, true),
            url: poster(one.slug),
            inside: ['poster', 'background', 'metadata'],
        };
    return all;
}

module.exports = { titles, albums, games, settings, profiles, screens, files, START };
