/**
 * The deleted screens that Home Assistant still has to forget, over a restart.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createGoneScreens } = require('../../lib/gone-screens');

let dir;
beforeEach(() => (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gone-screens-'))));
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

test('are there after a restart, until they are removed', () => {
    const file = path.join(dir, 'cache', 'gone.json');
    const gone = createGoneScreens(file);
    expect(gone.list()).toEqual([]);
    gone.add('hall');
    gone.add('attic');
    gone.add('hall');
    const later = createGoneScreens(file);
    expect(later.list()).toEqual(['hall', 'attic']);
    later.remove('hall');
    expect(createGoneScreens(file).list()).toEqual(['attic']);
});

test('a damaged file is no problem', () => {
    const file = path.join(dir, 'gone.json');
    fs.writeFileSync(file, '{"a"');
    const gone = createGoneScreens(file);
    gone.add('hall');
    expect(createGoneScreens(file).list()).toEqual(['hall']);
});
