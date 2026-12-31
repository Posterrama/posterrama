/**
 * Library: saving a source is followed until the titles are there, and nothing about it is silent.
 */
const { openAdmin, closeAdmin, serve, flush } = require('../../test-support/admin-page');

let library, reading, leave, app, asked;
const plex = more => ({
    type: 'plex',
    name: 'Plex Server',
    enabled: true,
    hostname: 'attic',
    port: 32400,
    tokenEnvVar: 'PLEX_TOKEN',
    movieLibraryNames: ['Films'],
    showLibraryNames: ['Series'],
    ...more,
});
const LIBRARIES = [
    { name: 'Films', type: 'movie', itemCount: 925 },
    { name: 'Series', type: 'show', itemCount: 40 },
];
const titles = n =>
    Array.from({ length: n }, (_, i) => ({ title: `Paper ${i}`, type: 'movie', source: 'plex' }));

/** Opens a part of Library with these settings; `answers` changes what the server says */
const open = async (part, config, answers = {}, env = { PLEX_TOKEN: true }) => {
    asked = serve({
        '/get-media': { body: titles(3) },
        '/health': { body: { uptime: 0 } },
        '/api/admin/config': (sent, method) => (method === 'POST' ? {} : { config, env }),
        '/api/admin/plex-libraries': { body: { libraries: LIBRARIES } },
        '/api/admin/plex-server-status': { body: { connected: true, serverName: 'Attic' } },
        '/api/admin/test-': { body: { success: true } },
        '/api/admin/filter-preview': { body: { counts: { plex: 12, jellyfin: 12 } } },
        '/api/': { body: {} },
        ...answers,
    });
    app = { go: jest.fn(), title: jest.fn(), badge() {} };
    const root = document.getElementById('main');
    const view = await library.show(root, app, part ? part.split('/') : []);
    leave = view.leave;
    await flush();
    return view;
};
const at = key => document.querySelector(`#main [data-key="${key}"]`);
const find = (text, from = document) =>
    [...from.querySelectorAll('button')].find(one => one.textContent.trim() === text);
const dialogs = () => [...document.querySelectorAll('dialog[open]')];
const press = async (text, from) => {
    find(text, from).click();
    await flush();
};
const type = (key, text) => {
    const input = at(key).querySelector('input');
    input.value = text;
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
};
const save = () => press('Save', document.querySelector('.savebar'));
const messages = () => [...document.querySelectorAll('.toast .what')].map(one => one.textContent);
const notes = () => [...document.querySelectorAll('.note:not([hidden])')].map(n => n.textContent);
const saved = () =>
    asked
        .filter(([method, url]) => method === 'POST' && url === '/api/admin/config')
        .map(([, , sent]) => sent)
        .pop();

beforeEach(() => {
    jest.resetModules();
    const load = openAdmin();
    library = load('library');
    reading = load('reading');
});
afterEach(() => {
    for (const one of dialogs()) one.close();
    leave?.();
    closeAdmin();
});

const withRefresh = (config, refresh) => ({
    '/api/admin/config': (sent, method) =>
        method === 'POST' ? { mediaRefreshing: true } : { config, env: { PLEX_TOKEN: true } },
    '/api/admin/refresh-media': refresh,
});

describe('after saving a source', () => {
    test('says it is reading, and then how many titles there are, also in the list', async () => {
        const config = { mediaServers: [plex()] };
        let ready;
        await open('plex', config, {
            ...withRefresh(config, () => new Promise(done => (ready = done))),
            '/get-media': () => titles(ready === undefined || ready === true ? 3 : 250),
        });
        expect(app.title).toHaveBeenCalledWith('library', 'Plex');
        type('yearFilter', '1999');
        await save();
        expect(messages()).toEqual(['Saved. Now reading your library…']);
        // Something typed in the meantime is not lost
        type('yearFilter', '2001');
        ready({ itemCount: 250, available: { movies: 925 }, used: { movies: 250 } });
        await flush(40);
        expect(messages()).toEqual(['There are now 250 titles: 250 of 925 films.']);
        expect(document.querySelector('.side-list').textContent).toContain('250 titles');
        expect(at('yearFilter').querySelector('input').value).toBe('2001');
    });

    test('says what could not be reached or found', async () => {
        const config = { mediaServers: [plex()] };
        await open(
            'plex',
            config,
            withRefresh(config, () => ({
                itemCount: 3,
                failedSources: ['Jellyfin', 'Local Directory'],
                missingLibraries: [{ server: 'Plex Server', type: 'plex', name: 'Old films' }],
            }))
        );
        type('yearFilter', '1999');
        await save();
        await flush(30);
        expect(messages()).toEqual([
            'Could not reach Jellyfin and your own files. “Old films” is not found in Plex any more. There are now 3 titles.',
        ]);
    });

    test('says when reading failed', async () => {
        const config = { mediaServers: [plex()] };
        await open('plex', config, {
            ...withRefresh(config),
            '/api/admin/refresh-media': { status: 500, body: { message: 'The disk is full' } },
        });
        type('yearFilter', '1999');
        await save();
        await flush(30);
        expect(messages()).toEqual(['Saved, but your library could not be read: The disk is full']);
    });

    test('an older server that says nothing gives the old message', async () => {
        await open('plex', { mediaServers: [plex()] });
        type('yearFilter', '1999');
        await save();
        expect(messages()).toEqual(['Saved']);
        expect(asked.some(([, url]) => url.includes('refresh-media'))).toBe(false);
    });
});

