// Every setting for how the screens look, once: the Look page, search and the tests use this list.

export const MODES = [
    ['screensaver', 'Screensaver', 'One film at a time over its own artwork, with a clock.'],
    ['wallart', 'Wallart', 'A wall full of posters that change one by one.'],
    ['cinema', 'Cinema', 'One poster, like the light box at a cinema. Best on an upright screen.'],
];

/** What a look of your own keeps of the cinema settings */
export const LOOK_PARTS = [
    'poster',
    'background',
    'globalEffects',
    'metadata',
    'promotional',
    'header',
    'footer',
    'ambilight',
    'orientation',
];
/** A look of your own as settings, like the ready-made ones */
export function settingsOf(look) {
    const set = {};
    const walk = (value, path) => {
        if (value && typeof value === 'object' && !Array.isArray(value))
            for (const [key, part] of Object.entries(value)) walk(part, `${path}.${key}`);
        else if (value !== undefined) set[path] = value;
    };
    for (const part of LOOK_PARTS) walk(look[part], `cinema.${part}`);
    walk(look.typography, 'cinema.globalEffects');
    return set;
}

export const modeOf = config =>
    config?.cinemaMode ? 'cinema' : config?.wallartMode?.enabled ? 'wallart' : 'screensaver';

const ORIENTATION = [
    ['auto', 'As the screen reports'],
    ['landscape-flipped', 'Turned around'],
];
/** Home Assistant and older settings also know lying down and upright, which come out the same */
const hangs = stored => (String(stored).endsWith('-flipped') ? 'landscape-flipped' : 'auto');
export const TURNS = [
    [0, 'Not turned'],
    [90, 'Quarter turn right'],
    [180, 'Upside down'],
    [270, 'Quarter turn left'],
];
export const TURN_HELP =
    'For a TV that hangs on its side but cannot turn the picture itself. Is the picture upside down? Then take the other quarter turn.';
const TURN = {
    key: 'displayRotation',
    label: 'Turn the picture',
    help: TURN_HELP,
    type: 'select',
    options: TURNS,
    def: 0,
};
const turned = v => TURNS.find(([id]) => id === v(TURN.key))?.[1];
const GAMES = {
    key: 'wallartMode.gamesOnly',
    label: 'Games only',
    help: 'Applies to Cinema, the screensaver and the wall.',
    type: 'switch',
    def: false,
    needs: 'romm',
    clears: 'wallartMode.musicMode.enabled',
};
const MUSIC = 'wallartMode.musicMode.enabled';
/** One choice, kept as the two settings it always was */
const CONTENT = {
    key: MUSIC,
    label: 'On the wall',
    help: 'Games are box art from RomM, and are there in Cinema and the screensaver too. Music shows the album covers of your Plex library.',
    type: 'choice',
    options: [
        ['films', 'Films and series'],
        ['games', 'Games'],
        ['music', 'Music'],
    ],
    def: false,
    asks: v => (v(MUSIC) ? 'music' : v(GAMES.key) ? 'games' : 'films'),
    answers: chosen => ({ [MUSIC]: chosen === 'music', [GAMES.key]: chosen === 'games' }),
    comesFrom: { games: 'romm', music: 'music' },
};
const LEVELS = [
    ['low', 'Few'],
    ['medium', 'Normal'],
    ['high', 'Many'],
    ['ludicrous', 'Packed'],
];
const FONTS = [
    ['system', 'System'],
    ['cinematic', 'Cinematic (Bebas Neue)'],
    ['classic', 'Classic (Playfair)'],
    ['modern', 'Modern (Montserrat)'],
    ['elegant', 'Elegant (Cormorant)'],
    ['marquee', 'Marquee (Broadway)'],
    ['poster', 'Poster (Oswald)'],
    ['epic', 'Epic (Cinzel)'],
];
export const TRANSITIONS = [
    ['dissolve', 'Through the dark'],
    ['lamp', 'The lamp goes out'],
    ['roll', 'One long roll'],
    ['sweep', 'Band of light'],
    ['slats', 'Turning slats'],
    ['flap', 'Departure board'],
    ['depth', 'Out of the depth'],
];

/** The names of these until 5.2, that a screen of its own can still have */
const CHANGES_BEFORE = {
    fade: 'dissolve',
    cinematic: 'dissolve',
    lensIris: 'dissolve',
    projectorFlicker: 'lamp',
    slideUp: 'roll',
    filmGate: 'roll',
    lightFlare: 'sweep',
    curtainReveal: 'sweep',
    shatter: 'slats',
    unfold: 'flap',
    splitFlap: 'flap',
    swing: 'depth',
    ripple: 'depth',
    parallaxFloat: 'depth',
    dollyIn: 'depth',
};
const change = stored => CHANGES_BEFORE[stored] || stored;
const WALL_CHANGES_BEFORE = {
    zoom: 'depth',
    parallax: 'fade',
    neonPulse: 'lamp',
    chromaticShift: 'sweep',
    mosaicShatter: 'slats',
};

/** Texts that always can be chosen above and below the poster */
export const TEXTS = [
    'Now Playing',
    'Coming Soon',
    'Highly Rated',
    'Late Night Feature',
    'Weekend Matinee',
    'New Arrival',
    '4K Ultra HD',
    'Home Cinema',
    'Feature Presentation',
];

/** Moments that can have a text of their own, first match wins */
export const MOMENTS = [
    {
        id: 'nowPlaying',
        label: 'Something is playing',
        def: 'Now Playing',
        help: 'On your media server',
    },
    { id: 'ultra4k', label: 'The film is in 4K', def: '4K Ultra HD' },
    {
        id: 'certifiedFresh',
        label: 'Rated 90% or more',
        def: 'Highly Rated',
        was: 'Certified Fresh', // Only Rotten Tomatoes can say that
        help: 'By Rotten Tomatoes',
    },
    { id: 'comingSoon', label: 'Not released yet', def: 'Coming Soon' },
    {
        id: 'newArrival',
        label: 'New in your library',
        def: 'New Arrival',
        help: 'Added in the past two weeks',
    },
    {
        id: 'lateNight',
        label: 'Late at night',
        def: 'Late Night Feature',
        help: 'From 23:00 to 6:00',
    },
    { id: 'weekend', label: 'At the weekend', def: 'Weekend Matinee', help: 'Saturday and Sunday' },
];

/** Places that a browser may only know by the name they had before */
const RENAMED = {
    'Africa/Asmera': 'Africa/Asmara',
    'America/Coral_Harbour': 'America/Atikokan',
    'America/Godthab': 'America/Nuuk',
    'Asia/Calcutta': 'Asia/Kolkata',
    'Asia/Katmandu': 'Asia/Kathmandu',
    'Asia/Rangoon': 'Asia/Yangon',
    'Asia/Saigon': 'Asia/Ho_Chi_Minh',
    'Atlantic/Faeroe': 'Atlantic/Faroe',
    'Europe/Kiev': 'Europe/Kyiv',
    'Pacific/Enderbury': 'Pacific/Kanton',
    'Pacific/Ponape': 'Pacific/Pohnpei',
    'Pacific/Truk': 'Pacific/Chuuk',
};
const zoneName = id => {
    const now = RENAMED[id];
    return (now ? `${now} (${id.split('/')[1]})` : id).replaceAll('_', ' ');
};
const zones = () => {
    let all = ['UTC'];
    try {
        all = [...new Set(['UTC', ...Intl.supportedValuesOf('timeZone')])];
    } catch (_) {
        /* an old browser: the stored zone and UTC can still be chosen */
    }
    // What is stored stays the name the browser knows: older displays may not know the new one
    return [['auto', 'As the screen itself'], ...all.map(id => [id, zoneName(id)])];
};
const ZONES = zones();
/** A new name that this browser does not list is the same place as the old one */
const zone = stored =>
    ZONES.some(([id]) => id === stored)
        ? stored
        : Object.keys(RENAMED).find(old => RENAMED[old] === stored) || stored;

const seconds = v => (v >= 120 && v % 60 === 0 ? `${v / 60} minutes` : `${v} seconds`);
const percent = v => `${v}%`;
// One that was added by hand can be without a name
const namesOf = players => players.map(one => one.name || one.id).join(', ');
const minutes = v => (v === 1 ? '1 minute' : `${v} minutes`);

/** A screensaver without a complete design */
const isOwnSaver = v => (v('screensaverMode.design') || 'classic') === 'classic';
const hasClock = v => v('clockWidget') || v('screensaverMode.design') === 'time';
/** Cinema without a complete design: everything around the poster is chosen separately */
const isClassic = v => (v('cinema.design') || 'classic') === 'classic';
const isWall = v => !v('wallartMode.musicMode.enabled');
const isMusic = v => !!v('wallartMode.musicMode.enabled');
const layout = name => v => v('wallartMode.layoutVariant') === name;
const isCovers = v => isMusic(v) && !isCards(v);
const isCards = v => v('wallartMode.musicMode.displayStyle') === 'artist-cards';
// Film cards and artist cards bring an arrangement and a pace of their own
/** The two looks of the cards until 5.2 go on as the ones they come closest to */
const cardLook = stored => ({ classic: 'portrait', cinema: 'showcase' })[stored] || stored;
const isGrid = v => (isMusic(v) ? !isCards(v) : !layout('filmCards')(v) && !isDesigned(v));
/** The arrangements that move as one whole, which have a speed and nothing else to choose */
const DESIGNS = ['reveal', 'rainbow', 'round'];
const isDesigned = v => !isMusic(v) && DESIGNS.includes(v('wallartMode.layoutVariant'));
// Scrolling with depth does too, but only on a wall of posters
const isDepth = v => isWall(v) && v('wallartMode.animationType') === 'parallaxDepth';
const isTiled = v => isGrid(v) && !isDepth(v);

