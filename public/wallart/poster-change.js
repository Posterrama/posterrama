/**
 * How a poster on the wall changes into another one. The old and the new poster are both there, so
 * a tile is never empty. Only moves and fades that a TV can do on its graphics chip. Some are the
 * same as in cinema, see changes.js.
 */
(function () {
    'use strict';

    const OUT = 'cubic-bezier(0.16, 1, 0.3, 1)';
    const BOTH = 'cubic-bezier(0.7, 0, 0.2, 1)';

    const element = (style, className) => {
        const el = document.createElement('div');
        if (className) el.className = className;
        el.style.cssText = `position: absolute; inset: 0; ${style || ''}`;
        return el;
    };
    // The styles of a poster on the wall would win from these without !important
    const picture = (url, place = 'inset: 0; width: 100%; height: 100%;') => {
        const img = document.createElement('img');
        img.src = url;
        img.alt = '';
        img.style.cssText =
            `position: absolute; z-index: auto; max-width: none; object-fit: cover; will-change: auto; ${place}`.replace(
                /;/g,
                ' !important;'
            );
        return img;
    };
    const move = (el, frames, duration, easing = 'ease', delay = 0) =>
        el.animate?.(frames, { duration, easing, delay, fill: 'both' });

    // Each one gets the layer over the tile, with the old and the new poster in it, and answers how
    // many milliseconds it takes
    const effects = {
        fade({ before, after }) {
            move(before, { transform: ['scale(1)', 'scale(1.05)'] }, 1200, 'ease-out');
            move(after, { opacity: [0, 1] }, 1000, 'ease-in-out');
            move(after, { transform: ['scale(1.07)', 'scale(1)'] }, 1300, OUT);
            return 1300;
        },

        crossfade({ after }) {
            move(after, { opacity: [0, 1] }, 1500, 'ease-in-out');
            return 1500;
        },

        slide({ before, after, layer }, axis = 'X') {
            const shade = element('background: #000;');
            layer.insertBefore(shade, after);
            move(before, { transform: ['none', `translate${axis}(-38%)`] }, 1100, BOTH);
            move(shade, { opacity: [0, 0.65] }, 1100, BOTH);
            move(after, { transform: [`translate${axis}(101%)`, 'none'] }, 1100, BOTH);
            return 1100;
        },
        slideleft: parts => effects.slide(parts, 'X'),
        slideup: parts => effects.slide(parts, 'Y'),
        'slide-fade'({ before, after }) {
            move(
                before,
                { transform: ['none', 'translateY(-14%)'], opacity: [1, 0] },
                1000,
                'ease-in-out'
            );
            move(after, { transform: ['translateY(22%)', 'none'] }, 1200, OUT);
            move(after, { opacity: [0, 1] }, 700, 'ease-out');
            return 1200;
        },

        // A card with the new poster on its back. Light runs over it while it turns.
        flip({ before, after, layer, tile }) {
            const turned = 'rotateY(180deg)';
            tile.style.overflow = 'visible';
            tile.style.zIndex = '5';
            layer.style.perspective = '900px';
            // Not the old poster, that still hangs under this layer
            layer.style.background = '#050506';
            const card = element('transform-style: preserve-3d; will-change: transform;');
            [before, after].forEach(face => {
                face.style.backfaceVisibility = 'hidden';
                card.appendChild(face);
            });
            const light = element(
                `backface-visibility: hidden; transform: ${turned}; background: linear-gradient(105deg, transparent 20%, rgba(255, 255, 255, 0.75) 48%, transparent 75%);`
            );
            card.appendChild(light);
            after.style.transform = turned;
            layer.appendChild(card);
            move(
                card,
                {
                    transform: [
                        'rotateY(0deg) scale(1)',
                        'rotateY(-90deg) scale(0.86)',
                        'rotateY(-180deg) scale(1)',
                    ],
                },
                1200,
                'cubic-bezier(0.45, 0, 0.2, 1)'
            );
            move(light, { opacity: [0.9, 0] }, 600, 'ease-out', 560);
            return 1200;
        },

        // The sleeve slides away, the record turns, and the next sleeve comes over it
        'vinyl-spin'({ before, after, layer }, url) {
            const table = element(
                'background: radial-gradient(circle at 50% 42%, #2b2b31, #0b0b0d 75%);'
            );
            const record = element(
                'inset: 4%; border-radius: 50%; background: radial-gradient(circle, transparent 17.5%, #050506 18%, #17171a 19%, #0a0a0b 34%, #1b1b1f 35%, #0a0a0b 50%, #19191d 51%, #08080a 69%, #26262b 70%, #08080a 71%); box-shadow: 0 0 1.2em rgba(0, 0, 0, 0.8);'
            );
            const label = picture(url, 'inset: 32%; width: 36%; height: 36%; border-radius: 50%;');
            record.appendChild(label);
            // The shine stands still while the record turns below it
            const shine = element(
                'inset: 4%; border-radius: 50%; background: conic-gradient(from 20deg, transparent 0deg, rgba(255, 255, 255, 0.28) 26deg, transparent 52deg, transparent 180deg, rgba(255, 255, 255, 0.2) 206deg, transparent 232deg);'
            );
            table.append(record, shine);
            layer.insertBefore(table, before);
            move(before, { transform: ['none', 'translateX(-101%)'] }, 900, BOTH);
            move(
                record,
                { transform: ['rotate(-40deg)', 'rotate(620deg)'] },
                3000,
                'cubic-bezier(0.3, 0, 0.6, 1)'
            );
            move(after, { transform: ['translateX(101%)', 'none'] }, 900, BOTH, 2100);
            return 3000;
        },
    };

    // Groups of posters that change in a certain order, and the effects of before 5.3
    const alias = {
        staggered: 'fade',
        ripple: 'depth',
        scanline: 'sweep',
        zoom: 'depth',
        parallax: 'fade',
        neonpulse: 'lamp',
        chromaticshift: 'sweep',
        mosaicshatter: 'slats',
    };

    /** One of the changes of cinema, in a tile. How many milliseconds it takes. */
    const asInCinema = (name, { before, after, layer }) => {
        const ms = 1500;
        const { clientWidth: width, clientHeight: height } = layer;
        for (const one of [before, after]) {
            one.removeAttribute('style');
            one.className = 'change-poster';
            one.decoding = 'sync'; // Not empty for a moment when it comes in
        }
        after.remove();
        layer.classList.add('change');
        layer.style.perspective = `${height * 1.4}px`;
        window.PosterramaChanges.draw(name, {
            layer,
            from: before,
            to: after,
            ms,
            width,
            height,
        }).catch(() => {}); // Taken away before the end
        return ms + 40;
    };
    const isFromCinema = name => !!window.PosterramaChanges?.NAMES.includes(name);

    window.PosterChange = {
        /**
         * @param {HTMLElement} tile - With an <img> in it
         * @param {object} item - posterUrl, already loaded, and title
         * @param {string} effect
         * @returns {number} Milliseconds until it is done
         */
        run(tile, item, effect) {
            const img = tile.querySelector('img');
            tile._posterChange?.();
            const layer = element('z-index: 2; pointer-events: none;', 'poster-change');
            const before = picture(img.getAttribute('src'));
            const after = picture(item.posterUrl);
            layer.append(before, after);
            tile.appendChild(layer);
            const name = alias[effect] || effect;
            const parts = { before, after, layer, tile };
            const time = isFromCinema(name)
                ? asInCinema(name, parts)
                : (effects[name] || effects.fade)(parts, item.posterUrl);

            const { overflow, zIndex } = tile.dataset;
            let timer = null;
            const done = () => {
                clearTimeout(timer);
                tile._posterChange = null;
                img.src = item.posterUrl;
                img.alt = item.title || 'Movie Poster';
                const finish = () => {
                    layer.remove();
                    if (tile._posterChange) return;
                    tile.style.overflow = overflow || 'hidden';
                    tile.style.zIndex = zIndex || '';
                };
                if (img.decode) img.decode().then(finish, finish);
                else finish();
            };
            tile._posterChange = done;
            timer = setTimeout(done, time);
            return time;
        },
    };
})();
