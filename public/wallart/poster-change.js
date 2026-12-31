/**
 * How a poster on the wall changes into another one. The old and the new poster are both there, so
 * a tile is never empty. Only moves and fades that a TV can do on its graphics chip.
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

        // Through the old poster, to the new one behind it
        zoom({ before, after, layer }) {
            layer.insertBefore(after, before);
            move(
                before,
                { transform: ['scale(1)', 'scale(2.4)'] },
                1100,
                'cubic-bezier(0.5, 0, 0.75, 0.4)'
            );
            move(before, { opacity: [1, 1, 0] }, 1000, 'ease-in');
            move(after, { transform: ['scale(0.72)', 'scale(1)'] }, 1300, OUT);
            return 1300;
        },

        // A card with the new poster on its back. Light runs over it while it turns.
        flip({ before, after, layer, tile }) {
            const turned = 'rotateY(180deg)';
            tile.style.overflow = 'visible';
            tile.style.zIndex = '5';
            layer.style.perspective = '900px';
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

        // Two layers at their own pace
        parallax({ before, after }) {
            move(before, { transform: ['scale(1)', 'scale(1.12) translateX(-7%)'] }, 1900, BOTH);
            move(after, { transform: ['scale(1.2) translateX(13%)', 'none'] }, 1900, OUT);
            move(after, { opacity: [0, 1] }, 1000, 'ease-in-out');
            return 1900;
        },

        // A flash of coloured light, that goes on as a glowing edge
        neonpulse({ after, layer }) {
            const color = ['34, 230, 255', '255, 46, 170', '150, 90, 255', '80, 255, 170'][
                Math.floor(Math.random() * 4)
            ];
            const flash = element(
                `background: radial-gradient(closest-side, #fff 0%, rgba(${color}, 0.95) 38%, rgba(${color}, 0.4) 70%, rgba(${color}, 0) 100%);`
            );
            const edge = element(
                `box-shadow: inset 0 0 0 2px rgb(${color}), inset 0 0 26px 6px rgba(${color}, 0.75);`
            );
            layer.append(flash, edge);
            move(after, { opacity: [0, 1] }, 120, 'linear', 330);
            move(
                flash,
                { opacity: [0, 1, 0], transform: ['scale(0.2)', 'scale(2.6)', 'scale(3.4)'] },
                900,
                'ease-in-out'
            );
            move(edge, { opacity: [0, 1, 0.25, 1, 0.5, 0] }, 2000, 'ease-in-out', 250);
            return 2250;
        },

        // Red, green and blue come together, as on a projector that is being adjusted
        chromaticshift({ after, layer }, url) {
            after.remove();
            const screen = element('isolation: isolate; background: #000;');
            const image = `url("${url.replace(/["\\]/g, '\\$&')}")`;
            [
                ['#f00', -16, -3],
                ['#0f0', 0, 5],
                ['#00f', 16, -3],
            ].forEach(([color, x, y]) => {
                const channel = element(
                    `background: ${image} center / cover, ${color}; background-blend-mode: multiply; mix-blend-mode: screen;`
                );
                screen.appendChild(channel);
                move(
                    channel,
                    {
                        transform: [
                            `translate(${x}%, ${y}%) scale(1.12)`,
                            `translate(${-x / 5}%, 0) scale(1.03)`,
                            'none',
                        ],
                    },
                    1700,
                    'cubic-bezier(0.35, 0, 0.15, 1)'
                );
            });
            layer.appendChild(screen);
            move(screen, { opacity: [0, 1] }, 350, 'ease-out');
            return 1700;
        },

        // The new poster falls into place, piece by piece
        mosaicshatter({ after, layer }, url) {
            after.remove();
            const [columns, rows] = [4, 6];
            const middle = [Math.random() * columns, Math.random() * rows];
            layer.style.perspective = '700px';
            const { clientWidth, clientHeight } = layer;
            let last = 0;
            for (let i = 0; i < columns * rows; i++) {
                const [c, r] = [i % columns, Math.floor(i / columns)];
                // The picture lies in every piece as large as the tile, so the pieces fit exactly
                const piece = document.createElement('div');
                piece.style.cssText = `position: absolute; overflow: hidden; left: ${(c * 100) / columns}%; top: ${(r * 100) / rows}%; width: ${100.4 / columns}%; height: ${100.4 / rows}%;`;
                const part = picture(
                    url,
                    `left: ${(-c * clientWidth) / columns}px; top: ${(-r * clientHeight) / rows}px; width: ${clientWidth}px; height: ${clientHeight}px;`
                );
                piece.appendChild(part);
                layer.appendChild(piece);
                const delay = Math.hypot(c - middle[0], r - middle[1]) * 95 + Math.random() * 90;
                last = Math.max(last, delay);
                move(
                    piece,
                    {
                        transform: ['rotateX(-100deg) scale(0.6)', 'none'],
                        opacity: [0, 1, 1],
                    },
                    700,
                    OUT,
                    delay
                );
            }
            return last + 700;
        },

        // A line of light draws the new poster from top to bottom
        wipe({ after, layer }) {
            const window_ = element('overflow: hidden; will-change: transform;');
            window_.appendChild(after);
            const line = element(
                'inset: auto 0 0; height: 14%; background: linear-gradient(0deg, #fff 0%, rgba(140, 225, 255, 0.85) 6%, rgba(90, 190, 255, 0) 100%);'
            );
            window_.appendChild(line);
            layer.appendChild(window_);
            // The frame goes down while the picture in it goes up just as fast: it stands still
            move(window_, { transform: ['translateY(-100%)', 'none'] }, 1000, 'linear');
            move(after, { transform: ['translateY(100%)', 'none'] }, 1000, 'linear');
            move(line, { opacity: [1, 1, 0] }, 1300, 'ease-in');
            return 1300;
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

    const alias = { scanline: 'wipe', staggered: 'fade', ripple: 'zoom' };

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
            const time = (effects[name] || effects.fade)(
                { before, after, layer, tile },
                item.posterUrl
            );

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
