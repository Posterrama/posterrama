/** What everybody can read says nothing about Front Row until it is for sale: see lib/front-row/keys.js */
const fs = require('fs');
const os = require('os');
const path = require('path');
const frontRowForSale = require('../../scripts/lib/frontRowForSale');
const { generate } = require('../../swagger');

const NAME = /front[ -]?row/i;
const root = path.join(__dirname, '../..');

test('the documentation of the API has it only when asked', () => {
    const hidden = generate(null, { frontRow: false });
    const shown = generate(null, { frontRow: true });
    expect(JSON.stringify(hidden)).not.toMatch(NAME);
    expect(shown.paths).toHaveProperty(['/api/admin/front-row']);
    // Nothing else is gone
    const others = Object.keys(shown.paths).filter(one => !NAME.test(one));
    expect(Object.keys(hidden.paths)).toEqual(others);
});

test('a server says what it has keys for', () => {
    jest.isolateModules(() => {
        const keys = require('../../lib/front-row/keys');
        const isForSale = jest.spyOn(keys, 'isForSale');
        for (const answer of [true, false]) {
            isForSale.mockReturnValue(answer);
            jest.resetModules();
            jest.doMock('../../lib/front-row/keys', () => keys);
            expect(NAME.test(JSON.stringify(require('../../swagger').generate()))).toBe(answer);
        }
        jest.dontMock('../../lib/front-row/keys');
    });
});

test('the file with the API and the online demo leave it out', () => {
    // From here on it may be everywhere
    if (frontRowForSale()) return;

    const api = fs.readFileSync(path.join(root, 'docs/openapi-latest.json'), 'utf8');
    expect(api).not.toMatch(NAME);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posterrama-hidden-'));
    try {
        const demo = path.join(dir, 'demo');
        require('../../scripts/build-demo').build(demo);
        const files = fs
            .readdirSync(demo, { recursive: true, withFileTypes: true })
            .filter(one => one.isFile())
            .map(one => path.join(one.parentPath, one.name));
        expect(files.length).toBeGreaterThan(50);
        const naming = files.filter(
            file => NAME.test(path.basename(file)) || NAME.test(fs.readFileSync(file, 'latin1'))
        );
        expect(naming).toEqual([]);
        // Leaving lines out must leave a program that still runs
        const { parse } = require('acorn');
        for (const file of files.filter(one => one.endsWith('.js'))) {
            const text = fs.readFileSync(file, 'utf8');
            const sourceType = /^(import|export)\b/m.test(text) ? 'module' : 'script';
            expect(() => parse(text, { ecmaVersion: 'latest', sourceType })).not.toThrow();
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