const scale = (key, label) => ({
    key: `uiScaling.${key}`,
    label,
    type: 'range',
    min: 50,
    max: 200,
    step: 5,
    def: 100,
    show: percent,
});

const typography = (base, { shadows, font, color, shadow, coloured, lettered }) => [
    {
        key: `${base}.fontFamily`,
        label: 'Font',
        part: 'Font and colour',
        type: 'select',
        options: FONTS,
        def: font,
        when: lettered,
    },
    {
        key: `${base}.fontSize`,
        label: 'Size',
        brief: v => (v === 100 ? '' : `Font ${v}%`),
        type: 'range',
        min: 50,
        max: 200,
        step: 5,
        def: 100,
        show: percent,
    },
    {
        key: `${base}.tonSurTon`,
        label: 'Colour',
        brief: v => (v === 'poster' ? 'Colour from the poster' : ''),
        type: 'choice',
        options: [
            ['custom', 'My own'],
            ['poster', 'From the poster'],
        ],
        def: false,
        asks: v => (v(`${base}.tonSurTon`) ? 'poster' : 'custom'),
        answers: chosen => ({ [`${base}.tonSurTon`]: chosen === 'poster' }),
        when: coloured,
    },
    {
        key: `${base}.tonSurTonIntensity`,
        label: 'Colour strength',
        brief: () => '',
        type: 'range',
        min: 10,
        max: 100,
        step: 5,
        def: 45,
        show: percent,
        when: and(v => v(`${base}.tonSurTon`), coloured),
    },
    {
        key: `${base}.color`,
        label: 'Custom colour',
        type: 'color',
        def: color,
        when: and(v => !v(`${base}.tonSurTon`), coloured),
    },
    {
        key: `${base}.shadow`,
        label: 'Shadow',
        type: 'select',
        options: shadows,
        def: shadow,
        when: coloured,
    },
];

const SHADOWS = [
    ['none', 'None'],
    ['subtle', 'Soft shadow'],
    ['dramatic', 'Strong shadow'],
];

/** The same groups in every mode, in this order, in the admin and in the menu on a screen */
export const GROUPS = [
    ['look', 'Look'],
    ['wall', 'On the wall'],
    ['texts', 'Texts'],
    ['extras', 'Extras'],
    ['next', 'Next film'],
    ['playing', 'Now playing'],
    ['screen', 'This screen'],
];
/** What a setting is now, as it is shown: some choices are kept as more than one setting */
export const shownIn = (field, v) => (field.asks ? field.asks(v) : v(field.key));
/** What has to be kept for a choice */
export const keptFor = (field, chosen) =>
    field.answers
        ? field.answers(chosen)
        : { [field.key]: field.write ? field.write(chosen) : chosen };
/** Whether something is on; undefined for what is always there */
export const isOn = (topic, v) => (topic.gate ? !!v(topic.gate) : topic.on?.(v));

/**
 * A topic: { id, group, title, help, when, fields }
 *   gate   the switch that turns all of it on, its first field
 *   on     (value getter) => boolean: whether it does something, when there is no such switch
 *   says   (value getter) => the one thing to say about it when there is little room
 */