test('after a start the titles come by themselves', async () => {
    let calls = 0;
    await open(
        '',
        { mediaServers: [plex()] },
        {
            '/get-media': () => (++calls > 1 ? titles(7) : { status: 'building' }),
        }
    );
    expect(document.querySelector('.side-body').textContent).toContain('Reading your library');
    await flush(2600);
    expect(document.querySelector('.side-list').textContent).toContain('7 titles');
});

describe('what was changed on another page', () => {
    /** Opens a part, and gives the server other settings before something is saved here */
    const meanwhile = async (part, config, change, env) => {
        const now = JSON.parse(JSON.stringify(config));
        await open(
            part,
            now,
            {
                '/api/admin/config': (sent, method) =>
                    method === 'POST'
                        ? {}
                        : { config: JSON.parse(JSON.stringify(now)), env: env || {} },
            },
            env
        );
        change(now);
    };

    test('is not undone by saving Plex', async () => {
        await meanwhile(
            'plex',
            { mediaServers: [plex()] },
            ({ mediaServers: [server] }) =>
                Object.assign(server, {
                    ratingFilter: ['PG'],
                    yearFilter: '1990-1999',
                    movieLibraryNames: ['Old films'],
                    musicFilters: { genres: ['Jazz'], artists: [], playlists: [] },
                }),
            { PLEX_TOKEN: true }
        );
        at('recentlyAddedOnly').querySelector('[role="switch"]').click();
        await save();
        expect(saved().config.mediaServers[0]).toMatchObject({
            recentlyAddedOnly: true,
            ratingFilter: ['PG'],
            yearFilter: '1990-1999',
            movieLibraryNames: ['Old films'],
            musicFilters: { genres: ['Jazz'] },
        });
    });

    test('is not undone by saving RomM', async () => {
        const romm = { type: 'romm', enabled: true, url: 'http://attic', username: 'lamp' };
        await meanwhile(
            'romm',
            { mediaServers: [{ ...romm, password: true, selectedPlatforms: ['nes'] }] },
            ({ mediaServers: [server] }) => (server.selectedPlatforms = ['snes'])
        );
        type('username', 'chair');
        void press('Save and restart', document.querySelector('.savebar'));
        await flush();
        expect(saved().config.mediaServers[0]).toMatchObject({
            username: 'chair',
            selectedPlatforms: ['snes'],
        });
    });

    test('is not undone by saving Coming soon', async () => {
        const radarr = { type: 'radarr', enabled: true, url: 'http://attic:7878', apiKey: true };
        await meanwhile(
            'coming',
            { comingSoon: { enabled: true, daysAhead: 60, maxItems: 20, sources: [radarr] } },
            ({ comingSoon }) => {
                comingSoon.daysAhead = 90;
                comingSoon.sources[0].url = 'http://cellar:7878';
            }
        );
        type('maxItems', '5');
        await save();
        expect(saved().config.comingSoon).toMatchObject({
            maxItems: 5,
            daysAhead: 90,
            sources: [{ url: 'http://cellar:7878', enabled: true }],
        });
    });

    test('is not undone by saving the other players', async () => {
        const kodi = { enabled: true, hostname: 'attic', port: 8080, username: '' };
        await meanwhile(
            'players',
            { players: { kodi, homeAssistant: { url: 'http://ha:8123', entities: [] } } },
            ({ players }) => (players.kodi.hostname = 'cellar')
        );
        type('kodi.port', '9090');
        await save();
        // The server puts this over what it has
        expect(saved().config.players).toEqual({ kodi: { port: 9090 }, homeAssistant: {} });
    });
});

describe('libraries and filters that are gone', () => {
    test('are marked, one press removes them, and it warns when nothing is left', async () => {
        const gone = plex({ movieLibraryNames: ['Old films'], showLibraryNames: [] });
        await open('plex', { mediaServers: [gone] });
        const chip = at('movies').querySelector('.chip.gone');
        expect(chip.textContent).toContain('not found in Plex any more');
        expect(notes().join()).toContain('None of the libraries you chose is in Plex any more');
        chip.click();
        await flush();
        expect(at('movies').querySelector('.chip.gone')).toBeNull();
        expect(notes().join()).not.toContain('None of the libraries');
        await press('Films925', at('movies'));
        await save();
        expect(saved().config.mediaServers[0].movieLibraryNames).toEqual(['Films']);
    });

    test('nothing is called gone when Plex does not answer', async () => {
        await open(
            'plex',
            { mediaServers: [plex()] },
            {
                '/api/admin/plex-libraries': { status: 400, body: { message: 'No answer' } },
            }
        );
        expect(document.querySelector('.chip.gone')).toBeNull();
        expect(at('movies').querySelector('.chip').textContent).toBe('Films');
        expect(notes().join()).not.toContain('None of the libraries');
    });

    test('a genre is only gone when the whole library was looked at', async () => {
        const config = { mediaServers: [plex({ genreFilter: 'Western,drama' })] };
        const genres = [{ genre: 'Drama', count: 4 }];
        await open('plex', config, {
            '/api/admin/plex-genres-with-counts': { body: { genres, partial: true } },
        });
        expect(at('genres').querySelector('.gone')).toBeNull();
        leave();
        await open('plex', config, {
            '/api/admin/plex-genres-with-counts': { body: { genres } },
        });
        const gone = [...at('genres').querySelectorAll('.gone')];
        expect(gone).toHaveLength(1);
        expect(gone[0].textContent).toContain('Western');
    });
});

