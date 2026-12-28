/**
 * The page of film night: what it says about the evening, and what a choice sends.
 */
const { openAdmin, closeAdmin, serve, flush } = require('../../test-support/admin-page');
const { DEFAULTS } = require('../../lib/film-night');

const root = () => document.getElementById('main');
const at = time => new Date(`2026-01-16T${time}:00+01:00`).getTime();
const planned = {
    startsAt: at('21:00'),
    zone: 'Europe/Amsterdam',
    film: { key: 'plex-Den-7', title: 'A Lighthouse for Two' },
    step: 'own',
    playing: null,
    steps: [
        { id: 'coming', at: at('20:30') },
        { id: 'before', at: at('20:50') },
        { id: 'film', at: at('21:00') },
        { id: 'paused', at: null },
        { id: 'after', at: null },
        { id: 'night', at: at('23:30') },
    ],
};
let view;
let state;
let asked;
const open = async (change = {}, path = ['film-night']) => {
    state = {
        settings: { ...DEFAULTS, screens: ['hall'] },
        evening: null,
        possible: { trailer: true, why: {} },
        ended: null,
        ...change,
    };
    const load = openAdmin();
    asked = serve({
        '/api/devices': {
            body: [
                { id: 'hall', name: 'Hall' },
                { id: 'bar', name: 'Bar' },
            ],
        },
        '/api/profiles': { body: [] },
        '/get-media': { body: [] },
        '/get-config': { body: {} },
        '/api/film-night': (sent, method) => {
            if (method === 'PUT') Object.assign(state.settings, sent);
            return state;
        },
        '/api/film-night/start': () => (state = { ...state, evening: planned }),
        '/api/film-night/stop': () => (state = { ...state, evening: null }),
        '/api/': { body: {} },
    });
    view = await load('screens').show(root(), { go() {}, title() {}, badge() {} }, path);
    await flush();
};
const lines = () =>
    [...root().querySelectorAll('.evening li')].map(line => [
        line.querySelector('.at').textContent,
        line.querySelector('.help').textContent,
    ]);
const press = async text => {
    [...root().querySelectorAll('button')].find(one => one.textContent === text).click();
    await flush();
};
beforeEach(() => jest.resetModules());
afterEach(() => {
    view?.leave();
    closeAdmin();
});

test('the evening in order, counted from the start, also over midnight', async () => {
    await open({ settings: { ...DEFAULTS, screens: ['hall'], time: '00:15' } });
    expect(lines().map(([time]) => time)).toEqual([
        '',
        '23:45',
        '00:05',
        '00:15',
        '',
        'after',
        '00:30',
    ]);
    expect(lines()[2][1]).toContain('no film is chosen');
});

test('says why a step is skipped and where to change that', async () => {
    await open({
        possible: { trailer: false, why: { coming: 'no-calendar', film: 'no-playback' } },
    });
    expect(lines()[1][1]).toContain('Radarr and Sonarr are not connected');
    expect(lines()[3][1]).toContain('no Plex, Jellyfin or Emby says what is playing');
    expect(root().querySelectorAll('.evening .link')).toHaveLength(3);
});

test('a choice is stored at once; planning sends the time, the zone and the film', async () => {
    await open();
    root().querySelector('[aria-label="Coming soon"]').click();
    await press('Bar');
    const sent = asked.filter(([method]) => method === 'PUT').map(([, , body]) => body);
    expect(sent).toEqual([{ coming: false }, { screens: ['hall', 'bar'] }]);
    await press('Plan the evening');
    expect(asked.find(([method]) => method === 'POST').slice(1)).toEqual([
        '/api/film-night/start',
        { time: '20:30', zone: expect.any(String), film: null },
    ]);
    expect(root().querySelector('.going').textContent).toContain('planned for 21:00');
    expect(root().querySelector('.evening [aria-current]').textContent).toContain(
        'Before the evening'
    );
    await press('Cancel the evening');
    expect(root().querySelector('.going').hidden).toBe(true);
});

test('without a chosen screen it cannot start', async () => {
    await open({ settings: { ...DEFAULTS } });
    const start = [...root().querySelectorAll('button')].filter(one =>
        ['Plan the evening', 'Start now'].includes(one.textContent)
    );
    expect(start.length).toBeGreaterThan(1);
    expect(start.slice(0, 2).every(one => one.disabled)).toBe(true);
});

test('tells that Posterrama was off during the evening', async () => {
    await open({ ended: { reason: 'missed', at: 1 } });
    expect(root().querySelector('.note').textContent).toContain('was off');
});
    expect(root().querySelector('.note').textContent).toContain('started again');
});

test('the page with all screens says that film night is on, and nothing without one', async () => {
    await open({}, []);
    expect(root().querySelector('.evening-now').hidden).toBe(true);
    view.leave();
    closeAdmin();
    jest.resetModules();
    await open({ evening: { ...planned, step: 'film', playing: { title: 'Salt' } } }, []);
    expect(root().querySelector('.evening-now').textContent).toContain('Film night is on: Salt');
});
