/**
 * What the whole wall does together, now and then: one big picture, a wave, or a film with the
 * titles that belong to it. Two more are in colour-shows.js. Everything lies over the wall, so the wall itself only gets its new
 * posters. Only turns, moves and fades, which a TV does on its graphics chip.
 */
(function () {
    'use strict';

    const SMOOTH = 'cubic-bezier(0.45, 0, 0.15, 1)';
    const LAND = 'cubic-bezier(0.2, 0.9, 0.25, 1)';
    const loadImage = url => window.PosterramaCore.loadImage(url);
    const sized = (url, width, height) => window.PosterramaCore.sizedImage(url, width, height);
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const shuffle = list =>
        list
            .map(item => [Math.random(), item])
            .sort((a, b) => a[0] - b[0])
            .map(entry => entry[1]);

    const div = (className, style = '') => {
        const el = document.createElement('div');
        el.className = className;
        el.style.cssText = style;
        return el;
    };
    const move = (el, frames, duration, delay = 0, easing = SMOOTH) =>
        el.animate(frames, { duration, delay, easing, fill: 'both' });

    let current = null; // { layer, stopped, onStop }
    const stop = () => {
        if (!current) return;
        current.stopped = true;
        current.layer.remove();
        current.onStop?.();
        current = null;
    };

    // The posters as they are on the wall now, and the ones that come after the show
    const readWall = ({ tiles, plan }) =>
        tiles
            .map((tile, index) => {
                const { left, top, width, height } = tile.getBoundingClientRect();
                const src = tile.querySelector('img')?.src;
                return {
                    index,
                    item: plan[index],
                    id: tile.dataset.posterId,
                    src,
                    left,
                    top,
                    width,
                    height,
                };
            })
            .filter(one => one.src && one.width);
    const box = ({ left, top, width, height }) =>
        `left: ${left}px; top: ${top}px; width: ${width}px; height: ${height}px;`;
    const face = (className, url) => {
        const img = document.createElement('img');
        img.className = `wall-face ${className}`;
        img.alt = '';
        img.src = url;
        return img;
    };
    // A piece of one large picture
    const piece = (url, style) =>
        div(
            'wall-face is-back',
            `background-image: url("${url.replace(/["\\]/g, '\\$&')}"); ${style}`
        );

    const begin = options => {
        stop();
        const layer = div('wall-show', 'opacity: 0;');
        document.body.appendChild(layer);
        const show = { layer, stopped: false, tiles: readWall(options) };
        current = show;
        return show;
    };
    // Only comes over the wall once its pictures can be drawn: otherwise it is black for a moment
    const appear = async show => {
        const images = [...show.layer.querySelectorAll('img')];
        await Promise.race([
            Promise.all(images.map(img => img.decode?.().catch(() => {}))),
            wait(2500),
        ]);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        show.layer.style.opacity = '1';
    };
    const end = show => {
        if (current === show) stop();
    };

    // How far a tile is from a corner, 0 to 1: the order in which a wave reaches it
    const fromCorner = () => {
        const [x, y] = [Math.random() < 0.5, Math.random() < 0.5];
        const { innerWidth: w, innerHeight: h } = window;
        return ({ left, top, width, height }) => {
            const across = (left + width / 2) / w;
            const down = (top + height / 2) / h;
            const far = ((x ? across : 1 - across) + (y ? down : 1 - down)) / 2;
            // A poster can lie past the edge
            return Math.min(1, Math.max(0, far));
        };
    };

    const card = (one, front, back) => {
        const el = div('wall-card', box(one));
        const inner = div('wall-card-inner');
        inner.append(face('is-front', front), back);
        el.appendChild(inner);
        return { el, inner };
    };

    const turn = (inner, from, to, delay, duration = 1300) =>
        move(
            inner,
            {
                transform: [
                    `rotateY(${from}deg) scale(1)`,
                    `rotateY(${(from + to) / 2}deg) scale(0.82)`,
                    `rotateY(${to}deg) scale(1)`,
                ],
            },
            duration,
            delay
        );

    // Loads the posters that come after the show. One without a picture stays away.
    const newPosters = show =>
        Promise.all(
            show.tiles.map(async one => {
                if (!one.item?.posterUrl) return;
                const url = sized(one.item.posterUrl, one.width);
                const image = await loadImage(url);
                if (image) Object.assign(one, { next: url, nextImage: image });
            })
        );

    window.WallShows = {
        stop,
        // For the shows that are in a file of their own (colour-shows.js)
        kit: { begin, end, newPosters, move, shuffle, wait },

        /** Every poster turns, in a wave that crosses the wall */
        async wave(options) {
            const show = begin(options);
            await newPosters(show);
            if (show.stopped) return;
            const order = fromCorner();
            const cards = show.tiles
                .filter(one => one.next)
                .map(one => {
                    const { el, inner } = card(one, one.src, face('is-back', one.next));
                    show.layer.appendChild(el);
                    return { one, inner };
                });
            await appear(show);
            if (show.stopped) return;
            cards.forEach(({ one, inner }) => {
                turn(inner, 0, 180, 100 + order(one) * 2200);
                // Below the cards the wall changes, unseen
                options.put(one.index, one.item, one.next);
            });
            await wait(3700);
            end(show);
        },

        /** All posters turn, and are one film picture together. Then they turn on to new posters. */
        async bigPicture(options) {
            const { hold = 9000 } = options;
            const films = shuffle(
                options.pool.filter(item => item.backgroundUrl && item.posterUrl)
            );
            const show = begin(options);
            let film = null;
            let picture = '';
            const wide = Math.max(window.innerWidth, (window.innerHeight * 16) / 9);
            for (const one of films.slice(0, 4)) {
                picture = sized(one.backgroundUrl, wide * 0.75);
                if (await loadImage(picture)) {
                    film = one;
                    break;
                }
            }
            if (!film || show.stopped) return end(show);
            await newPosters(show);
            if (show.stopped) return;

            const { innerWidth: w, innerHeight: h } = window;
            const high = Math.max(h, (w * 9) / 16);
            const across = (high * 16) / 9;
            const order = fromCorner();
            const cards = show.tiles.map(one => {
                const back = piece(
                    picture,
                    `background-size: ${across}px ${high}px; background-position: ${-(one.left + (across - w) / 2)}px ${-(one.top + (high - h) / 2)}px;`
                );
                const { el, inner } = card(one, one.src, back);
                show.layer.appendChild(el);
                return { one, inner };
            });
            await appear(show);
            if (show.stopped) return;
            cards.forEach(({ one, inner }) => turn(inner, 0, 180, 100 + order(one) * 2400));
            await wait(3850);
            if (show.stopped) return;

            // One whole picture over the pieces, that slowly comes closer
            const whole = div('wall-whole');
            const image = face('is-whole', picture);
            const text = div('wall-title');
            const name = div('wall-title-name');
            name.textContent = film.title || '';
            const about = div('wall-title-about');
            about.textContent = [film.year, (film.genres || []).slice(0, 2).join(', ')]
                .filter(Boolean)
                .join('  ·  ');
            text.append(name, about);
            whole.append(image, div('wall-whole-shade'), text);
            show.layer.appendChild(whole);
            move(whole, { opacity: [0, 1] }, 600, 0, 'ease');
            move(
                image,
                { transform: ['scale(1)', 'scale(1.08)'] },
                hold + 1200,
                0,
                'cubic-bezier(0.3, 0, 0.7, 1)'
            );
            move(
                text,
                { opacity: [0, 1], transform: ['translateY(30%)', 'none'] },
                1200,
                500,
                LAND
            );
            cards.forEach(({ one, inner }) => {
                if (one.next) options.put(one.index, one.item, one.next);
                // The front is the poster that comes next
                if (one.next) inner.querySelector('.is-front').src = one.next;
            });
            await wait(hold);
            if (show.stopped) return;
            move(text, { opacity: [1, 0] }, 500, 0, 'ease');
            move(image, { transform: ['scale(1.08)', 'scale(1)'] }, 900);
            await wait(900);
            if (show.stopped) return;
            move(whole, { opacity: [1, 0] }, 350, 0, 'ease');
            const back = fromCorner();
            cards.forEach(({ one, inner }) => turn(inner, 180, 360, 250 + back(one) * 2400));
            await wait(4100);
            end(show);
        },

        /**
         * One film comes forward, and titles that belong to it glide towards it: of the same
         * director, with the same people, or of the same kind.
         */
        async together(options) {
            const { pool, idOf, hold = 9000 } = options;
            const show = begin(options);
            const { innerWidth: w, innerHeight: h } = window;
            const { tiles } = show;
            const cell = tiles.reduce((a, b) => (a.width <= b.width ? a : b));
            // The wall itself, which can go on past the edges of the screen
            const x0 = Math.min(...tiles.map(one => one.left));
            const y0 = Math.min(...tiles.map(one => one.top));
            const wide = Math.max(...tiles.map(one => one.left + one.width)) - x0;
            const high = Math.max(...tiles.map(one => one.top + one.height)) - y0;
            const columns = Math.max(3, Math.round(wide / cell.width));
            const rows = Math.max(3, Math.round(high / cell.height));
            const [cw, ch] = [wide / columns, high / rows];
            const span = columns >= 8 && rows >= 4 ? 2 : Math.min(3, columns - 2, rows - 1);

            const names = list => (list || []).map(one => one?.name || one).filter(Boolean);
            const people = item => names(item.cast?.length ? item.cast : item.actors).slice(0, 8);
            const reasons = [
                [item => names(item.collections), one => one, 60],
                [item => names(item.directors), one => `Directed by ${one}`, 50],
                [item => people(item), one => `With ${one}`, 40],
                [item => names(item.genres), one => one, 8],
            ];
            const on = new Map(tiles.map(one => [one.id, one]));
            const placeOf = item => on.get(idOf(item));
            // A film that is in two libraries is still one film
            const seen = new Set();
            const usable = pool.filter(
                item => item.posterUrl && !seen.has(idOf(item)) && seen.add(idOf(item))
            );
            // With less films than places there would be holes
            if (usable.length <= columns * rows) return window.WallShows.wave(options);
            const relate = film =>
                usable
                    .filter(item => item !== film && item.title !== film.title)
                    .map(item => {
                        // Rather one that is on the wall already: it glides to its new place
                        let score = Math.random() + (placeOf(item) ? 7 : 0);
                        let why = '';
                        reasons.forEach(([read, say, points]) => {
                            const shared = read(film).filter(one => read(item).includes(one));
                            if (!shared.length) return;
                            if (!why) why = say(shared[0]);
                            score += points * Math.min(shared.length, 3);
                        });
                        return { item, score, why };
                    })
                    .sort((a, b) => b.score - a.score);
            // The film with the best company of a few
            let best = null;
            shuffle(usable)
                .slice(0, 14)
                .forEach(film => {
                    const list = relate(film);
                    const worth = list
                        .slice(0, 10)
                        .reduce((sum, one) => sum + Math.min(one.score, 90), 0);
                    if (!best || worth > best.worth) best = { film, list, worth };
                });
            if (!best) return end(show);

            const places = [];
            const [c0, r0] = [Math.floor((columns - span) / 2), Math.floor((rows - span) / 2)];
            for (let r = 0; r < rows; r++)
                for (let c = 0; c < columns; c++)
                    if (c < c0 || c >= c0 + span || r < r0 || r >= r0 + span)
                        places.push({
                            left: x0 + c * cw,
                            top: y0 + r * ch,
                            width: cw,
                            height: ch,
                            far: Math.hypot(
                                (c + 0.5 - columns / 2) / columns,
                                (r + 0.5 - rows / 2) / rows
                            ),
                        });
            places.sort((a, b) => a.far - b.far);
            const hero = {
                left: x0 + c0 * cw,
                top: y0 + r0 * ch,
                width: span * cw,
                height: span * ch,
            };
            const heroUrl = sized(best.film.posterUrl, hero.width);
            const chosen = best.list.slice(0, places.length);
            await Promise.all([
                loadImage(heroUrl),
                ...chosen.map(async one => {
                    one.url = sized(one.item.posterUrl, cw);
                    one.ok = await loadImage(one.url);
                }),
            ]);
            if (show.stopped) return;

            const scene = div('wall-scene');
            show.layer.appendChild(scene);
            // Titles that stay glide from where they are, the others make room for the new ones
            const glides = new Set(
                [best.film, ...chosen.map(one => one.item)].map(placeOf).filter(Boolean)
            );
            const moves = [];
            const later = (...args) => moves.push(args);
            tiles.forEach(one => {
                if (glides.has(one)) return;
                const old = div('wall-loose', box(one));
                old.appendChild(face('', one.src));
                scene.appendChild(old);
                later(
                    old,
                    { transform: ['none', 'scale(0.82)'], opacity: [1, 0] },
                    900,
                    700 + Math.random() * 700
                );
            });
            const fly = (place, url, item, delay, isHero) => {
                const el = div(`wall-loose${isHero ? ' is-hero' : ''}`, box(place));
                el.appendChild(face('', url));
                scene.appendChild(el);
                const start = placeOf(item);
                const middle = [place.left + place.width / 2, place.top + place.height / 2];
                const dx = start
                    ? start.left + start.width / 2 - middle[0]
                    : (middle[0] - w / 2) * 1.4;
                const dy = start
                    ? start.top + start.height / 2 - middle[1]
                    : (middle[1] - h / 2) * 1.4;
                const scale = start ? start.width / place.width : 0.7;
                later(
                    el,
                    {
                        transform: [`translate(${dx}px, ${dy}px) scale(${scale})`, 'none'],
                        opacity: start || isHero ? [1, 1] : [0, 1],
                    },
                    1700,
                    delay,
                    LAND
                );
                return el;
            };
            places.forEach((place, i) => {
                const one = chosen[i];
                if (one?.ok) fly(place, one.url, one.item, 350 + place.far * 1700);
            });
            const big = fly(hero, heroUrl, best.film, 200, true);
            const why = chosen.find(one => one.why)?.why;
            if (why) {
                const label = div('wall-why');
                label.textContent = why;
                big.appendChild(label);
                later(label, { opacity: [0, 1] }, 900, 2000, 'ease');
            }
            await appear(show);
            if (show.stopped) return;
            moves.forEach(args => move(...args));
            await wait(2600);
            if (show.stopped) return;
            await newPosters(show);
            await wait(hold);
            if (show.stopped) return;
            tiles.forEach(one => one.next && options.put(one.index, one.item, one.next));
            await wait(150);
            move(show.layer, { opacity: [1, 0] }, 1100, 0, 'ease-in-out');
            await wait(1150);
            end(show);
        },
    };
})();