describe('when Plex cannot be read', () => {
    const REASON = 'Nothing answers at attic:32400. Is Plex running?';
    const broken = { status: 400, body: { message: REASON } };
    const gone = {
        '/api/admin/plex-server-status': { body: { connected: false, error: REASON } },
        '/api/admin/plex-libraries': broken,
        '/api/admin/plex-genres-with-counts': { body: { genres: [], partial: true } },
        '/api/admin/plex-qualities-with-counts': { body: { qualities: [], partial: true } },
        '/api/sources/plex/ratings-with-counts': broken,
    };
    const page = () => document.querySelector('.side-body').textContent;

    test('the reason is there once, and no list says that there is nothing', async () => {
        await open('plex', { mediaServers: [plex()] }, gone);
        expect(page().split(REASON)).toHaveLength(2);
        expect(page()).not.toContain('does not answer');
        for (const key of ['movies', 'shows', 'genres', 'ratings', 'qualities', 'music'])
            expect(at(key).textContent).toContain('Cannot be read now');
        expect(page()).not.toMatch(/No (genres|qualities|age ratings) found|None found/);
    });

    test('a list from only a part of the libraries says so, next to its choices', async () => {
        const ratings = more => ({
            '/api/sources/plex/ratings-with-counts': {
                body: { data: [{ rating: 'PG', count: 9 }], ...more },
            },
        });
        await open('plex', { mediaServers: [plex()] }, ratings({ partial: true }));
        expect(at('ratings').textContent).toContain('Some libraries cannot be read now');
        expect(at('ratings').textContent).toContain('PG');
        leave();
        await open('plex', { mediaServers: [plex()] }, ratings());
        expect(at('ratings').textContent).not.toContain('cannot be read');
    });

    test('while connecting for the first time the reason is at the list', async () => {
        await open('plex', { mediaServers: [plex({ enabled: false })] }, gone);
        expect(at('movies').textContent).toContain(REASON);
    });

    test('a count that failed is not 0 titles', async () => {
        const config = { mediaServers: [plex({ genreFilter: 'Drama' })] };
        const counts = plex => ({ '/api/admin/filter-preview': { body: { counts: { plex } } } });
        await open('plex', config, counts(12));
        expect(notes().join()).toContain('24 titles of 965 left');
        leave();
        await open('plex', config, counts(null));
        expect(notes().join()).toContain('Connected to Attic.');
        expect(notes().join()).not.toContain('left with these choices');
    });
});

test('all titles: a show is a series, and each source has its own number', async () => {
    const body = [
        { title: 'Paper', type: 'movie', source: 'plex' },
        { title: 'Tin', type: 'show', source: 'jellyfin' },
        { title: 'Own', type: 'movie', source: 'local' },
    ];
    await open('titles', {}, { '/get-media': { body } });
    const chips = [...document.querySelectorAll('.chips .chip')].map(one => one.textContent);
    expect(chips).toEqual(expect.arrayContaining(['Films2', 'Series1', 'Your own files1']));
});

test('settings of a source that is gone do not show, and an old address opens Library', async () => {
    const config = {
        mediaServers: [plex()],
        tmdbSource: { enabled: true, category: 'popular' },
        streamingSources: [{ enabled: true, category: 'streaming_hbo' }],
    };
    await open('tmdb', config);
    expect(document.getElementById('main').textContent).not.toMatch(/tmdb|streaming/i);
    expect(document.querySelector('.side-list [aria-current]').dataset.id).toBe('titles');
});

test('the day of a coming title is in the language of the page', async () => {
    const coming = { type: 'movie', source: 'radarr', comingSoon: true, releaseDate: '2027-01-04' };
    const system = Date.prototype.toLocaleDateString;
    // A Dutch computer
    Date.prototype.toLocaleDateString = function (locale, options) {
        return system.call(this, locale || 'nl-NL', options);
    };
    try {
        await open('titles', {}, { '/get-media': { body: [{ title: 'Tin Kites', ...coming }] } });
        document.querySelector('[data-tip="Tin Kites"]').click();
        await flush();
        expect(dialogs()[0].textContent).toContain('4 January 2027');
    } finally {
        Date.prototype.toLocaleDateString = system;
    }
});

