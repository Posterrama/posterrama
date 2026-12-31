const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const schema = require('../../config.schema.json');
const {
    TRANSITIONS,
    LEGACY_TRANSITION_MAP,
    normalizeCinematicTransitions,
} = require('../../utils/cinema-transition-compat');

describe('cinema-transition-compat', () => {
    test('maps deprecated cinematic transitions', () => {
        const cfg = {
            cinema: {
                poster: {
                    cinematicTransitions: {
                        selectionMode: 'single',
                        singleTransition: 'zoomIn',
                        enabledTransitions: [
                            'fade',
                            'spotlight',
                            'rackFocus',
                            'lightSweep',
                            'smokeFade',
                        ],
                    },
                },
            },
        };

        const res = normalizeCinematicTransitions(cfg);
        expect(res).toEqual({ changed: true });
        expect(cfg.cinema.poster.cinematicTransitions.singleTransition).toBe('depth');
        expect(cfg.cinema.poster.cinematicTransitions.enabledTransitions).toEqual([
            'dissolve',
            'sweep',
        ]);
    });

    test('is safe on partial configs', () => {
        expect(normalizeCinematicTransitions({})).toEqual({ changed: false });
        expect(normalizeCinematicTransitions({ cinema: {} })).toEqual({ changed: false });
    });

    test('ensures at least one enabled transition when array becomes empty', () => {
        const cfg = {
            cinema: {
                poster: {
                    cinematicTransitions: {
                        enabledTransitions: [],
                    },
                },
            },
        };

        const res = normalizeCinematicTransitions(cfg);
        expect(res.changed).toBe(true);
        expect(cfg.cinema.poster.cinematicTransitions.enabledTransitions).toEqual(['dissolve']);
    });

    test('every name of before is one of now, the same as the page thinks', () => {
        const { window } = new JSDOM('', { runScripts: 'outside-only' });
        window.eval(fs.readFileSync(path.join(__dirname, '../../public/changes.js'), 'utf8'));
        const page = window.PosterramaChanges;
        expect([...page.NAMES]).toEqual(TRANSITIONS);
        for (const [old, now] of Object.entries(page.BEFORE))
            expect([old, LEGACY_TRANSITION_MAP[old]]).toEqual([old, now]);
        for (const now of Object.values(LEGACY_TRANSITION_MAP)) expect(TRANSITIONS).toContain(now);
        const { enum: known } =
            schema.properties.cinema.properties.poster.properties.cinematicTransitions.properties
                .singleTransition;
        expect(known).toEqual(TRANSITIONS);
    });
});
