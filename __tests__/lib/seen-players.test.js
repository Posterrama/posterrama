/** Players that were seen lately can still be chosen while they are off */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createSeenPlayers } = require('../../lib/seen-players');

const DAY = 24 * 60 * 60 * 1000;
let folder;
let now;
const make = () =>
    createSeenPlayers({ file: path.join(folder, 'cache/players.json'), clock: () => now });
const player = (id, name = id) => ({ id: `plex:${id}`, name, source: 'plex' });

beforeEach(() => {
    now = Date.parse('2026-01-01T20:00:00Z');
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-seen-'));
});
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

test('remembers them after a restart, by their newest name', () => {
    make().note([player('a', 'TV'), player('b')]);
    make().note([player('a', 'Film room'), { id: null, name: 'No number', source: 'plex' }]);
    expect(
        make()
            .list()
            .map(one => one.name)
            .sort()
    ).toEqual(['Film room', 'b']);
});

test('forgets one that did not come by for three months', () => {
    const seen = make();
    seen.note([player('a'), player('b')]);
    now += 80 * DAY;
    seen.note([player('b')]);
    now += 20 * DAY;
    expect(seen.list().map(one => one.name)).toEqual(['b']);
});

test('does not write for every look, and a damaged file is no problem', () => {
    const file = path.join(folder, 'cache/players.json');
    const seen = make();
    seen.note([player('a')]);
    fs.writeFileSync(file, 'damaged');
    now += 10000;
    seen.note([player('a')]);
    expect(fs.readFileSync(file, 'utf8')).toBe('damaged');
    expect(make().list()).toEqual([]);
    now += 2 * DAY;
    seen.note([player('a')]);
    expect(make().list()).toHaveLength(1);
});