describe('collections and playlists', () => {
    const LISTS = {
        collections: [
            { name: 'Christmas', count: 24 },
            { name: 'Nothing yet', count: 0 },
        ],
        playlists: [{ name: 'Weekend, short', count: 3 }],
        musicPlaylists: [],
        partial: false,
    };
    const lists = body => ({ '/api/admin/plex-collections': { body: { ...LISTS, ...body } } });
    const chips = key =>
        [...at(key).querySelectorAll('.chip')].map(chip => chip.textContent.trim());
    const warned = () => notes().filter(text => /empty or gone/.test(text));

    test('are chosen by name, counted, and saved', async () => {
        await open('plex', { mediaServers: [plex()] }, lists());
        expect(chips('collections')).toEqual(['Christmas24', 'Nothing yet0']);
        // Plex has none, so there is nothing to choose
        expect(at('musicPlaylists').hidden).toBe(true);
        at('collections').querySelector('.chip').click();
        at('playlists').querySelector('.chip').click();
        await flush(800);
        const [, , sent] = asked.filter(([, url]) => /filter-preview/.test(url)).pop();
        expect(sent.filtersPlex).toMatchObject({
            collections: ['Christmas'],
            playlists: ['Weekend, short'],
        });
        await save();
        expect(saved().config.mediaServers[0]).toMatchObject({
            collectionNames: ['Christmas'],
            playlistNames: ['Weekend, short'],
            movieLibraryNames: ['Films'],
        });
        expect(warned()).toEqual([]);
    });

    test('are not on the page of a server that has none, or that is not connected', async () => {
        const none = { collections: [], playlists: [] };
        await open('plex', { mediaServers: [plex()] }, lists(none));
        expect(at('collections').hidden && at('playlists').hidden).toBe(true);
        leave();
        await open('plex', { mediaServers: [] }, lists(), {});
        expect(at('collections').hidden && at('playlists').hidden).toBe(true);
    });

    test('that are gone are marked, one press removes them, and it warns when nothing is left', async () => {
        const collectionNames = ['Old Christmas', 'Christmas'];
        await open('plex', { mediaServers: [plex({ collectionNames })] }, lists());
        expect(chips('collections')[0]).toBe('Old Christmasnot found in Plex any more');
        expect(warned()).toEqual([]);
        find('Christmas24').click();
        await flush(800);
        expect(warned()).toHaveLength(1);
        // The number above it says the same
        expect(document.querySelector('.side-body').textContent).toContain('0 titles of');
        find('Old Christmasnot found in Plex any more').click();
        await flush();
        expect(warned()).toEqual([]);
        // One without titles is there, but shows nothing either
        find('Nothing yet0').click();
        await flush();
        expect(warned()[0]).toMatch(/^Nothing is shown from Plex, because/);
    });

    test('one that is written with other capitals is there', async () => {
        await open('plex', { mediaServers: [plex({ collectionNames: ['christmas'] })] }, lists());
        const chosen = at('collections').querySelector('[aria-pressed="true"]');
        expect(chosen.textContent).toBe('Christmas24');
        expect(warned()).toEqual([]);
    });

    test('a music playlist that is gone is told apart from the films', async () => {
        const server = plex({ musicFilters: { playlists: ['Old songs'] } });
        await open('plex', { mediaServers: [server] }, lists());
        expect(at('musicPlaylists').hidden).toBe(false);
        expect(warned()[0]).toMatch(/^The music wall has no albums/);
    });

    test('nothing is called gone while they cannot be read', async () => {
        const server = { mediaServers: [plex({ collectionNames: ['Christmas'] })] };
        await open('plex', server, lists({ collections: [], partial: true }));
        expect(chips('collections')).toEqual(['Christmas']);
        expect(at('collections').textContent).toContain('Not everything can be read now');
        expect(warned()).toEqual([]);
        leave();
        const down = { status: 400, body: { message: 'Plex does not answer' } };
        await open('plex', server, { '/api/admin/plex-collections': down });
        expect(chips('collections')).toEqual(['Christmas']);
        expect(warned()).toEqual([]);
    });
});

test('titles without an age rating: asked once a rating is chosen, and saved', async () => {
    await open(
        'plex',
        { mediaServers: [plex()] },
        {
            '/api/sources/plex/ratings-with-counts': {
                body: { data: [{ rating: 'PG', count: 9 }] },
            },
        }
    );
    expect(at('includeUnrated').hidden).toBe(true);
    await press('PG9', at('ratings'));
    expect(at('includeUnrated').hidden).toBe(false);
    const control = at('includeUnrated').querySelector('[role=switch]');
    expect(control.getAttribute('aria-checked')).toBe('true');
    control.click();
    await flush();
    await save();
    expect(saved().config.mediaServers[0]).toMatchObject({
        ratingFilter: ['PG'],
        includeUnrated: false,
    });
});