export const TOPICS = {
    screensaver: [
        {
            id: 'design',
            group: 'look',
            title: 'Design',
            help: 'Choose a complete design or set everything yourself',
            fields: [
                {
                    key: 'screensaverMode.design',
                    label: 'Design',
                    type: 'choice',
                    options: [
                        ['title', 'Title and time'],
                        ['wide', 'Widescreen'],
                        ['time', 'The time'],
                        ['classic', 'My own'],
                    ],
                    def: 'classic',
                    help: 'The sizes and the details belong to this design. Choose My own to set those yourself.',
                    helpWhen: v => !isOwnSaver(v),
                },
            ],
        },
        {
            id: 'size',
            group: 'look',
            title: 'Size',
            when: isOwnSaver,
            help: 'Bigger on a large TV far away, smaller on a wide monitor',
            summary: v => {
                const parts = ['global', 'content', 'clearlogo', 'clock'];
                const sizes = parts.map(part => v(`uiScaling.${part}`));
                if (sizes.every(size => size === 100)) return 'Normal';
                return sizes.every(size => size === sizes[0])
                    ? `Everything ${sizes[0]}%`
                    : 'Adjusted';
            },
            presets: [
                ['Full HD', { global: 100, content: 100, clearlogo: 100, clock: 100 }],
                ['4K TV', { global: 120, content: 120, clearlogo: 110, clock: 110 }],
                ['Wide monitor', { global: 95, content: 95, clearlogo: 95, clock: 95 }],
            ].map(([label, set]) => ({
                label,
                set: Object.fromEntries(Object.entries(set).map(([k, v]) => [`uiScaling.${k}`, v])),
            })),
            fields: [
                scale('global', 'Everything together'),
                scale('content', 'Poster and text'),
                scale('clearlogo', 'Logo of the film'),
                scale('clock', 'Clock'),
            ],
        },
        {
            id: 'details',
            group: 'texts',
            title: 'Title and details',
            help: 'Poster, logo, details and ratings',
            fields: [
                {
                    key: 'showPoster',
                    label: 'Poster',
                    type: 'switch',
                    def: true,
                    when: isOwnSaver,
                },
                {
                    key: 'showMetadata',
                    label: 'Title and details',
                    help: 'Title, tagline, year, rating and age rating',
                    type: 'switch',
                    def: true,
                    when: v => v('screensaverMode.design') !== 'time',
                },
                {
                    key: 'showClearLogo',
                    label: 'Logo of the film',
                    type: 'switch',
                    def: true,
                    when: isOwnSaver,
                },
                {
                    key: 'showRottenTomatoes',
                    label: 'Rotten Tomatoes rating',
                    type: 'switch',
                    def: true,
                    when: isOwnSaver,
                },
            ],
        },
        {
            id: 'clock',
            group: 'texts',
            title: 'Clock',
            fields: [
                {
                    key: 'clockWidget',
                    label: 'Show a clock',
                    type: 'switch',
                    def: true,
                    when: v => v('screensaverMode.design') !== 'time',
                },
                {
                    key: 'clockFormat',
                    label: 'Time format',
                    type: 'choice',
                    options: [
                        ['24h', '20:15'],
                        ['12h', '8:15 PM'],
                    ],
                    def: '24h',
                    when: hasClock,
                },
                {
                    key: 'clockTimezone',
                    label: 'Time zone',
                    type: 'select',
                    options: ZONES,
                    read: zone,
                    def: 'auto',
                    when: hasClock,
                },
            ],
        },
        {
            id: 'guess',
            group: 'extras',
            title: 'Guess the film',
            help: 'A game for everybody in the room',
            when: v => !v(GAMES.key),
            on: v => (v('guessTheFilm') || 'off') !== 'off',
            fields: [
                {
                    key: 'guessTheFilm',
                    label: 'Hide film titles',
                    type: 'choice',
                    options: [
                        ['off', 'Off'],
                        ['sometimes', 'Now and then'],
                        ['always', 'Every film'],
                    ],
                    def: 'off',
                    help: 'The scene is out of focus and gets sharper with every hint. Then comes the answer. Now and then is one in four. Best when a film stays 20 seconds or longer.',
                },
            ],
        },
        {
            id: 'games',
            group: 'extras',
            title: 'Games only',
            help: 'Box art from your RomM library instead of films',
            gate: 'wallartMode.gamesOnly',
            fields: [GAMES],
        },
        {
            id: 'pictures',
            group: 'next',
            title: 'Next film',
            help: 'How long a film stays and how the next one appears',
            fields: [
                {
                    key: 'transitionIntervalSeconds',
                    label: 'Next film after',
                    type: 'range',
                    min: 5,
                    max: 300,
                    step: 1,
                    def: 15,
                    show: seconds,
                },
                {
                    key: 'transitionEffect',
                    label: 'Movement',
                    type: 'choice',
                    options: [
                        ['kenburns', 'Slow zoom'],
                        ['travel', 'Travel along'],
                        ['fade', 'Fade'],
                        ['slide', 'Slide'],
                    ],
                    def: 'fade',
                    when: v => v('screensaverMode.design') !== 'time',
                    help: 'Slow zoom keeps the picture moving. Travelling along shows its full width, also on a portrait screen.',
                },
            ],
        },
        {
            id: 'screen',
            group: 'screen',
            title: 'Orientation',
            says: turned,
            fields: [
                TURN,
                {
                    key: 'screensaverMode.orientation',
                    label: 'Screen orientation',
                    help: 'By default the picture follows the shape of the screen. A TV that hangs on its side needs “Turn the picture”.',
                    type: 'select',
                    options: ORIENTATION,
                    read: hangs,
                    def: 'auto',
                },
            ],
        },
    ],

    wallart: [
        {
            id: 'layout',
            group: 'look',
            title: 'Design',
            help: 'How the wall is arranged',
            fields: [
                {
                    key: 'wallartMode.musicMode.displayStyle',
                    label: 'Albums or artists',
                    type: 'choice',
                    options: [
                        ['covers-only', 'Album covers'],
                        ['artist-cards', 'Artist cards'],
                    ],
                    def: 'covers-only',
                    when: isMusic,
                },
                {
                    key: 'wallartMode.layoutVariant',
                    label: 'Design',
                    type: 'select',
                    tall: true,
                    options: [
                        ['reveal', 'The wall becomes one picture'],
                        ['rainbow', 'Films by colour'],
                        ['round', 'The round room'],
                        ['heroGrid', 'One large poster'],
                        ['classic', 'All equal'],
                        ['filmCards', 'Film cards'],
                    ],
                    def: 'heroGrid',
                    when: v => isWall(v) || !isCards(v),
                    help: 'Film cards show a maker or genre with the films that belong to it.',
                    helpWhen: v => isWall(v) && layout('filmCards')(v),
                    // Music has cards of its own, and is a wall of equal covers with these stored
                    offers: (id, v) => ['heroGrid', 'classic'].includes(id) || isWall(v),
                    read: (stored, v) =>
                        ['filmCards', ...DESIGNS].includes(stored) && v && isMusic(v)
                            ? 'classic'
                            : stored,
                },
                {
                    key: 'wallartMode.density',
                    label: 'Number of posters',
                    type: 'choice',
                    options: LEVELS,
                    def: 'high',
                    when: v => isWall(v) && isGrid(v),
                },
                {
                    key: 'wallartMode.musicMode.density',
                    label: 'Number of covers',
                    type: 'choice',
                    options: LEVELS,
                    def: 'high',
                    when: isCovers,
                },
                {
                    key: 'wallartMode.runOff',
                    label: 'Past the edges',
                    type: 'switch',
                    def: false,
                    when: and(layout('classic'), isTiled),
                    help: 'The posters at the sides are cut off, as if the wall goes on beside the screen.',
                },
                {
                    key: 'wallartMode.classicSoftTiles',
                    label: 'Space and round corners',
                    type: 'switch',
                    def: false,
                    when: and(layout('classic'), isTiled),
                },
                {
                    key: 'wallartMode.layoutSettings.heroGrid.heroSide',
                    label: 'Position of the large poster',
                    brief: v => `On the ${v}`,
                    type: 'choice',
                    options: [
                        ['left', 'Left'],
                        ['right', 'Right'],
                    ],
                    def: 'right',
                    when: and(layout('heroGrid'), isTiled),
                },
                {
                    key: 'wallartMode.layoutSettings.filmCards.groupBy',
                    label: 'Group cards by',
                    type: 'select',
                    tall: true,
                    options: [
                        ['director', 'Director'],
                        ['genre', 'Genre'],
                        ['actor', 'Actor'],
                        ['collection', 'Collection'],
                        ['random', 'Surprise me'],
                    ],
                    def: 'director',
                    help: 'Made from the collections in Plex, Jellyfin or Emby. Without any you see cards by genre.',
                    helpWhen: v =>
                        v('wallartMode.layoutSettings.filmCards.groupBy') === 'collection',
                    when: layout('filmCards'),
                },
                {
                    key: 'wallartMode.layoutSettings.filmCards.look',
                    label: 'Look of the card',
                    type: 'select',
                    tall: true,
                    options: [
                        ['showcase', 'In the spotlight'],
                        ['portrait', 'Portrait'],
                        ['gallery', 'Gallery'],
                        ['cover', 'One large poster'],
                    ],
                    read: cardLook,
                    def: 'showcase',
                    when: layout('filmCards'),
                },
                {
                    key: 'wallartMode.layoutSettings.filmCards.minGroupSize',
                    label: 'Minimum films per card',
                    type: 'range',
                    min: 1,
                    max: 20,
                    def: 3,
                    show: v => (v === 1 ? 'At least 1 film' : `At least ${v} films`),
                    when: layout('filmCards'),
                },
                {
                    key: 'wallartMode.musicMode.artistCards.look',
                    label: 'Look of the card',
                    type: 'select',
                    tall: true,
                    options: [
                        ['showcase', 'In the spotlight'],
                        ['portrait', 'Portrait'],
                        ['gallery', 'Gallery'],
                        ['cover', 'Record'],
                    ],
                    read: cardLook,
                    def: 'cover',
                    when: and(isMusic, isCards),
                },
            ],
        },
        {
            id: 'light',
            group: 'look',
            title: 'Coloured light',
            when: isTiled,
            gate: 'wallartMode.ambientGradient',
            fields: [
                {
                    key: 'wallartMode.ambientGradient',
                    label: 'Coloured light over the posters',
                    type: 'switch',
                    def: false,
                },
                {
                    key: 'wallartMode.layoutSettings.heroGrid.biasAmbientToHero',
                    label: 'Colour of the large poster',
                    help: 'The light follows the large poster more than the others',
                    type: 'switch',
                    def: true,
                    when: layout('heroGrid'),
                },
            ],
        },
        {
            id: 'content',
            group: 'wall',
            title: 'Films, games or music',
            help: 'What the wall shows',
            fields: [CONTENT],
        },
        {
            id: 'albums',
            group: 'wall',
            title: 'Albums',
            help: 'Which albums, and in which order',
            when: isCovers,
            fields: [
                {
                    key: 'wallartMode.musicMode.minRating',
                    label: 'Minimum rating',
                    type: 'range',
                    min: 0,
                    max: 10,
                    step: 0.5,
                    def: 0,
                    show: v => (v ? `${v} of 10` : 'Every rating'),
                    // A card shows everything an artist made, and the artists come by at random
                    when: v => !isCards(v),
                },
                {
                    key: 'wallartMode.musicMode.sortMode',
                    label: 'Order',
                    type: 'select',
                    options: [
                        ['weighted-random', 'A mix you decide'],
                        ['recent', 'Newest first'],
                        ['popular', 'Most played first'],
                        ['alphabetical', 'By name'],
                        ['random', 'At random'],
                    ],
                    def: 'weighted-random',
                    when: v => !isCards(v),
                },
                ...[
                    ['recent', 'New albums in the mix', 20],
                    ['popular', 'Popular albums in the mix', 30],
                    ['random', 'Surprises in the mix', 50],
                ].map(([key, label, def]) => ({
                    key: `wallartMode.musicMode.sortWeights.${key}`,
                    label,
                    type: 'range',
                    min: 0,
                    max: 100,
                    step: 5,
                    def,
                    show: percent,
                    when: v =>
                        !isCards(v) && v('wallartMode.musicMode.sortMode') === 'weighted-random',
                })),
            ],
        },
        {
            id: 'together',
            group: 'extras',
            title: 'Wall effects',
            help: 'All posters move together from time to time',
            when: v => isTiled(v) && isWall(v),
            on: v => (v('wallartMode.show') || 'none') !== 'none',
            fields: [
                {
                    key: 'wallartMode.show',
                    label: 'Now and then',
                    type: 'select',
                    tall: true,
                    options: [
                        ['none', 'No'],
                        ['bigPicture', 'All posters become one big picture'],
                        ['together', 'A film with the titles that belong to it'],
                        ['wave', 'A wave of new posters'],
                        ['mosaic', 'Hundreds of small posters become one large poster'],
                        ['rainbow', 'All posters in the colours of the rainbow'],
                        ['random', 'A different one each time'],
                    ],
                    def: 'none',
                },
                {
                    key: 'wallartMode.showMinutes',
                    label: 'How often',
                    type: 'range',
                    min: 1,
                    max: 60,
                    def: 5,
                    show: v => `Every ${v === 1 ? 'minute' : `${v} minutes`}`,
                    when: v => (v('wallartMode.show') || 'none') !== 'none',
                },
            ],
        },
        {
            id: 'movement',
            group: 'next',
            title: 'Next film',
            help: 'How often the pictures change, and how',
            fields: [
                {
                    key: 'wallartMode.animationType',
                    label: 'Transition',
                    type: 'select',
                    options: [
                        ['random', 'A different one each time'],
                        ['fade', 'Fade'],
                        ['slideLeft', 'Slide left'],
                        ['slideUp', 'Slide up'],
                        ['flip', 'Turning over'],
                        ['lamp', 'The lamp goes out'],
                        ['sweep', 'Band of light'],
                        ['slats', 'Turning slats'],
                        ['flap', 'Departure board'],
                        ['depth', 'Out of the depth'],
                        ['staggered', 'One after another'],
                        ['ripple', 'In rings'],
                        ['scanline', 'Along a row'],
                        ['parallaxDepth', 'Scrolling with depth'],
                    ],
                    def: 'flip',
                    read: stored => WALL_CHANGES_BEFORE[stored] || stored,
                    help: 'Scrolling with depth arranges the posters in its own way.',
                    when: v => isWall(v) && isGrid(v), // Music has effects of its own
                },
                {
                    key: 'wallartMode.musicMode.animation',
                    label: 'Transition',
                    type: 'select',
                    options: [
                        ['vinyl-spin', 'Spinning record'],
                        ['slide-fade', 'Slide and fade'],
                        ['crossfade', 'Fade'],
                        ['flip', 'Flip'],
                    ],
                    def: 'vinyl-spin',
                    when: isCovers,
                },
                {
                    key: 'wallartMode.refreshRate',
                    label: 'Speed',
                    brief: v => `Speed ${v} of 10`,
                    type: 'range',
                    min: 1,
                    max: 10,
                    def: 4,
                    show: v => `${v} of 10`,
                    when: v => isTiled(v) || isDesigned(v),
                },
                {
                    key: 'wallartMode.layoutSettings.heroGrid.heroRotationMinutes',
                    label: 'Next large poster after',
                    type: 'range',
                    min: 1,
                    max: 60,
                    def: 8,
                    show: minutes,
                    when: and(layout('heroGrid'), isTiled),
                },
                {
                    key: 'wallartMode.layoutSettings.filmCards.cardRotationSeconds',
                    label: 'Next card after',
                    brief: v => `Next after ${seconds(v)}`,
                    type: 'range',
                    min: 10,
                    max: 300,
                    step: 5,
                    def: 60,
                    show: seconds,
                    when: layout('filmCards'),
                },
                {
                    key: 'wallartMode.layoutSettings.filmCards.posterRotationSeconds',
                    label: 'Next film on the card after',
                    type: 'range',
                    min: 5,
                    max: 120,
                    step: 5,
                    def: 10,
                    show: seconds,
                    when: layout('filmCards'),
                },
                {
                    key: 'wallartMode.musicMode.artistRotationSeconds',
                    label: 'Next artist after',
                    type: 'range',
                    min: 10,
                    max: 600,
                    step: 10,
                    def: 60,
                    show: seconds,
                    when: and(isMusic, isCards),
                },
                {
                    key: 'wallartMode.musicMode.albumRotationSeconds',
                    label: 'Next album after',
                    type: 'range',
                    min: 5,
                    max: 120,
                    step: 5,
                    def: 15,
                    show: seconds,
                    when: and(isMusic, isCards),
                },
                ...[
                    [
                        'layerCount',
                        'Layers',
                        'choice',
                        {
                            options: [
                                [2, '2'],
                                [3, '3'],
                                [4, '4'],
                            ],
                            def: 3,
                        },
                    ],
                    [
                        'speed',
                        'Scroll speed',
                        'range',
                        { min: 0.1, max: 2, step: 0.1, def: 1, show: v => `${v}×` },
                    ],
                    [
                        'depthScale',
                        'Difference in size',
                        'range',
                        { min: 1, max: 2, step: 0.05, def: 1.3, show: v => `${v}×` },
                    ],
                ].map(([key, label, type, more]) => ({
                    key: `wallartMode.parallaxDepth.${key}`,
                    label,
                    type,
                    ...more,
                    when: isDepth,
                })),
            ],
        },
        {
            id: 'screen',
            group: 'screen',
            title: 'Orientation',
            says: turned,
            fields: [
                TURN,
                {
                    key: 'wallartMode.orientation',
                    label: 'Screen orientation',
                    help: 'By default the picture follows the shape of the screen. A TV that hangs on its side needs “Turn the picture”.',
                    type: 'select',
                    options: ORIENTATION,
                    read: hangs,
                    def: 'auto',
                },
            ],
        },
    ],

    cinema: [
        {
            id: 'design',
            group: 'look',
            title: 'Design',
            help: 'Choose a complete design or set everything yourself',
            fields: [
                {
                    key: 'cinema.design',
                    label: 'Design',
                    type: 'select',
                    options: [
                        ['lightbox', 'Lit poster case'],
                        ['premiere', 'Premiere'],
                        ['scene', 'Scene from the film'],
                        ['museum', 'Framed, under a lamp'],
                        ['door', 'Sign at the door'],
                        ['classic', 'My own'],
                    ],
                    def: 'classic',
                    help: 'The background, the letters and the details belong to this design. Choose My own to set those yourself.',
                    helpWhen: v => !isClassic(v),
                },
            ],
        },
        {
            id: 'poster',
            group: 'look',
            title: 'Poster',
            help: 'Frame, style and finish',
            when: isClassic,
            fields: [
                {
                    key: 'cinema.globalEffects.hideAllUI',
                    label: 'Only the poster',
                    help: 'Hides all texts, badges and codes',
                    type: 'switch',
                    def: false,
                },
                {
                    key: 'cinema.poster.style',
                    label: 'Frame',
                    type: 'select',
                    options: [
                        ['fullBleed', 'Fills the screen'],
                        ['floating', 'Floating'],
                        ['framed', 'In a frame'],
                        ['polaroid', 'Polaroid'],
                        ['shadowBox', 'Shadow box'],
                    ],
                    def: 'floating',
                },
                {
                    key: 'cinema.poster.frameColorMode',
                    label: 'Frame colour',
                    type: 'select',
                    options: [
                        ['custom', 'Custom colour'],
                        ['tonSurTonLight', 'From the poster, light'],
                        ['tonSurTonDark', 'From the poster, dark'],
                    ],
                    def: 'custom',
                    when: v => hasFrame(v),
                },
                {
                    key: 'cinema.poster.frameColor',
                    label: 'Custom colour',
                    type: 'color',
                    def: '#333333',
                    when: v => hasFrame(v) && v('cinema.poster.frameColorMode') === 'custom',
                },
                {
                    key: 'cinema.poster.frameWidth',
                    label: 'Frame width',
                    type: 'range',
                    min: 2,
                    max: 20,
                    def: 8,
                    show: v => `${v} pixels`,
                    when: v => hasFrame(v),
                },
                {
                    key: 'cinema.poster.overlay',
                    label: 'Finish',
                    type: 'select',
                    options: [
                        ['none', 'Clean'],
                        ['grain', 'Film grain'],
                        ['monochrome', 'Black and white'],
                    ],
                    def: 'none',
                },
            ],
        },
        {
            id: 'background',
            group: 'look',
            title: 'Background',
            help: 'What is behind the poster, and the glow around it',
            when: isClassic,
            fields: [
                {
                    key: 'cinema.background.mode',
                    label: 'Background',
                    type: 'select',
                    options: [
                        ['solid', 'One colour'],
                        ['blurred', 'The poster, blurred'],
                        ['ambient', 'Colours of the poster'],
                        ['spotlight', 'Spotlight'],
                    ],
                    def: 'solid',
                },
                {
                    key: 'cinema.background.solidColor',
                    label: 'Colour',
                    type: 'color',
                    def: '#000000',
                    when: v => v('cinema.background.mode') === 'solid',
                },
                {
                    key: 'cinema.background.blurAmount',
                    label: 'Blur',
                    brief: () => '',
                    type: 'range',
                    min: 5,
                    max: 50,
                    def: 20,
                    show: v => (v < 15 ? 'A little' : v < 32 ? 'Clearly' : 'Completely'),
                    when: v => v('cinema.background.mode') === 'blurred',
                },
                {
                    key: 'cinema.background.vignette',
                    label: 'Darker edges',
                    brief: v =>
                        ({
                            none: '',
                            subtle: 'Edges a little darker',
                            dramatic: 'Edges much darker',
                        })[v] || '',
                    type: 'choice',
                    options: [
                        ['none', 'No'],
                        ['subtle', 'A little'],
                        ['dramatic', 'Strong'],
                    ],
                    def: 'subtle',
                },
                {
                    key: 'cinema.ambilight.enabled',
                    label: 'Glow around the poster',
                    help: 'In the colour of the poster',
                    type: 'switch',
                    def: true,
                },
                {
                    key: 'cinema.ambilight.strength',
                    label: 'Glow strength',
                    type: 'range',
                    min: 0,
                    max: 100,
                    step: 5,
                    def: 60,
                    show: percent,
                    when: v => v('cinema.ambilight.enabled'),
                },
            ],
        },
        {
            id: 'colour',
            group: 'look',
            title: 'Colour and light',
            help: 'A filter over the whole picture',
            fields: [
                {
                    key: 'cinema.globalEffects.colorFilter',
                    label: 'Filter',
                    brief: v => (v === 'none' ? 'No filter' : `Filter: ${v}`),
                    type: 'choice',
                    options: [
                        ['none', 'None'],
                        ['sepia', 'Sepia'],
                        ['tint', 'Tint'],
                    ],
                    def: 'none',
                },
                {
                    key: 'cinema.globalEffects.tintColor',
                    label: 'Tint colour',
                    type: 'color',
                    def: '#ff6b00',
                    when: v => v('cinema.globalEffects.colorFilter') === 'tint',
                },
                ...[
                    ['contrast', 'Contrast'],
                    ['brightness', 'Brightness'],
                ].map(([key, label]) => ({
                    key: `cinema.globalEffects.${key}`,
                    label,
                    brief: v => (v === 100 ? '' : `${label} ${v}%`),
                    type: 'range',
                    min: 50,
                    max: 150,
                    step: 5,
                    def: 100,
                    show: percent,
                })),
            ],
        },
        {
            id: 'door',
            group: 'texts',
            title: 'Sign at the door',
            help: 'It says by itself what is going on: the time of the film and the doors come from Film night, the rest from what is playing',
            when: v => v('cinema.design') === 'door',
            fields: [
                {
                    key: 'cinema.door.name',
                    label: 'Name of your cinema',
                    type: 'text',
                    maxlength: 40,
                    def: '',
                },
                ...[
                    ['open', 'Before the film', 'Doors open'],
                    ['seats', 'Just before it starts', 'Take your seats'],
                    ['quiet', 'While the film plays', 'Quiet please'],
                ].map(([key, label, def]) => ({
                    key: `cinema.door.${key}`,
                    label,
                    type: 'text',
                    maxlength: 40,
                    def,
                })),
                {
                    key: 'cinema.door.openMinutes',
                    label: 'Doors open',
                    type: 'range',
                    min: 5,
                    max: 60,
                    step: 5,
                    def: 15,
                    show: v => `${v} minutes before`,
                },
                {
                    key: 'cinema.door.dim',
                    label: 'Less light while the film plays',
                    help: 'So that it does not shine into your cinema when the door opens.',
                    type: 'switch',
                    def: true,
                },
            ],
        },
        {
            id: 'top',
            group: 'texts',
            title: 'Above the poster',
            gate: 'cinema.header.enabled',
            says: v =>
                v('cinema.header.contextHeaders.enabled')
                    ? 'Change the text by moment'
                    : v('cinema.header.text'),
            fields: [
                { key: 'cinema.header.enabled', label: 'Show a text', type: 'switch', def: true },
                {
                    key: 'cinema.header.text',
                    label: 'Text',
                    type: 'text-choice',
                    def: 'Now Playing',
                    when: v => !v('cinema.header.contextHeaders.enabled'),
                },
                {
                    key: 'cinema.header.contextHeaders.enabled',
                    label: 'Change the text by moment',
                    help: 'Shows a different text when something is playing, late at night or at the weekend',
                    type: 'switch',
                    def: false,
                    // The text there was is now the one for all other moments
                    starts: v =>
                        v('cinema.header.contextHeaders.default') === 'Now Playing'
                            ? { 'cinema.header.contextHeaders.default': v('cinema.header.text') }
                            : {},
                },
                {
                    key: 'cinema.header.contextHeaders.default',
                    label: 'Default text',
                    type: 'text-choice',
                    def: 'Now Playing',
                    when: v => v('cinema.header.contextHeaders.enabled'),
                },
                {
                    key: 'cinema.header.contextHeaders.priorityOrder',
                    label: 'The first match is shown',
                    type: 'moments',
                    def: MOMENTS.map(one => one.id),
                    when: v => v('cinema.header.contextHeaders.enabled'),
                },
                ...typography('cinema.header.typography', {
                    shadows: SHADOWS,
                    font: 'cinematic',
                    color: '#ffffff',
                    shadow: 'subtle',
                    // A complete design has letters and colours of its own
                    lettered: isClassic,
                    coloured: and(isClassic, v => !isDrawn(v)),
                }),
                {
                    key: 'cinema.header.typography.textEffect',
                    part: 'Font and colour',
                    label: 'Made of',
                    help: 'Glass, solid letters and flowing colours take the colours of the film.',
                    type: 'select',
                    options: [
                        ['none', 'None'],
                        {
                            group: 'Metal',
                            options: [
                                ['gold', 'Gold leaf'],
                                ['steel', 'Polished steel'],
                            ],
                        },
                        {
                            group: 'Light',
                            options: [
                                ['bulbs', 'Light bulbs'],
                                ['backlit', 'Light from behind'],
                                ['flare', 'Streak of a film lens'],
                                ['spot', 'Spotlight'],
                            ],
                        },
                        {
                            group: 'Of the film',
                            options: [
                                ['film', 'The film in the letters'],
                                ['glass', 'Glass'],
                                ['solid', 'Solid letters'],
                                ['flow', 'Flowing colours'],
                            ],
                        },
                        {
                            group: 'Moving',
                            options: [
                                ['flap', 'Departure board'],
                                ['dust', 'Stardust'],
                                ['pulse', 'Pulse'],
                                ['marquee', 'Scroll across the screen'],
                            ],
                        },
                    ],
                    def: 'none',
                    when: isClassic,
                },
                {
                    key: 'cinema.header.typography.entranceAnimation',
                    label: 'Animation',
                    type: 'select',
                    options: [
                        ['none', 'Nothing special'],
                        ['fade', 'Fade'],
                        ['blur-focus', 'Blurred to sharp'],
                        ['letter-spread', 'Spreading letters'],
                        ['typewriter', 'Typewriter'],
                    ],
                    def: 'none',
                    when: v =>
                        isClassic(v) && v('cinema.header.typography.textEffect') !== 'marquee',
                },
            ].map((field, i) =>
                i ? { ...field, when: and(v => v('cinema.header.enabled'), field.when) } : field
            ),
        },
        {
            id: 'bottom',
            group: 'texts',
            title: 'Below the poster',
            help: 'Film details, the tagline or a text of your own',
            when: isClassic,
            gate: 'cinema.footer.enabled',
            says: v =>
                ({ tagline: 'Tagline', marquee: 'Own text' })[v('cinema.footer.type')] ||
                'Film details',
            fields: [
                {
                    key: 'cinema.footer.enabled',
                    label: 'Show something below',
                    type: 'switch',
                    def: true,
                },
                {
                    key: 'cinema.footer.type',
                    label: 'Show',
                    type: 'choice',
                    options: [
                        ['metadata', 'Film details'],
                        ['tagline', 'Tagline'],
                        ['marquee', 'Own text'],
                    ],
                    def: 'metadata',
                },
                {
                    key: 'cinema.footer.marqueeText',
                    label: 'Text',
                    type: 'text-choice',
                    def: 'Feature Presentation',
                    when: v => v('cinema.footer.type') === 'marquee',
                },
                {
                    key: 'cinema.footer.taglineMarquee',
                    label: 'Scroll across the screen',
                    type: 'switch',
                    def: false,
                    when: v => v('cinema.footer.type') === 'tagline',
                },
                ...[
                    ['showYear', 'Year', true],
                    ['showRuntime', 'Length', true],
                    ['showRating', 'Rating', true],
                    ['showCertification', 'Age rating', false],
                    ['showGenre', 'Genre', false],
                    ['showDirector', 'Director', false],
                    ['showCast', 'Cast', false],
                    ['showPlot', 'Short plot', false],
                    ['showStudioLogo', 'Studio', false],
                    ['specs.showResolution', 'Resolution', true],
                    ['specs.showAudio', 'Sound', true],
                    ['specs.showHDR', 'HDR', true],
                    ['specs.showAspectRatio', 'Picture shape', false],
                ].map(([key, label, def]) => ({
                    key: `cinema.metadata.${key}`,
                    label,
                    type: 'switch',
                    def,
                    part: 'Film details',
                    when: hasDetails,
                })),
                {
                    key: 'cinema.metadata.specs.style',
                    label: 'Picture and sound as',
                    type: 'choice',
                    options: [
                        ['icons-text', 'Icons with text'],
                        ['glass', 'Badges'],
                    ],
                    // Older settings can have a look that is gone
                    read: stored => (/glass/.test(stored) ? 'glass' : 'icons-text'),
                    def: 'icons-text',
                    when: v =>
                        hasDetails(v) &&
                        (v('cinema.metadata.specs.showResolution') ||
                            v('cinema.metadata.specs.showAudio') ||
                            v('cinema.metadata.specs.showHDR') ||
                            v('cinema.metadata.specs.showAspectRatio')),
                },
                ...typography('cinema.footer.typography', {
                    shadows: SHADOWS.slice(0, 3),
                    font: 'system',
                    color: '#cccccc',
                    shadow: 'none',
                }),
            ].map((field, i) =>
                i ? { ...field, when: and(v => v('cinema.footer.enabled'), field.when) } : field
            ),
        },
        {
            id: 'letters',
            group: 'texts',
            title: 'Font and colour',
            help: 'Applies to both texts. You can still change each one separately',
            when: isClassic,
            fields: [
                {
                    key: 'cinema.globalEffects.fontFamily',
                    label: 'Font',
                    type: 'select',
                    options: FONTS,
                    def: 'cinematic',
                    copies: [
                        'cinema.header.typography.fontFamily',
                        'cinema.footer.typography.fontFamily',
                    ],
                },
                {
                    key: 'cinema.globalEffects.textColorMode',
                    label: 'Colour',
                    brief: v => (v === 'tonSurTon' ? 'Colour from the poster' : 'Custom colour'),
                    type: 'choice',
                    options: [
                        ['custom', 'My own'],
                        ['tonSurTon', 'From the poster'],
                    ],
                    def: 'custom',
                    copies: [
                        'cinema.header.typography.tonSurTon',
                        'cinema.footer.typography.tonSurTon',
                    ],
                    copyAs: value => value === 'tonSurTon',
                },
                {
                    key: 'cinema.globalEffects.textColor',
                    label: 'Custom colour',
                    type: 'color',
                    def: '#ffffff',
                    copies: ['cinema.header.typography.color', 'cinema.footer.typography.color'],
                    when: v => v('cinema.globalEffects.textColorMode') === 'custom',
                },
                {
                    key: 'cinema.globalEffects.tonSurTonIntensity',
                    label: 'Colour strength',
                    brief: () => '',
                    type: 'range',
                    min: 10,
                    max: 100,
                    step: 5,
                    def: 45,
                    show: percent,
                    copies: [
                        'cinema.header.typography.tonSurTonIntensity',
                        'cinema.footer.typography.tonSurTonIntensity',
                    ],
                    when: v => v('cinema.globalEffects.textColorMode') === 'tonSurTon',
                },
                {
                    key: 'cinema.globalEffects.textEffect',
                    label: 'Shadow',
                    brief: v =>
                        v === 'none' ? 'No shadow' : SHADOWS.find(([id]) => id === v)?.[1],
                    type: 'select',
                    options: SHADOWS,
                    def: 'subtle',
                    copies: ['cinema.header.typography.shadow', 'cinema.footer.typography.shadow'],
                },
            ],
        },
        {
            id: 'trailer',
            group: 'extras',
            title: 'Trailer',
            help: 'Plays over the lower part of the poster, if there is one',
            gate: 'cinema.promotional.trailer.enabled',
            fields: [
                {
                    key: 'cinema.promotional.trailer.enabled',
                    label: 'Trailer',
                    help: 'Over the lower part of the poster, when Plex, Jellyfin, Emby, Radarr or a posterpack has one',
                    type: 'switch',
                    def: false,
                },
                {
                    key: 'cinema.promotional.trailer.delay',
                    label: 'Starts after',
                    brief: v => (v ? `After ${v} seconds` : 'At once'),
                    type: 'range',
                    min: 0,
                    max: 30,
                    def: 5,
                    show: v => (v ? `${v} seconds` : 'At once'),
                    when: v => v('cinema.promotional.trailer.enabled'),
                },
                {
                    key: 'cinema.promotional.trailer.muted',
                    label: 'Mute',
                    help: 'Many browsers do not play a trailer with sound automatically',
                    type: 'switch',
                    def: true,
                    when: v => v('cinema.promotional.trailer.enabled'),
                },
                {
                    key: 'cinema.promotional.trailer.loop',
                    label: 'Repeat',
                    type: 'switch',
                    def: true,
                    when: v => v('cinema.promotional.trailer.enabled'),
                },
                {
                    key: 'cinema.promotional.trailer.autohide',
                    label: 'Back to the poster',
                    type: 'select',
                    options: [
                        ['never', 'When the next film comes'],
                        ['1loop', 'After 1 time'],
                        ['2loops', 'After 2 times'],
                        ['3loops', 'After 3 times'],
                        ['1min', 'After 1 minute'],
                        ['2min', 'After 2 minutes'],
                        ['5min', 'After 5 minutes'],
                    ],
                    def: 'never',
                    when: v => v('cinema.promotional.trailer.enabled'),
                },
                {
                    key: 'cinema.promotional.trailer.reshow',
                    label: 'Play the trailer again',
                    type: 'select',
                    options: [
                        ['never', 'With the next film'],
                        ['1min', 'After 1 minute'],
                        ['2min', 'After 2 minutes'],
                        ['5min', 'After 5 minutes'],
                        ['10min', 'After 10 minutes'],
                    ],
                    // Older settings can say 'nextposter', which is the same
                    read: stored => (!stored || stored === 'nextposter' ? 'never' : stored),
                    def: 'never',
                    when: v =>
                        v('cinema.promotional.trailer.enabled') &&
                        v('cinema.promotional.trailer.autohide') !== 'never',
                },
            ],
        },
        {
            id: 'code',
            group: 'extras',
            title: 'QR code',
            help: 'Guests scan it to see more about the film',
            gate: 'cinema.promotional.qrCode.enabled',
            fields: [
                {
                    key: 'cinema.promotional.qrCode.enabled',
                    label: 'Show a QR code',
                    type: 'switch',
                    def: false,
                    needs: 'youtube',
                    needsWhen: opensTrailer,
                },
                {
                    key: 'cinema.promotional.qrCode.urlType',
                    label: 'Opens',
                    type: 'select',
                    options: [
                        ['trailer', 'The trailer'],
                        ['imdb', 'IMDb'],
                        ['custom', 'An address of my own'],
                    ],
                    // Older settings can have a place that is gone
                    read: stored => (['imdb', 'custom'].includes(stored) ? stored : 'trailer'),
                    def: 'trailer',
                    when: v => v('cinema.promotional.qrCode.enabled'),
                    needs: 'youtube',
                    needsWhen: opensTrailer,
                },
                {
                    key: 'cinema.promotional.qrCode.url',
                    label: 'Address',
                    type: 'text',
                    placeholder: 'https://',
                    maxlength: 500,
                    def: '',
                    write: text => text.trim(),
                    check: text =>
                        !text.trim() || /^https?:\/\/[^\s/]+\S*$/i.test(text.trim())
                            ? ''
                            : 'Start with http:// or https://',
                    when: v =>
                        v('cinema.promotional.qrCode.enabled') &&
                        v('cinema.promotional.qrCode.urlType') === 'custom',
                },
                {
                    key: 'cinema.promotional.qrCode.position',
                    label: 'Place',
                    type: 'select',
                    options: [
                        ['smart', 'Smart: the quietest corner of the poster'],
                        ['bottomRight', 'Bottom right'],
                        ['bottomLeft', 'Bottom left'],
                        ['topRight', 'Top right'],
                        ['topLeft', 'Top left'],
                    ],
                    def: 'smart',
                    when: v => isClassic(v) && v('cinema.promotional.qrCode.enabled'),
                },
                {
                    key: 'cinema.promotional.qrCode.size',
                    label: 'Size',
                    type: 'range',
                    min: 60,
                    max: 200,
                    step: 10,
                    def: 100,
                    show: v => `${v} pixels`,
                    when: v => v('cinema.promotional.qrCode.enabled'),
                },
            ],
        },
        {
            id: 'awards',
            group: 'extras',
            title: 'Rating and awards',
            help: 'Two badges on the poster',
            when: isClassic,
            on: v =>
                !!(v('cinema.promotional.showRating') || v('cinema.promotional.showAwardsBadge')),
            fields: [
                {
                    key: 'cinema.promotional.showRating',
                    label: 'Rating',
                    type: 'switch',
                    def: false,
                },
                {
                    key: 'cinema.promotional.showAwardsBadge',
                    label: 'Awards',
                    type: 'switch',
                    def: false,
                },
            ],
        },
        {
            id: 'scenes',
            group: 'extras',
            title: 'More about the film',
            help: 'Teaser poster, cast and films released on this day',
            on: v =>
                (v('cinema.scenes.teaser') || 'never') !== 'never' ||
                !!v('cinema.scenes.cast') ||
                !!v('cinema.scenes.anniversary'),
            fields: [
                {
                    key: 'cinema.scenes.teaser',
                    label: 'Teaser poster',
                    help: 'Made from a scene of the film, with its logo, tagline and names',
                    type: 'select',
                    options: [
                        ['never', 'No'],
                        ['turns', 'In turns with the poster'],
                        ['always', 'Instead of the poster'],
                    ],
                    brief: v =>
                        ({ turns: 'Teaser in turns', always: 'Teaser instead' })[v] ||
                        'Only the poster',
                    def: 'never',
                },
                {
                    key: 'cinema.scenes.cast',
                    label: 'Meet the cast',
                    help: 'Portraits of the actors and their roles',
                    type: 'switch',
                    def: false,
                },
                {
                    key: 'cinema.scenes.anniversary',
                    label: 'Released on this day',
                    help: 'Shows films released on this day more often, with the number of years since',
                    type: 'switch',
                    def: false,
                },
            ],
        },
        // >>> Front Row: the online demo leaves this out, see scripts/build-demo.js
        {
            id: 'living',
            group: 'extras',
            title: 'Living Posters',
            help: 'The posters move by themselves, and now and then the great moment comes',
            gate: 'cinema.living.enabled',
            when: () => hasLiving,
            isThere: () => hasLiving,
            fields: [
                {
                    key: 'cinema.living.enabled',
                    label: 'Living Posters',
                    help: 'Which posters live is chosen under Library',
                    type: 'switch',
                    def: true,
                },
                {
                    key: 'cinema.living.moment',
                    label: 'The great moment',
                    help: 'Lightning, a flock of birds, a planet that turns: nobody knows when it comes',
                    type: 'select',
                    options: [
                        ['never', 'Never, only calm movement'],
                        ['sometimes', 'Now and then'],
                        ['often', 'Often'],
                    ],
                    def: 'sometimes',
                },
                {
                    key: 'cinema.living.when',
                    label: 'It may come',
                    type: 'select',
                    options: [
                        ['always', 'At any time'],
                        ['between', 'Between two times'],
                    ],
                    when: hasMoment,
                    def: 'always',
                },
                ...[
                    ['from', 'From', 18],
                    ['until', 'Until', 23],
                ].map(([key, label, def]) => ({
                    key: `cinema.living.${key}`,
                    label,
                    type: 'select',
                    options: Array.from({ length: 24 }, (_, hour) => [
                        hour,
                        `${String(hour).padStart(2, '0')}:00`,
                    ]),
                    when: and(hasMoment, v => v('cinema.living.when') === 'between'),
                    def,
                })),
            ],
        },
        // <<< Front Row
        {
            id: 'games',
            group: 'extras',
            title: 'Games only',
            help: 'Box art from your RomM library instead of films',
            gate: 'wallartMode.gamesOnly',
            fields: [GAMES],
        },
        {
            id: 'change',
            group: 'next',
            title: 'Next film',
            help: 'When the next film appears, and how',
            fields: [
                {
                    key: 'cinema.rotationIntervalMinutes',
                    label: 'Next film after',
                    type: 'range',
                    min: 0,
                    max: 60,
                    step: 0.5,
                    def: 5,
                    show: v => (v ? (v < 1 ? `${v * 60} seconds` : minutes(v)) : 'Never by itself'),
                },
                {
                    key: 'cinema.poster.cinematicTransitions.selectionMode',
                    label: 'Transitions',
                    type: 'select',
                    options: [
                        ['random', 'At random from my choice'],
                        ['sequential', 'My choice in turn'],
                        ['smart', 'Fitting the film'],
                        ['single', 'Always the same'],
                    ],
                    def: 'random',
                },
                {
                    key: 'cinema.poster.cinematicTransitions.singleTransition',
                    label: 'Transition',
                    type: 'select',
                    options: TRANSITIONS,
                    def: 'dissolve',
                    read: change,
                    when: v => v('cinema.poster.cinematicTransitions.selectionMode') === 'single',
                },
                {
                    key: 'cinema.poster.cinematicTransitions.enabledTransitions',
                    label: 'Changes to choose from',
                    type: 'multi',
                    options: TRANSITIONS,
                    def: ['dissolve', 'lamp', 'sweep', 'depth'],
                    atLeast: 'dissolve',
                    read: stored =>
                        Array.isArray(stored) ? [...new Set(stored.map(change))] : stored,
                    when: v => v('cinema.poster.cinematicTransitions.selectionMode') !== 'single',
                },
                {
                    key: 'cinema.poster.transitionDuration',
                    label: 'Transition time',
                    type: 'range',
                    min: 0.5,
                    max: 5,
                    step: 0.5,
                    def: 2,
                    show: v => `${v} seconds`,
                },
            ],
        },
        {
            id: 'playing',
            group: 'playing',
            title: 'Now playing',
            help: 'Shows the film that someone is watching',
            gate: 'cinema.nowPlaying.enabled',
            fields: [
                {
                    key: 'cinema.nowPlaying.enabled',
                    label: 'Show what is playing',
                    help: 'As long as something is playing',
                    type: 'switch',
                    def: false,
                },
                {
                    key: 'cinema.nowPlaying.players',
                    label: 'Players',
                    help: 'For example only the one in the film room. If you choose none, all of them are used',
                    type: 'players',
                    def: [],
                    words: value => (value.length ? namesOf(value) : 'All players'),
                    brief: value => (value.length ? `Only ${namesOf(value)}` : ''),
                },
                {
                    key: 'cinema.nowPlaying.libraries',
                    label: 'Libraries',
                    help: 'If you choose none, all of them are used',
                    type: 'libraries',
                    def: [],
                    words: value => (value.length ? value.join(', ') : 'All libraries'),
                    brief: value => (value.length ? `From ${value.join(', ')}` : ''),
                },
                {
                    key: 'cinema.nowPlaying.priority',
                    label: 'With more than one viewer',
                    type: 'select',
                    options: [
                        ['first', 'Who started first'],
                        ['random', 'One at random'],
                        ['user', 'One particular person'],
                    ],
                    def: 'first',
                },
                {
                    key: 'cinema.nowPlaying.filterUser',
                    label: 'Person',
                    type: 'viewer',
                    def: '',
                    when: v => v('cinema.nowPlaying.priority') === 'user',
                },
                {
                    key: 'cinema.nowPlaying.takeTurns',
                    label: 'Take turns',
                    help: 'Shows all films that are playing in turn, starting with the choice above. When off, only that one is shown',
                    type: 'switch',
                    def: true,
                },
                {
                    key: 'cinema.nowPlaying.turnSeconds',
                    label: 'Each film stays',
                    help: 'Your posters are set to never change. Choose a time here to let them take turns',
                    helpWhen: v => v('cinema.rotationIntervalMinutes') === 0,
                    type: 'select',
                    options: [
                        [0, 'As long as other posters'],
                        [15, '15 seconds'],
                        [30, '30 seconds'],
                        [60, '1 minute'],
                        [120, '2 minutes'],
                        [300, '5 minutes'],
                        [600, '10 minutes'],
                    ],
                    def: 0,
                    when: v => v('cinema.nowPlaying.takeTurns') !== false,
                },
                {
                    key: 'cinema.nowPlaying.updateIntervalSeconds',
                    label: 'Check for a film every',
                    brief: v => `Checks every ${seconds(v)}`,
                    type: 'range',
                    min: 5,
                    max: 300,
                    step: 5,
                    def: 15,
                    show: seconds,
                },
            ].map((field, i) =>
                i ? { ...field, when: and(v => v('cinema.nowPlaying.enabled'), field.when) } : field
            ),
        },
        {
            id: 'paused',
            group: 'playing',
            title: 'While paused',
            help: 'The curtain closes until the film continues',
            when: v => v('cinema.nowPlaying.enabled'),
            gate: 'cinema.nowPlaying.intermission',
            fields: [
                {
                    key: 'cinema.nowPlaying.intermission',
                    label: 'Intermission',
                    help: 'The curtain closes, with a lit sign and the time left',
                    type: 'switch',
                    def: false,
                },
                {
                    key: 'cinema.nowPlaying.intermissionText',
                    label: 'Text on the sign',
                    type: 'text',
                    maxlength: 60,
                    def: 'Intermission',
                    when: v => v('cinema.nowPlaying.intermission'),
                },
            ],
        },
        {
            id: 'line',
            group: 'playing',
            title: 'Progress line',
            help: 'Fills up as the film progresses',
            when: v => v('cinema.nowPlaying.enabled'),
            gate: 'cinema.nowPlaying.timelineBorder.enabled',
            fields: [
                {
                    key: 'cinema.nowPlaying.timelineBorder.enabled',
                    label: 'Show the line',
                    help: 'Fills up as the film progresses',
                    type: 'switch',
                    def: false,
                },
                ...[
                    {
                        key: 'thickness',
                        label: 'Line width',
                        type: 'range',
                        min: 1,
                        max: 10,
                        def: 3,
                        show: v => (v === 1 ? '1 pixel' : `${v} pixels`),
                    },
                    { key: 'gradient', label: 'Multiple colours', type: 'switch', def: false },
                    {
                        key: 'colorMode',
                        label: 'Colour',
                        type: 'choice',
                        options: [
                            ['custom', 'My own'],
                            ['auto', 'From the poster'],
                        ],
                        def: 'custom',
                        when: v => !v('cinema.nowPlaying.timelineBorder.gradient'),
                    },
                    {
                        key: 'color',
                        label: 'Custom colour',
                        type: 'color',
                        def: '#ffffff',
                        when: v =>
                            !v('cinema.nowPlaying.timelineBorder.gradient') &&
                            v('cinema.nowPlaying.timelineBorder.colorMode') === 'custom',
                    },
                    {
                        key: 'opacity',
                        label: 'Strength',
                        type: 'range',
                        min: 10,
                        max: 100,
                        step: 5,
                        def: 60,
                        read: stored => Math.round((stored ?? 0.6) * 100),
                        write: shown => shown / 100,
                        show: percent,
                    },
                    { key: 'glowEnabled', label: 'Glow', type: 'switch', def: false },
                    {
                        key: 'pausedIndicator',
                        label: 'Different while paused',
                        type: 'switch',
                        def: true,
                    },
                ].map(field => ({
                    ...field,
                    key: `cinema.nowPlaying.timelineBorder.${field.key}`,
                    when: and(v => v('cinema.nowPlaying.timelineBorder.enabled'), field.when),
                })),
            ],
        },
        {
            id: 'screen',
            group: 'screen',
            title: 'Orientation',
            says: turned,
            fields: [
                TURN,
                {
                    key: 'cinema.orientation',
                    label: 'Screen orientation',
                    help: 'This does not turn a TV that hangs on its side: that is “Turn the picture”.',
                    type: 'select',
                    options: [
                        ['auto', 'As the screen reports'],
                        ['portrait', 'For upright'],
                        ['portrait-flipped', 'For upright, turned around'],
                    ],
                    def: 'auto',
                },
            ],
        },
    ],
};

