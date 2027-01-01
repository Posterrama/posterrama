/**
 * How one poster makes way for the next, as in a real cinema: the lamp behind it goes out, a long
 * roll moves on, slats turn. Used by the poster of cinema, by its designs and on the wall.
 *
 * A change is played on copies, in a layer that lies over the place of the poster. The next poster
 * is under it from the start, so whatever happens to a change, the right poster is left. Only
 * opacity and transform move, which every television does without a hitch.
 */
(function () {
    'use strict';

    const NAMES = ['dissolve', 'lamp', 'roll', 'sweep', 'slats', 'flap', 'depth'];
    /** What the changes of before 5.3 became */
    const BEFORE = {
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
    const nameOf = name => (NAMES.includes(name) ? name : BEFORE[name] || null);

    const SOFT = 'cubic-bezier(0.65, 0, 0.2, 1)';
    const LANDS = 'cubic-bezier(0.16, 0.84, 0.24, 1)';

    const add = (parent, className, css) => {
        const one = document.createElement('div');
        one.className = `change-${className}`;
        Object.assign(one.style, css);
        parent.append(one);
        return one;
    };
    const move = (one, steps, timing) => one.animate(steps, { fill: 'both', ...timing }).finished;
    const seen = (...steps) => steps.map(([opacity, offset]) => ({ opacity, offset }));
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    /** A copy of a poster in a piece of the layer, at the place where the poster itself is */
    const part = (piece, poster, x, y, width, height) => {
        const copy = poster.cloneNode();
        // The sizes of the posters on the wall would win from these otherwise
        const place = { left: -x, top: -y, width, height };
        for (const [side, size] of Object.entries(place))
            copy.style.setProperty(side, `${size}px`, 'important');
        piece.append(copy);
    };

    const CHANGES = {
        // Through the dark: never two titles at the same time
        async dissolve({ layer, from, to, ms }) {
            const veil = add(layer, 'veil');
            const out = { duration: ms * 0.42, easing: 'ease-in' };
            await Promise.all([
                move(veil, seen([0], [1]), out),
                move(from, [{ transform: 'none' }, { transform: 'scale(1.035)' }], out),
            ]);
            from.replaceWith(to);
            await Promise.all([
                move(veil, seen([1], [0]), { duration: ms * 0.58, easing: 'ease-out' }),
                move(to, [{ transform: 'scale(1.06)' }, { transform: 'none' }], {
                    duration: ms * 0.9,
                    easing: LANDS,
                }),
            ]);
        },

        // The lamp behind the poster goes out and comes on again
        async lamp({ layer, from, to, ms }) {
            const [veil, bloom] = [add(layer, 'veil'), add(layer, 'bloom')];
            const out = { duration: ms * 0.36, easing: 'linear' };
            await move(veil, seen([0], [0.62, 0.22], [0.3, 0.4], [0.965]), out);
            from.replaceWith(to);
            await wait(ms * 0.09);
            const on = { duration: ms * 0.55, easing: 'linear' };
            await Promise.all([
                move(veil, seen([0.965], [0.35, 0.12], [0.72, 0.24], [0, 0.62], [0]), on),
                move(bloom, seen([0], [0, 0.24], [0.5, 0.5], [0]), on),
            ]);
        },

        // One long roll of posters, with the light of the box between them
        async roll({ layer, from, to, ms }) {
            const strip = add(layer, 'strip');
            to.style.top = '106%';
            strip.append(from, to);
            add(strip, 'gap');
            await move(strip, [{ transform: 'none' }, { transform: 'translateY(-106%)' }], {
                duration: ms,
                easing: 'cubic-bezier(0.7, 0, 0.14, 1)',
            });
        },

        // A band of light uncovers the next one
        async sweep({ layer, from, to, ms }) {
            const [clip, edge] = [add(layer, 'clip'), add(layer, 'edge')];
            clip.append(to);
            const timing = { duration: ms, easing: SOFT };
            const slide = x => [{ transform: `translateX(${x})` }, { transform: 'none' }];
            await Promise.all([
                move(clip, slide('-100%'), timing),
                move(to, slide('100%'), timing),
                move(edge, slide('-100%'), timing),
                move(edge, seen([0], [1, 0.15], [1, 0.8], [0]), { duration: ms }),
                move(from, [{ transform: 'none' }, { transform: 'translateX(7%)' }], timing),
            ]);
        },

        // Turning slats, as on a large sign beside the road
        async slats({ layer, from, to, ms, width, height }) {
            const count = width > height ? 16 : 9;
            const w = width / count;
            const room = add(layer, 'room');
            const turns = [];
            for (let i = 0; i < count; i++) {
                const slat = add(room, 'slat', { left: `${i * w}px`, width: `${w + 0.6}px` });
                const timing = { duration: ms * 0.55, delay: i * ms * 0.05, easing: SOFT };
                [from, to].forEach((poster, side) => {
                    const face = add(slat, 'face', {
                        transform: `${side ? 'rotateY(90deg) ' : ''}translateZ(${w / 2}px)`,
                    });
                    part(face, poster, i * w, 0, width, height);
                    const dark = side ? seen([0.75], [0]) : seen([0], [0.75]);
                    move(add(face, 'veil'), dark, timing);
                });
                const at = angle => ({ transform: `translateZ(${-w / 2}px) rotateY(${angle}deg)` });
                turns.push(move(slat, [at(0), at(-90)], timing));
            }
            from.remove();
            await Promise.all(turns);
        },

        // Folds over in the middle, as on a board with departures
        async flap({ layer, from, to, ms, width, height }) {
            const half = (poster, isTop, className = 'half') => {
                const piece = add(layer, className, {
                    top: isTop ? 0 : `${height / 2}px`,
                    height: `${height / 2}px`,
                });
                part(piece, poster, 0, isTop ? 0 : height / 2, width, height);
                return piece;
            };
            half(to, true);
            const below = half(from, false);
            const falls = half(from, true, 'half change-falls');
            const lands = half(to, false, 'half change-lands');
            from.remove();
            lands.style.visibility = 'hidden';
            const first = { duration: ms * 0.42, easing: 'cubic-bezier(0.6, 0.02, 0.95, 0.5)' };
            move(add(falls, 'veil'), seen([0], [0.7]), first);
            move(add(below, 'veil'), seen([0], [0.55]), first);
            await move(
                falls,
                [{ transform: 'rotateX(0)' }, { transform: 'rotateX(-90deg)' }],
                first
            );
            falls.style.visibility = 'hidden';
            lands.style.visibility = '';
            move(add(lands, 'veil'), seen([0.6], [0]), { duration: ms * 0.4, easing: 'ease-out' });
            await move(
                lands,
                [
                    { transform: 'rotateX(90deg)', easing: 'cubic-bezier(0.2, 0.5, 0.6, 1)' },
                    { transform: 'rotateX(0)', offset: 0.62, easing: 'ease-out' },
                    { transform: 'rotateX(7deg)', offset: 0.78, easing: 'ease-in' },
                    { transform: 'rotateX(0)' },
                ],
                { duration: ms * 0.58 }
            );
        },

        // The present one comes past the viewer, the next one from far behind it
        async depth({ layer, from, to, ms }) {
            layer.prepend(to);
            const veil = add(layer, 'veil', { opacity: 0.94 });
            to.after(veil);
            from.style.zIndex = 4; // Nothing dark over the one that comes past
            const timing = { duration: ms, easing: 'cubic-bezier(0.6, 0, 0.2, 1)' };
            const past = 'translateY(-7%) scale(1.5)';
            await Promise.all([
                move(
                    from,
                    [
                        { transform: 'none', opacity: 1 },
                        { transform: 'translateY(-2%) scale(1.12)', opacity: 1, offset: 0.22 },
                        { transform: past, opacity: 0, offset: 0.5 },
                        { transform: past, opacity: 0 },
                    ],
                    timing
                ),
                move(to, [{ transform: 'scale(0.74)' }, { transform: 'none' }], {
                    duration: ms * 0.88,
                    delay: ms * 0.12,
                    easing: LANDS,
                }),
                move(veil, seen([0.94], [0]), {
                    duration: ms * 0.8,
                    delay: ms * 0.2,
                    easing: 'ease-out',
                }),
            ]);
        },
    };

    const isCalm = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    /**
     * Plays a change over a place on the screen.
     * @param {HTMLElement} place - Where the posters are; the layer covers exactly this
     * @param {HTMLImageElement} from - A picture of the poster that goes, loaded
     * @param {HTMLImageElement} to - A picture of the one that comes, loaded
     * @param {{name?: string, ms?: number, started?: Function}} options - started: the place is
     *   covered, so what is under it can change
     */
    async function play(place, from, to, { name, ms = 2000, started } = {}) {
        stop(place);
        const [width, height] = [place.clientWidth, place.clientHeight];
        const change = isCalm() ? 'dissolve' : nameOf(name) || 'dissolve';
        if (!width || !height || !from || !place.animate) return started?.();
        const layer = document.createElement('div');
        layer.className = 'change';
        for (const picture of [from, to]) {
            picture.removeAttribute('id');
            picture.decoding = 'sync';
            picture.classList.add('change-poster');
        }
        layer.append(from);
        place.append(layer);
        started?.();
        try {
            // Both on the graphics chip before anything moves, or a television begins with a jump
            await Promise.race([Promise.all([from.decode(), to.decode()]), wait(1500)]);
            await wait(60);
            if (layer.isConnected) await CHANGES[change]({ layer, from, to, ms, width, height });
        } catch (_) {
            // The next poster is under the layer already
        }
        layer.remove();
    }

    /** Ends a change at once: what is under it is what has to be there */
    function stop(place) {
        for (const layer of [...place.children]) {
            if (!layer.classList.contains('change')) continue;
            layer.remove();
        }
    }

    /** Draws a change in a layer that is there already: a tile of the wall */
    const draw = (name, parts) => CHANGES[name](parts);

    window.PosterramaChanges = { NAMES, BEFORE, nameOf, play, stop, draw };
})();