describe('how many at a time', () => {
    test('is said with the numbers of this library, and can be changed', async () => {
        await open('plex', {
            mediaServers: [plex()],
            libraryLimits: { shows: 20 },
            rottenTomatoesMinimumScore: 60,
        });
        expect(notes().join()).toContain('965 titles to choose from.');
        expect(notes().join()).toContain('300 of 925 films and 20 of 40 series');
        await press('What comes by');
        const [films, series, rating] = dialogs()[0].querySelectorAll('input');
        expect([films.value, series.value, rating.value]).toEqual(['300', '20', '6']);
        films.value = '5';
        await press('Save', dialogs()[0]);
        expect(dialogs()[0].querySelector('.error').textContent).toBe('Films: At least 10');
        films.value = '500';
        rating.value = '7.5';
        rating.dispatchEvent(new window.Event('input', { bubbles: true }));
        expect(dialogs()[0].querySelector('output').textContent).toBe('7.5 of 10');
        await press('Save', dialogs()[0]);
        expect(saved().config).toEqual({
            libraryLimits: { movies: 500, shows: 20 },
            rottenTomatoesMinimumScore: 75,
        });
    });

    test('is said with all titles', async () => {
        const counts = { movies: { available: 925, used: 300 }, shows: { available: 0, used: 0 } };
        await open(
            '',
            { mediaServers: [plex()] },
            {
                '/get-media': { body: titles(300) },
                '/api/admin/refresh-media': { body: { libraryCounts: [counts] } },
            }
        );
        await flush();
        expect(document.querySelector('.side-body').textContent).toContain(
            'These are 300 of 925 films, picked at random.'
        );
    });

    test('in words', () => {
        const { howMany } = reading;
        expect(howMany({ movies: 925, shows: 80 }, { movies: 300, shows: 80 })).toBe(
            '300 of 925 films and 80 series'
        );
        expect(howMany({ movies: 1 }, { movies: 1 })).toBe('1 film');
        expect(howMany(undefined, undefined)).toBe('');
        expect(
            reading.outcome({
                itemCount: 420,
                libraryCounts: [
                    { movies: { available: 900, used: 300 }, shows: { available: 0, used: 0 } },
                    { movies: { available: 25, used: 25 }, shows: { available: 95, used: 95 } },
                ],
            }).text
        ).toBe('There are now 420 titles: 325 of 925 films and 95 series.');
    });

    test.each([
        [23, 'There are now 23 titles: 16 films, 5 series and 2 from elsewhere.'],
        [21, 'There are now 21 titles: 16 films and 5 series.'],
        [12, 'There are now 12 titles.'],
    ])('%s titles add up', (itemCount, text) => {
        const libraryCounts = [
            { movies: { available: 16, used: 16 }, shows: { available: 5, used: 5 } },
        ];
        expect(reading.outcome({ itemCount, libraryCounts }).text).toBe(text);
    });
});

describe('a first connection', () => {
    const fresh = { mediaServers: [plex({ enabled: false, hostname: 'your-server-address' })] };
    const fill = () => {
        type('hostname', 'attic');
        type('secret', 'typed-in');
    };

    test('is turned on by a Connect that works', async () => {
        await open('plex', fresh, {}, {});
        fill();
        await press('Connect');
        expect(at('enabled').querySelector('[role=switch]').getAttribute('aria-checked')).toBe(
            'true'
        );
        expect(messages().join()).toContain('Plex answers, and is turned on');
    });

    test('saved without Connect asks whether to use it', async () => {
        await open('plex', fresh, {}, {});
        fill();
        await save();
        expect(dialogs()[0].textContent).toContain('Plex answers. Use it now?');
        await press('Use it', dialogs()[0]);
        expect(saved().config.mediaServers[0]).toMatchObject({ enabled: true, hostname: 'attic' });
    });

    test('that does not work is saved, not used, and says why', async () => {
        const answers = { '/api/admin/test-': { status: 400, body: { message: 'Wrong token' } } };
        await open('plex', fresh, answers, {});
        fill();
        await save();
        expect(dialogs()).toHaveLength(0);
        expect(saved().config.mediaServers[0].enabled).toBe(false);
        expect(messages().join()).toContain('Saved, but not in use yet. Wrong token');
    });
});

describe('the switches in the list', () => {
    const turn = async name => {
        document.querySelector(`[aria-label="Use ${name}"]`).click();
        await flush();
    };
    test.each(['Plex', 'Your own files'])('%s asks before it restarts', async name => {
        await open('', { mediaServers: [plex()], localDirectory: { enabled: true } });
        await turn(name);
        expect(dialogs()[0].textContent).toContain('Turn off and restart?');
        await press('Cancel', dialogs()[0]);
        expect(saved()).toBeUndefined();
    });

    test('ask before something typed in the open form is lost', async () => {
        await open('plex', { mediaServers: [plex()], localDirectory: { enabled: true } });
        type('yearFilter', '1999');
        await turn('Your own files');
        expect(dialogs()[0].textContent).toContain('Leave without saving?');
        await press('Go back', dialogs()[0]);
        expect(dialogs()).toHaveLength(0);
        expect(saved()).toBeUndefined();
        expect(at('yearFilter').querySelector('input').value).toBe('1999');
    });
});