/** Film details below the poster */
function hasDetails(v) {
    return (v('cinema.footer.type') || 'metadata') === 'metadata';
}

function hasFrame(v) {
    return ['framed', 'shadowBox'].includes(v('cinema.poster.style'));
}

/** A text that is drawn has colours of its own */
function isDrawn(v) {
    return !['none', 'pulse', 'marquee'].includes(v('cinema.header.typography.textEffect'));
}

function opensTrailer(v) {
    return (
        v('cinema.promotional.qrCode.enabled') &&
        v('cinema.promotional.qrCode.urlType') === 'trailer'
    );
}

let hasLiving = false;
/** Whether this server can bring posters to life; only then there is something to choose */
export const setLiving = is => (hasLiving = is);
function hasMoment(v) {
    return (v('cinema.living.moment') || 'sometimes') !== 'never';
}

function and(one, two) {
    return two ? v => !!one(v) && !!two(v) : one;
}

/* ---- Ready-made looks: what they change, as settings ---- */

const saver = (interval, effect, design = 'classic') => ({
    'screensaverMode.design': design,
    transitionIntervalSeconds: interval,
    transitionEffect: effect,
});

/** refresh: from 1, the calmest, to 10 */
const wall = ([
    density,
    variant,
    animation,
    refresh,
    randomness,
    ambient,
    bias,
    side,
    rotation,
]) => ({
    'wallartMode.musicMode.enabled': false,
    'wallartMode.density': density,
    'wallartMode.layoutVariant': variant,
    'wallartMode.animationType': animation,
    'wallartMode.refreshRate': refresh,
    'wallartMode.randomness': randomness,
    'wallartMode.ambientGradient': ambient,
    'wallartMode.layoutSettings.heroGrid.biasAmbientToHero': bias,
    ...(variant === 'classic' ? { 'wallartMode.runOff': false } : {}),
    ...(side
        ? {
              'wallartMode.layoutSettings.heroGrid.heroSide': side,
              'wallartMode.layoutSettings.heroGrid.heroRotationMinutes': rotation,
          }
        : {}),
});

