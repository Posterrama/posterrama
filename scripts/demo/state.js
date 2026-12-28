/** What the demo knows now. Only in this tab, and gone when the page is loaded again. */
const data = require('./data');

const KEY = 'posterrama-demo';
const state = {
    base: '',
    config: {},
    profiles: [],
    screens: [],
    files: {},
    own: {},
    jobs: [],
    log: [],
    backups: [],
    hasKey: false,
    photo: null,
    library: [],
    coming: [],
    albums: [],
    games: [],
};
/* What somebody can change */
const CHANGES = ['config', 'profiles', 'screens', 'files', 'own', 'jobs', 'backups', 'photo'];

/** One use: the admin loads its own page again after a restart, and nothing may be lost then */
function takeKept(storage) {
    try {
        const kept = storage.getItem(KEY);
        storage.removeItem(KEY);
        return JSON.parse(kept) || {};
    } catch (_) {
        return {};
    }
}

/** Before the admin loads its page again by itself. Pictures that somebody chose do not survive. */
function keepOnce(storage) {
    const kept = Object.fromEntries(CHANGES.map(key => [key, state[key]]));
    for (const key of ['files', 'own'])
        kept[key] = Object.fromEntries(
            Object.entries(kept[key]).filter(([, one]) => !String(one.url).startsWith('blob:'))
        );
    try {
        storage.setItem(KEY, JSON.stringify(kept));
    } catch (_) {
        /* then it starts over */
    }
}

function begin(base, storage) {
    const { library, coming } = data.titles(base);
    Object.assign(state, {
        base,
        library,
        coming,
        albums: data.albums(base),
        games: data.games(base),
        config: data.settings(),
        profiles: data.profiles(),
        screens: data.screens(),
        files: data.files(base),
        backups: [1, 2, 3].map(day => {
            const at = new Date(data.START - day * 24 * 60 * 60 * 1000);
            at.setHours(3, 30, 0, 0);
            return backup(at);
        }),
        ...takeKept(storage),
    });
}

function backup(at, label) {
    const id = at.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
    return {
        id,
        createdAt: at.toISOString(),
        label,
        files: [
            { name: 'config.json', size: 8666 },
            { name: 'devices.json', size: 5120 },
            { name: 'profiles.json', size: 1874 },
            { name: '.env', size: 246 },
        ],
        sizeBytes: 15906,
    };
}

module.exports = { state, begin, keepOnce, backup };