describe('your own files', () => {
    const show = () =>
        open(
            'local',
            { localDirectory: { enabled: true } },
            {
                '/api/local/browse': {
                    body: {
                        directories: [
                            { name: 'jellyfin-emby-export', itemCount: 2, sizeBytes: 2048 },
                            { name: 'posters', itemCount: 0, sizeBytes: 0 },
                        ],
                        files: [],
                    },
                },
                '/api/local/search': {
                    body: [{ type: 'directory', name: 'posters', path: 'posters' }],
                },
            }
        );

    test('choices that load slowly stay out of what was chosen after that', async () => {
        let ready;
        await open(
            'local/make',
            { localDirectory: { enabled: true }, mediaServers: [plex()] },
            { '/api/admin/plex-libraries': () => new Promise(done => (ready = done)) }
        );
        await press('Titles you choose');
        ready({ libraries: LIBRARIES });
        await flush();
        expect(document.querySelector('[aria-label="Search titles"]')).not.toBeNull();
        expect(document.querySelector('[aria-label="Release years"]')).toBeNull();
    });

    test('have plain names for the folders, also the one of Jellyfin', async () => {
        await show();
        const text = document.querySelector('.files').textContent;
        expect(text).toContain('Made from Jellyfin2 files. ');
        expect(text).toContain('PostersEmpty');
        expect(text).not.toContain('export');
        expect(document.querySelector('[aria-label="More for Posters"]').disabled).toBe(true);
    });

    test('a folder that is found says nothing about files that are not counted', async () => {
        await show();
        const search = document.querySelector('[aria-label="Search files"]');
        search.value = 'post';
        search.dispatchEvent(new window.Event('input', { bubbles: true }));
        await new Promise(done => setTimeout(done, 300));
        await flush();
        expect(document.querySelector('.files').textContent).toBe('Posters');
        expect(document.querySelector('[aria-label="More for Posters"]').disabled).toBe(false);
    });

    test('while they are off the server is not asked what it is making', async () => {
        await open('local/make', { localDirectory: { enabled: false } });
        expect(document.querySelector('#main').textContent).toContain('Turn on your own files');
        expect(asked.some(one => JSON.stringify(one).includes('/api/local/jobs'))).toBe(false);
    });

    test('a job that is stopping says so, and what was ready by then', async () => {
        const job = {
            id: 'one',
            type: 'posterpack-generation',
            sourceType: 'plex',
            status: 'running',
            created: '2026-01-02',
            totalItems: 9,
            processedItems: 4,
        };
        let now = job;
        await open(
            'local/make',
            { localDirectory: { enabled: true } },
            {
                '/api/local/jobs/one/cancel': () => {
                    now = { ...job, cancelRequested: true };
                    return { success: true };
                },
                '/api/local/jobs': () => ({ jobs: [now] }),
            }
        );
        const line = () => document.querySelector('.job').textContent;
        expect(line()).toContain('4 of 9');
        await press('Stop');
        expect(line()).toContain('Stopping');
        expect(find('Stop')).toBeUndefined();
        now = { ...job, status: 'cancelled', results: { totalGenerated: 4, totalFailed: 0 } };
        await new Promise(done => setTimeout(done, 1600));
        await flush();
        expect(line()).toContain('Stopped, 4 posterpacks ready');
    });

    test('only the videos that a browser can play are taken', async () => {
        await show();
        const picker = document.querySelector('.drop input');
        expect(picker.accept).not.toContain('mkv');
        Object.defineProperty(picker, 'files', { value: [{ name: 'Loop.mkv' }] });
        picker.dispatchEvent(new window.Event('change'));
        await flush();
        expect(messages().join()).toContain('1 file skipped: not a picture, video (mp4, webm)');
    });
});

describe('announcements', () => {
    const picture = name => ({
        name: `${name}.jpg`,
        title: name,
        url: `/own-posters/${name}.jpg?v=1`,
        size: 2048,
    });
    const page = () => document.querySelector('.side-body').textContent;
    const line = () => document.querySelector('.side-list [data-id=announcements]').textContent;

    test('without pictures it says that nothing changes, and it is saved', async () => {
        await open(
            'announcements',
            { ownPosters: { enabled: false, every: 10 } },
            {
                '/api/own-posters': { body: { pictures: [] } },
            }
        );
        expect(page()).not.toContain('There are no pictures yet');
        expect(at('ownPosters.every').hidden).toBe(true);
        at('ownPosters.enabled').querySelector('[role=switch]').click();
        await flush();
        expect(page()).toContain('There are no pictures yet, so nothing changes on your screens');
        type('ownPosters.every', '25');
        await save();
        expect(saved().config || saved()).toMatchObject({
            ownPosters: { enabled: true, every: 25, order: 'in-turn' },
        });
    });

    test('shows the pictures, and deletes one after asking', async () => {
        let pictures = [picture('House rules'), picture('Cinema night')];
        await open(
            'announcements',
            { ownPosters: { enabled: true, every: 12 } },
            {
                '/api/own-posters': (_, method) => {
                    if (method === 'DELETE') pictures = pictures.slice(1);
                    return { pictures };
                },
            }
        );
        expect(line()).toContain('one after every 12 titles');
        expect(at('ownPosters.order').hidden).toBe(false);
        const thumbs = () =>
            [...document.querySelectorAll('.files img')].map(one => one.getAttribute('src'));
        expect(thumbs()).toEqual(pictures.map(one => one.url));

        document.querySelector('[aria-label="Delete House rules.jpg"]').click();
        await flush();
        expect(asked.some(([method]) => method === 'DELETE')).toBe(false);
        await press('Delete', dialogs()[0]);
        await flush();
        expect(asked).toContainEqual(['DELETE', '/api/own-posters/House%20rules.jpg', undefined]);
        expect(thumbs()).toEqual([picture('Cinema night').url]);
        // Only a question with more than one
        expect(at('ownPosters.order').hidden).toBe(true);
    });
});