const music = (displayStyle, animation, density) => ({
    'wallartMode.musicMode.enabled': true,
    'wallartMode.gamesOnly': false,
    'wallartMode.musicMode.displayStyle': displayStyle,
    'wallartMode.musicMode.animation': animation,
    'wallartMode.musicMode.density': density,
});

/** poster: style, overlay, frame colour; background: mode, vignette, colour; filter, contrast,
    brightness; letters: font, colour ('' takes it from the poster), shadow, intensity; what the text
    above the poster is made of */
const cinema = (poster, background, light, letters, drawn = 'none') => {
    const [style, overlay, frameColor, frameColorMode = 'custom'] = poster;
    const [mode, vignette, solidColor] = background;
    const [colorFilter, contrast, brightness] = light;
    const [fontFamily, textColor, textEffect, tonSurTonIntensity] = letters;
    const set = {
        'cinema.design': 'classic',
        'cinema.poster.style': style,
        'cinema.poster.overlay': overlay,
        'cinema.poster.frameColorMode': frameColorMode,
        'cinema.background.mode': mode,
        'cinema.background.vignette': vignette,
        'cinema.globalEffects.colorFilter': colorFilter,
        'cinema.globalEffects.contrast': contrast,
        'cinema.globalEffects.brightness': brightness,
        'cinema.globalEffects.fontFamily': fontFamily,
        'cinema.globalEffects.textColorMode': textColor ? 'custom' : 'tonSurTon',
        'cinema.globalEffects.textEffect': textEffect,
        'cinema.header.typography.textEffect': drawn,
    };
    if (frameColor) set['cinema.poster.frameColor'] = frameColor;
    if (solidColor) set['cinema.background.solidColor'] = solidColor;
    if (textColor) set['cinema.globalEffects.textColor'] = textColor;
    if (tonSurTonIntensity) set['cinema.globalEffects.tonSurTonIntensity'] = tonSurTonIntensity;
    return set;
};

