/**
 * Choices for Cinema that went away: who had one of them gets the one that is most like it.
 */
const { BEFORE, tidy } = require('../../utils/choices-before');
const schema = require('../../config.schema.json');
const registry = require('../../utils/capabilityRegistry');

const settingOf = path =>
    path.split('.').reduce((node, key) => node.properties[key], schema.properties.cinema);

test('every old choice is still accepted, and becomes one that is there now', () => {
    for (const [path, choices] of Object.entries(BEFORE)) {
        const allowed = settingOf(path).enum;
        for (const [old, now] of Object.entries(choices)) {
            expect([path, allowed.includes(old), allowed.includes(now)]).toEqual([
                path,
                true,
                true,
            ]);
            expect(Object.keys(choices)).not.toContain(now === 'none' ? '' : now);
        }
    }
});

test('Home Assistant does not offer them any more', () => {
    registry.init();
    for (const [path, choices] of Object.entries(BEFORE)) {
        const offered = registry.get(`settings.cinema.${path}`)?.options || [];
        expect(offered.filter(one => one in choices)).toEqual([]);
    }
});

test('stored settings go on with the choices of now', () => {
    const cinema = {
        poster: { style: 'ornate', overlay: 'vhs', frameWidth: 9 },
        background: { mode: 'curtain' },
        header: { typography: { fontFamily: 'retro', textEffect: 'fire', shadow: 'dramatic' } },
        presets: {
            customStyles: [
                { name: 'Mine', poster: { style: 'neon' }, typography: { fontFamily: 'bold' } },
            ],
        },
    };
    expect(tidy(cinema)).toBe(true);
    expect(cinema).toEqual({
        poster: { style: 'framed', overlay: 'none', frameWidth: 9 },
        background: { mode: 'ambient' },
        header: { typography: { fontFamily: 'cinematic', textEffect: 'gold', shadow: 'dramatic' } },
        presets: {
            customStyles: [
                {
                    name: 'Mine',
                    poster: { style: 'floating' },
                    typography: { fontFamily: 'poster' },
                },
            ],
        },
    });
    expect(tidy(cinema)).toBe(false);
    for (const nothing of [undefined, null, {}, { header: null }, { poster: 'x' }])
        expect(tidy(nothing)).toBe(false);
});

test('a glow around the letters is the light from behind, unless there is an effect', () => {
    const lit = typography => {
        const cinema = { header: { typography } };
        tidy(cinema);
        return cinema.header.typography;
    };
    expect(lit({ shadow: 'neon' })).toEqual({ shadow: 'none', textEffect: 'backlit' });
    expect(lit({ shadow: 'glow', textEffect: 'none' }).textEffect).toBe('backlit');
    expect(lit({ shadow: 'glow', textEffect: 'chrome' }).textEffect).toBe('steel');
});