describe('Coming soon, from Radarr and Sonarr', () => {
    const radarr = more => ({
        type: 'radarr',
        enabled: true,
        url: 'http://attic:7878',
        apiKey: true,
        ...more,
    });
    const tested = () => asked.filter(([, url]) => url === '/api/admin/test-arr');
    const connect = async name => {
        document.querySelector(`#main [aria-label="Connect ${name}"]`).click();
        await flush();
    };
    const isOn = key => at(key).querySelector('[role="switch"]').getAttribute('aria-checked');

    test('connecting turns it on, and saving stores it without restarting', async () => {
        await open(
            'coming',
            {},
            {
                '/api/admin/test-arr': { body: { success: true, message: 'Radarr 5.1.0 answers' } },
            }
        );
        type('radarr.url', 'http://attic:7878/');
        type('radarr.apiKey', 'fresh-key');
        type('daysAhead', '90');
        await connect('Radarr');
        expect(tested()[0][2]).toEqual({
            type: 'radarr',
            url: 'http://attic:7878/',
            insecureHttps: false,
            apiKey: 'fresh-key',
        });
        expect(messages().join()).toContain('Radarr 5.1.0 answers, and is turned on');
        await save();
        expect(saved().config).toEqual({
            comingSoon: {
                enabled: true,
                daysAhead: 90,
                maxItems: 20,
                sources: [
                    {
                        type: 'radarr',
                        enabled: true,
                        url: 'http://attic:7878',
                        insecureHttps: false,
                        apiKey: 'fresh-key',
                    },
                ],
            },
        });
        expect(dialogs()).toEqual([]);
    });

    test('says what is wrong next to the field, and what the server says', async () => {
        await open(
            'coming',
            {},
            {
                '/api/admin/test-arr': {
                    status: 400,
                    body: { error: 'This is Radarr, not Sonarr. Is the port right?' },
                },
            }
        );
        at('sonarr.enabled').querySelector('[role="switch"]').click();
        await save();
        expect(saved()).toBeUndefined();
        expect(at('sonarr.url').textContent).toContain('Type the address of Sonarr first');
        type('sonarr.url', 'attic:8989');
        await save();
        expect(at('sonarr.url').textContent).toContain('starts with http://');
        type('sonarr.url', 'http://attic:8989');
        type('sonarr.apiKey', 'k');
        await connect('Sonarr');
        expect(messages().join()).toContain('This is Radarr, not Sonarr');
    });

    test('a stored key stays, and so does a second Radarr', async () => {
        const second = radarr({ name: 'Second', url: 'http://cellar:7878' });
        await open('coming', {
            comingSoon: { enabled: true, daysAhead: 60, maxItems: 20, sources: [radarr(), second] },
        });
        expect(isOn('radarr.enabled')).toBe('true');
        type('maxItems', '5');
        await save();
        expect(saved().config.comingSoon).toMatchObject({
            maxItems: 5,
            sources: [radarr({ insecureHttps: false }), second],
        });
    });

    test('the switch in the list turns all of it off and on again', async () => {
        const toggle = () =>
            document.querySelector('.side-list [aria-label="Use Coming soon"]').click();
        await open('', { comingSoon: { enabled: true, sources: [radarr()] } });
        toggle();
        await flush();
        expect(saved().config.comingSoon).toEqual({ enabled: false, sources: [radarr()] });

        leave();
        await open('', { comingSoon: { enabled: false, sources: [radarr({ enabled: false })] } });
        toggle();
        await flush();
        expect(saved().config.comingSoon).toEqual({ enabled: true, sources: [radarr()] });

        leave();
        await open('', {});
        toggle();
        await flush();
        expect(saved()).toBeUndefined();
        expect(app.go).toHaveBeenCalledWith('library/coming');
    });
});