/** A wall that moves as one whole */
const hall = name => ({
    'wallartMode.layoutVariant': name,
    'wallartMode.musicMode.enabled': false,
    'wallartMode.refreshRate': 4,
});

/** A complete design, in its own colours */
const design = name => ({
    'cinema.design': name,
    'cinema.globalEffects.colorFilter': 'none',
    'cinema.globalEffects.contrast': 100,
    'cinema.globalEffects.brightness': 100,
});

export const LOOKS = {
    screensaver: [
        { label: 'Title and time', set: saver(30, 'kenburns', 'title') },
        { label: 'Widescreen', set: saver(30, 'kenburns', 'wide') },
        { label: 'The time', set: saver(30, 'fade', 'time') },
        { label: 'Calm', set: saver(30, 'kenburns') },
        { label: 'Standard', set: saver(15, 'fade') },
        { label: 'Lively', set: saver(8, 'slide') },
        { label: 'Cinematic', set: saver(20, 'travel') },
        { label: 'Original', set: saver(12, 'kenburns') },
    ],
    wallart: [
        { label: 'One big picture', set: hall('reveal') },
        { label: 'Rainbow', set: hall('rainbow') },
        { label: 'The round room', set: hall('round') },
        {
            label: 'Original',
            set: wall(['medium', 'heroGrid', 'fade', 5, 3, false, true, 'left', 10]),
        },
        { label: 'Hero', set: wall(['medium', 'heroGrid', 'fade', 6, 3, true, true, 'left', 8]) },
        { label: 'Gallery', set: wall(['high', 'classic', 'staggered', 4, 2, false, false]) },
        {
            label: 'Endless',
            set: {
                ...wall(['high', 'classic', 'fade', 3, 3, false, false]),
                'wallartMode.runOff': true,
            },
        },
        { label: 'Museum', set: wall(['low', 'classic', 'fade', 1, 1, true, false]) },
        { label: 'Lounge', set: wall(['medium', 'classic', 'fade', 3, 4, true, false]) },
        { label: 'Lamplight', set: wall(['low', 'classic', 'lamp', 8, 5, true, false]) },
        { label: 'Busy', set: wall(['ludicrous', 'classic', 'staggered', 9, 8, false, false]) },
        {
            label: 'Focus',
            set: wall(['medium', 'heroGrid', 'fade', 7, 1, false, true, 'right', 10]),
        },
        {
            label: 'Showcase',
            set: wall(['medium', 'heroGrid', 'lamp', 5, 6, true, true, 'left', 5]),
        },
    ],
    music: [
        { label: 'Records', set: music('covers-only', 'vinyl-spin', 'medium') },
        { label: 'Artists', set: music('artist-cards', 'crossfade', 'low') },
        { label: 'Quiet', set: music('covers-only', 'crossfade', 'low') },
        { label: 'Gallery', set: music('covers-only', 'crossfade', 'high') },
        { label: 'Party', set: music('covers-only', 'slide-fade', 'high') },
        { label: 'Disco', set: music('covers-only', 'flip', 'ludicrous') },
    ],
    cinema: [
        // The lit words above the poster belong to it
        {
            label: 'Lit poster case',
            set: { ...design('lightbox'), 'cinema.header.enabled': true },
        },
        { label: 'Premiere', set: design('premiere') },
        { label: 'Scene', set: design('scene') },
        { label: 'Museum', set: design('museum') },
        {
            label: 'Sign at the door',
            set: {
                ...design('door'),
                'cinema.header.enabled': true,
                'cinema.nowPlaying.enabled': true,
            },
        },
        {
            label: 'Original',
            set: cinema(
                ['floating', 'none', '#ffffff'],
                ['solid', 'subtle', '#000000'],
                ['none', 100, 100],
                ['cinematic', '#c0c0c0', 'subtle', 45]
            ),
        },
        {
            label: 'Classic cinema',
            set: cinema(
                ['shadowBox', 'none', '#222222'],
                ['blurred', 'subtle'],
                ['none', 100, 100],
                ['cinematic', '#ffffff', 'subtle']
            ),
        },
        {
            label: 'Noir',
            set: cinema(
                ['framed', 'grain', '#444444'],
                ['solid', 'dramatic', '#0a0a0a'],
                ['sepia', 120, 90],
                ['classic', '#d4d4d4', 'dramatic']
            ),
        },
        {
            label: 'Minimal',
            set: cinema(
                ['fullBleed', 'none'],
                ['solid', 'none', '#000000'],
                ['none', 100, 100],
                ['system', '#ffffff', 'none']
            ),
        },
        {
            label: 'Projector',
            set: cinema(
                ['floating', 'grain'],
                ['blurred', 'dramatic'],
                ['sepia', 110, 95],
                ['marquee', '#ffe4b5', 'subtle'],
                'spot'
            ),
        },
        {
            label: 'Blockbuster',
            set: cinema(
                ['shadowBox', 'none', '#1a1a2e'],
                ['spotlight', 'dramatic'],
                ['none', 115, 105],
                ['cinematic', '#f2dcaa', 'dramatic'],
                'flare'
            ),
        },
        {
            label: 'Art deco',
            set: cinema(
                ['framed', 'none', '#c9a227'],
                ['solid', 'subtle', '#1a1a1a'],
                ['none', 105, 100],
                ['marquee', '#c9a227', 'subtle'],
                'gold'
            ),
        },
        {
            label: 'Drive-in',
            set: cinema(
                ['polaroid', 'grain', '#ffffff'],
                ['ambient', 'dramatic'],
                ['none', 100, 95],
                ['cinematic', '#ffffff', 'none'],
                'bulbs'
            ),
        },
        {
            label: 'Premium',
            set: cinema(
                ['floating', 'none'],
                ['ambient', 'none'],
                ['none', 110, 100],
                ['epic', '#ffffff', 'subtle'],
                'steel'
            ),
        },
        {
            label: 'Indie',
            set: cinema(
                ['framed', 'none', '#2d2d2d'],
                ['blurred', 'subtle'],
                ['none', 95, 95],
                ['modern', '', 'none', 50]
            ),
        },
        {
            label: 'Home cinema',
            set: cinema(
                ['floating', 'none', '', 'tonSurTonDark'],
                ['ambient', 'subtle'],
                ['none', 100, 100],
                ['cinematic', '', 'subtle', 45]
            ),
        },
    ],
};

/** All settings of the three modes, with the mode and topic they belong to */
export const allLookFields = () =>
    Object.entries(TOPICS).flatMap(([mode, topics]) =>
        topics.flatMap(topic => topic.fields.map(field => ({ mode, topic, field })))
    );
