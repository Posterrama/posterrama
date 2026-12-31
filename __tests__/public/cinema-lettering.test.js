/**
 * The drawn effects of the text above the poster: the drawing, the settings, Home Assistant and the
 * list of what is allowed know the same twelve.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const registry = require('../../utils/capabilityRegistry');
const schema = require('../../config.schema.json');

const KEY = 'cinema.header.typography.textEffect';
const code = fs.readFileSync(path.join(__dirname, '../../public/cinema/lettering.js'), 'utf8');
const { window } = new JSDOM('<span id="text">Now Playing</span>', { runScripts: 'outside-only' });
window.matchMedia = () => ({ matches: false });
window.eval(code);
const lettering = window.PosterramaLettering;

test('every drawn effect can be chosen, everywhere', () => {
    const drawn = [...Object.values(lettering.names)].sort();
    expect(drawn).toHaveLength(12);
    const allowed = KEY.split('.').reduce(
        (node, key) => node.properties[key],
        /** @type {any} */ (schema)
    ).enum;
    expect(allowed).toEqual(expect.arrayContaining(drawn));
    registry.init();
    const offered = registry.get(`settings.${KEY}`).options;
    expect(offered.filter(one => !['none', 'pulse', 'marquee'].includes(one)).sort()).toEqual(
        drawn
    );
    const { allLookFields } = require('../../public/admin-ui/look-settings.js');
    const { options } = allLookFields().find(({ field }) => field.key === KEY).field;
    const ids = list => list.flatMap(one => (Array.isArray(one) ? [one[0]] : ids(one.options)));
    expect(ids(options).sort()).toEqual([...offered].sort());
});

test('an effect that nobody knows leaves the text as it is', () => {
    const host = window.document.getElementById('text');
    host.dataset.text = 'Now Playing';
    expect(() => lettering.dress(host, { name: 'fireworks' })).not.toThrow();
    expect(host.querySelector('canvas')).toBeNull();
    expect(host.textContent).toBe('Now Playing');
});