describe('Other players, Kodi and Home Assistant', () => {
    const HOME = [
        { id: 'media_player.film_room', name: 'Film room' },
        { id: 'media_player.kitchen', name: 'Kitchen' },
    ];
    const answers = {
        '/api/admin/test-player': sent =>
            sent.type === 'kodi'
                ? { success: true, message: 'Kodi 21.1 answers' }
                : { success: true, message: 'Home Assistant answers', players: HOME },
    };
    const connect = async name => {
        document.querySelector(`#main [aria-label="Connect ${name}"]`).click();
        await flush();
    };
    const tested = () =>
        asked.filter(([, url]) => url === '/api/admin/test-player').map(([, , sent]) => sent);

    test('connecting Kodi turns it on; the password goes where the tokens are', async () => {
        await open('players', {}, answers, {});
        expect(notes().join()).toContain('It is off now');
        type('kodi.hostname', '192.168.1.20');
        type('kodi.username', 'lamp');
        type('kodi.password', 'fresh-password');
        await connect('Kodi');
        expect(tested()).toEqual([
            {
                type: 'kodi',
                hostname: '192.168.1.20',
                port: 8080,
                username: 'lamp',
                insecureHttps: false,
                password: 'fresh-password',
            },
        ]);
        expect(messages().join()).toContain('Kodi 21.1 answers, and is turned on');
        // Only something to choose with https
        expect(at('kodi.insecureHttps').hidden).toBe(true);
        void press('Save and restart', document.querySelector('.savebar'));
        await flush();
        expect(saved().env).toEqual({ KODI_PASSWORD: 'fresh-password' });
        expect(saved().config.players.kodi).toEqual({
            enabled: true,
            hostname: '192.168.1.20',
            port: 8080,
            username: 'lamp',
            insecureHttps: false,
        });
        expect(JSON.stringify(saved().config)).not.toContain('fresh-password');
        expect(dialogs()[0].textContent).toContain('Posterrama restarts');
    });

    test('Home Assistant gives its players to choose from', async () => {
        const players = { homeAssistant: { url: 'http://ha:8123', entities: [] } };
        await open('players', { players }, answers, { HOME_ASSISTANT_TOKEN: true });
        const chips = [...at('home.entities').querySelectorAll('.chip')];
        expect(chips.map(one => one.textContent)).toEqual(['Film room', 'Kitchen']);
        at('home.enabled').querySelector('[role="switch"]').click();
        await save();
        expect(saved()).toBeUndefined();
        expect(at('home.entities').textContent).toContain('Choose a player first');
        chips[0].click();
        await save();
        expect(saved().config.players.homeAssistant).toMatchObject({
            enabled: true,
            entities: ['media_player.film_room'],
        });
        // Without a new token there is no restart
        expect(saved().env).toEqual({});
        expect(dialogs()).toEqual([]);
        expect(messages().join()).toContain('Saved');
    });

    test('the list says what is in use', async () => {
        const devices = [{ id: 'one', type: 'kaleidescape', enabled: true, hostname: 'cinema' }];
        await open('', { players: { kodi: { enabled: true, hostname: 'attic' }, devices } });
        const line = document.querySelector('.side-list [data-id="players"]');
        expect(line.textContent).toBe('Other playersKodi and Kaleidescape');
    });
});

describe('The players of a home cinema', () => {
    const film = { id: 'one', type: 'kaleidescape', enabled: true, hostname: '192.168.1.40' };
    const good = { '/api/admin/test-player': { body: { message: 'Kaleidescape answers' } } };
    const bad = { '/api/admin/test-player': { status: 400, body: { error: 'Nothing answers' } } };
    const put = (name, text) => (dialogs()[0].querySelector(`[name="${name}"]`).value = text);
    const devices = () => saved()?.config.players;
    const label = text => document.querySelector(`#main [aria-label="${text}"]`);

    test('adding one tries it first, and says that it was never tried on a real one', async () => {
        await open('players', {}, good, {});
        expect(document.getElementById('main').textContent).toContain('not tried on real ones');
        await press('Add a player');
        await press('Connect', dialogs()[0]);
        expect(dialogs()[0].textContent).toContain('Address');
        expect(saved()).toBeUndefined();
        put('hostname', ' http://192.168.1.40/ ');
        put('name', 'Film room');
        await press('Connect', dialogs()[0]);
        await flush();
        expect(asked.find(([, url]) => url === '/api/admin/test-player')[2]).toEqual({
            type: 'kaleidescape',
            hostname: '192.168.1.40',
        });
        // Nothing else of the other players is sent along
        expect(devices()).toEqual({
            devices: [
                {
                    id: expect.stringMatching(/^[a-z0-9]{8}$/),
                    type: 'kaleidescape',
                    enabled: true,
                    name: 'Film room',
                    hostname: '192.168.1.40',
                },
            ],
        });
        expect(dialogs()).toEqual([]);
        expect(messages().join()).toContain('Kaleidescape answers');
        expect(label('Use Film room').getAttribute('aria-checked')).toBe('true');
    });

    test('one that is off now can be saved all the same', async () => {
        await open('players', {}, bad, {});
        await press('Add a player');
        put('hostname', '192.168.1.40');
        await press('Connect', dialogs()[0]);
        expect(dialogs()[1].textContent).toContain('Nothing answers');
        await press('Back', dialogs()[1]);
        expect(dialogs()).toHaveLength(1);
        expect(saved()).toBeUndefined();
        await press('Connect', dialogs()[0]);
        await press('Save it', dialogs()[1]);
        await flush();
        expect(devices().devices).toHaveLength(1);
    });

    test('change, turn off and remove, without touching the others', async () => {
        const other = { ...film, id: 'two', name: 'Bedroom', type: 'from-later' };
        await open('players', { players: { devices: [film, other] } }, good, {});
        label('Change Kaleidescape').click();
        await flush();
        put('hostname', '192.168.1.40:10001');
        await press('Connect', dialogs()[0]);
        await flush();
        expect(devices().devices).toEqual([{ ...film, name: '', port: 10001 }, other]);

        label('Use Bedroom').click();
        await flush();
        expect(devices().devices[1]).toEqual({ ...other, enabled: false });

        // A kind of a newer version can only be turned off or removed
        expect(label('Change Bedroom')).toBeNull();
        label('Remove Bedroom').click();
        await flush();
        await press('Remove', dialogs()[0]);
        await flush();
        expect(devices().devices.map(one => one.id)).toEqual(['one']);
    });
});
