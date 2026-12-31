/**
 * The designs of the wall: three that move as one whole, instead of posters that change one by one.
 *
 * "reveal" (the whole wall turns over and is one picture), "rainbow" (every film by its colour) and
 * "round" (you stand inside a round wall that slowly turns, above a shining floor).
 *
 * Only moves, turns and fades, which a TV does on its graphics chip.
 */
(function () {
    'use strict';

    const pictures = window.PosterramaPictures;
    const { isTall, sized, load, el, picture, paint, coloursOf, logoOf, factsOf } = pictures;
    const NAMES = ['reveal', 'rainbow', 'round'];
    const TURN = 'cubic-bezier(0.5, 0.05, 0.2, 1)';
    const LAND = 'cubic-bezier(0.16, 0.84, 0.24, 1)';

    const isResting = () =>
        window.__posterramaPaused || window.__posterramaPinned || window.__posterramaPoweredOff;
    const isStill = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    const shuffled = list =>
        list
            .map(item => [Math.random(), item])
            .sort((a, b) => a[0] - b[0])
            .map(([, item]) => item);

    /** Every film once, also one that is in two libraries */
    const filmsOf = queue => {
        const seen = new Set();
        return queue.filter(item => {
            if (!item?.posterUrl) return false;
            const id = `${item.type || ''}|${String(item.title).toLowerCase()}|${item.year || ''}`;
            return !seen.has(id) && seen.add(id);
        });
    };

    /* ------------------------------------- One run of a wall --------------------------------- */

    /** What ends together with the wall: its timers, and everything that waits for them */
    const createRun = ({ stage, films, rate, onFilm }) => {
        const timers = new Set();
        let hurry = null;
        let frame = 0;
        const run = {
            stage,
            isOver: false,
            films,
            onFilm,
            /** Seconds between two changes: 25 at the slowest speed, 2 at the fastest */
            pace: () => 25 - (Math.max(1, Math.min(10, Number(rate()) || 4)) - 1) * 2.555,
            wait: ms =>
                new Promise(resolve => {
                    const timer = setTimeout(() => {
                        timers.delete(timer);
                        if (!run.isOver) resolve(true);
                    }, ms);
                    timers.add(timer);
                }),
            /** The same, but not while the wall is paused, and shorter when somebody asks for more */
            async rest(seconds) {
                let isAsked = false;
                hurry = () => (isAsked = true);
                for (let left = seconds * 4; left > 0 && !isAsked;) {
                    await run.wait(250);
                    if (!isResting()) left--;
                }
                hurry = null;
            },
            next: () => hurry?.(),
            /** Not for ever: a slow server shows what there is by then */
            soon: (promise, ms) => Promise.race([promise, run.wait(ms)]),
            /** Something for every frame, until there is something else */
            frames(each, surface) {
                cancelAnimationFrame(frame);
                if (surface) run.surface = surface;
                if (!each) return;
                let last = 0;
                const tick = now => {
                    if (run.isOver || run.surface?.isLost) return;
                    frame = requestAnimationFrame(tick);
                    // After a hitch it goes on where it was
                    each(now, last ? Math.min(50, now - last) : 16);
                    last = now;
                };
                frame = requestAnimationFrame(tick);
            },
            async move(node, frames, options) {
                if (!node.animate) return;
                const moving = node.animate(frames, {
                    fill: 'both',
                    ...options,
                    ...(isStill() && { duration: 1, delay: 0 }),
                });
                await moving.finished.catch(() => {});
            },
            stop() {
                run.isOver = true;
                timers.forEach(timer => clearTimeout(timer));
                timers.clear();
                cancelAnimationFrame(frame);
                run.surface?.free();
            },
        };
        /** The films one after another, those of now also when the list changes */
        let line = [];
        run.take = () => {
            if (!line.length) line = shuffled(run.films);
            return line.pop();
        };
        /** The poster of a film, or of the next one when this one is not there */
        run.poster = async (units, read = load) => {
            for (let i = 0; i < 4; i++) {
                const film = run.take();
                const img = await read(sized(film.posterUrl, units));
                if (img) return { film, img };
                if (run.isOver) break;
            }
            return null;
        };
        return run;
    };

    /** Posters stand on a grid of 2:3, so that nothing of them is cut off */
    const gridOf = () => {
        const cols = isTall() ? 8 : 16;
        const width = window.innerWidth / cols;
        const height = width * 1.5;
        const rows = Math.max(1, Math.ceil(window.innerHeight / height - 0.05));
        return { cols, rows, width, height, top: (window.innerHeight - rows * height) / 2 };
    };
    const tileOn = (grid, { x, y, size }) => {
        const [front, back] = [el('front'), el('back')];
        const turning = el('turning', [front, back]);
        const node = el('tile', [turning]);
        Object.assign(node.style, {
            left: `${x * grid.width}px`,
            top: `${grid.top + y * grid.height}px`,
            width: `${size * grid.width + 0.5}px`,
            height: `${size * grid.height + 0.5}px`,
        });
        return { x, y, size, node, turning, front, back };
    };
    const unitsOf = size => (size === 4 ? 34 : size === 2 ? 18 : 10);
    const calmDown = node => node.getAnimations?.().forEach(one => one.cancel());

    /* ------------------------------------ The whole wall turns ------------------------------- */

    /** Large, middle and small posters next to each other, without holes */
    const mixed = grid => {
        const used = new Set();
        const at = (x, y) => y * grid.cols + x;
        const cellsOf = (x, y, size) =>
            Array.from({ length: size * size }, (_, i) => at(x + (i % size), y + ((i / size) | 0)));
        const places = [];
        const put = (x, y, size) => {
            if (x + size > grid.cols || y + size > grid.rows) return;
            const cells = cellsOf(x, y, size);
            if (cells.some(cell => used.has(cell))) return;
            cells.forEach(cell => used.add(cell));
            places.push({ x, y, size });
        };
        for (const [x, y] of isTall()
            ? [
                  [0, 1],
                  [4, 6],
              ]
            : [
                  [2, 1],
                  [10, 0],
              ])
            put(x, y, 4);
        for (let i = 0; i < 60; i++)
            put(
                2 * Math.floor((Math.random() * grid.cols) / 2),
                2 * Math.floor((Math.random() * grid.rows) / 2),
                2
            );
        for (let y = 0; y < grid.rows; y++) for (let x = 0; x < grid.cols; x++) put(x, y, 1);
        return places;
    };

    async function reveal(run) {
        const grid = gridOf();
        const tiles = mixed(grid).map(place => tileOn(grid, place));
        const shade = el('shade');
        const words = el('words');
        run.stage.append(...tiles.map(tile => tile.node), shade, words);
        const fill = async (tile, face) => {
            const found = await run.poster(unitsOf(tile.size));
            if (found) face.replaceChildren(picture(found.img.src));
        };
        let there = 0;
        const come = async tile => {
            await fill(tile, tile.front);
            if (++there > tiles.length / 6) run.ready();
            await run.move(tile.front, [{ opacity: 0 }, { opacity: 1 }], { duration: 700 });
            calmDown(tile.front);
        };
        await run.soon(Promise.all(tiles.map(come)), 9000);

        /** A film with a picture that carries a whole wall: not too bright, not too dark */
        const findBig = async () => {
            const able = shuffled(run.films.filter(film => film.backgroundUrl)).slice(0, 12);
            for (const film of able) {
                const small = await load(sized(film.backgroundUrl, 10));
                if (run.isOver) return null;
                if (!small || !isCalm(small)) continue;
                const img = await load(sized(film.backgroundUrl, isTall() ? 178 : 100));
                if (img) return { film, img };
            }
            return null;
        };
        const swapOne = async () => {
            const tile = tiles[Math.floor(Math.random() * tiles.length)];
            tile.back.removeAttribute('style');
            await fill(tile, tile.back);
            if (run.isOver) return;
            await run.move(
                tile.turning,
                [{ transform: 'rotateY(0)' }, { transform: 'rotateY(180deg)' }],
                { duration: 1150, easing: TURN }
            );
            const fresh = tile.back.firstChild;
            if (fresh) tile.front.replaceChildren(fresh);
            calmDown(tile.turning);
        };
        const turnAll = degrees =>
            Promise.all(
                tiles.map(tile =>
                    run.move(
                        tile.turning,
                        [0, 90, 180].map(step => ({
                            transform: `rotateY(${degrees + step}deg) scale(${step === 90 ? 0.94 : 1})`,
                        })),
                        {
                            duration: 1300,
                            easing: TURN,
                            delay:
                                1080 * ((tile.x + tile.size / 2) / grid.cols) +
                                420 * ((tile.y + tile.size / 2) / grid.rows),
                        }
                    )
                )
            );
        const big = async found => {
            const { film, img } = found;
            const [wide, high] = [window.innerWidth, window.innerHeight];
            const scale = Math.max(wide / img.naturalWidth, high / img.naturalHeight);
            const [w, h] = [img.naturalWidth * scale, img.naturalHeight * scale];
            const [{ palette }, logo] = await Promise.all([
                coloursOf(sized(film.backgroundUrl, 20)),
                logoOf(film.clearLogoUrl, film.title, 66),
            ]);
            if (run.isOver) return;
            paint(run.stage, palette);
            words.replaceChildren(logo || el('name', film.title), el('meta', factsOf(film)));
            for (const { x, y, back } of tiles) {
                back.replaceChildren();
                Object.assign(back.style, {
                    backgroundImage: `url("${img.src.replace(/"/g, '%22')}")`,
                    backgroundSize: `${w}px ${h}px`,
                    backgroundPosition: `${(wide - w) / 2 - x * grid.width}px ${
                        (high - h) * 0.3 - grid.top - y * grid.height
                    }px`,
                });
            }
            await turnAll(0);
            run.onFilm(film);
            run.move(shade, [{ opacity: 0 }, { opacity: 1 }], { duration: 900 });
            run.move(
                words,
                [
                    { opacity: 0, transform: 'translateY(24px)' },
                    { opacity: 1, transform: 'none' },
                ],
                { duration: 1200, easing: LAND }
            );
            // Behind the picture the wall gets other posters
            await Promise.all([
                run.rest(9),
                run.soon(Promise.all(tiles.map(tile => fill(tile, tile.front))), 20000),
            ]);
            await Promise.all(
                [shade, words].map(one =>
                    run.move(one, [{ opacity: 1 }, { opacity: 0 }], { duration: 600 })
                )
            );
            await turnAll(180);
            tiles.forEach(tile => calmDown(tile.turning));
        };

        return async () => {
            while (!run.isOver) {
                const found = findBig();
                const changes = 6;
                for (let i = 0; i < changes; i++) {
                    await run.rest((run.pace() * 2.4) / changes);
                    if (!isResting()) await swapOne();
                }
                const one = await found;
                if (one) await big(one);
                await run.wait(500);
            }
        };
    }
    const isCalm = img => {
        const data = pictures.pixels(img, 24);
        if (!data) return true;
        let light = 0;
        for (let i = 0; i < data.length; i += 4)
            light += data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11;
        light /= data.length / 4;
        return light > 28 && light < 135;
    };

    /* ------------------------------------- Films by colour ----------------------------------- */

    /** Where the colour of a poster is on the circle, how pure it is, and how light */
    const toneOf = data => {
        let [x, y, light] = [0, 0, 0];
        const count = data.length / 4;
        for (let i = 0; i < data.length; i += 4) {
            const [r, g, b] = [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255];
            const [most, least] = [Math.max(r, g, b), Math.min(r, g, b)];
            const span = most - least;
            light += (most + least) / 2;
            if (span < 0.06) continue;
            let hue = (r - g) / span + 4;
            if (most === r) hue = ((g - b) / span) % 6;
            else if (most === g) hue = (b - r) / span + 2;
            x += Math.cos((hue * Math.PI) / 3) * span * span;
            y += Math.sin((hue * Math.PI) / 3) * span * span;
        }
        return {
            hue: (Math.atan2(y, x) / (2 * Math.PI) + 1.04) % 1,
            pure: Math.hypot(x, y) / count,
            light: light / count,
        };
    };

    /** The colours of posters that were read before, so that this wall hangs at once next time */
    const rememberedTones = () => {
        const KEY = 'posterrama-poster-colours';
        const MOST = 4000;
        const tones = new Map();
        // The address of a poster is long, and has the name of the server in it
        const short = film => {
            let hash = 5381;
            for (const letter of film.posterUrl) hash = (hash * 33 + letter.charCodeAt(0)) | 0;
            return (hash >>> 0).toString(36);
        };
        try {
            for (const [id, [hue, pure, light]] of Object.entries(
                JSON.parse(localStorage.getItem(KEY) || '{}')
            ))
                tones.set(id, { hue: hue / 999, pure: pure / 999, light: light / 99 });
        } catch (_) {
            /* Nothing remembered */
        }
        return {
            of: film => tones.get(short(film)),
            add: (film, tone) => tones.set(short(film), tone),
            keep() {
                const all = [...tones].slice(-MOST).map(([id, { hue, pure, light }]) => {
                    return [id, [hue * 999, pure * 999, light * 99].map(Math.round)];
                });
                try {
                    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(all)));
                } catch (_) {
                    /* No room: read them again next time */
                }
            },
        };
    };

    async function rainbow(run) {
        const grid = gridOf();
        const total = grid.cols * grid.rows;
        const sharp = Math.min(3, window.devicePixelRatio || 1);
        const surface = window.WallSurface.create({
            layers: total * 2,
            width: Math.round(grid.width * sharp),
            height: Math.round(grid.height * sharp),
            eye: 900,
        });
        if (!surface) return null;
        run.stage.append(surface.canvas);

        const tones = rememberedTones();
        const missing = new Set();
        const known = () => run.films.filter(film => tones.of(film));
        const unknown = () =>
            run.films.filter(film => !tones.of(film) && !missing.has(film.posterUrl));
        const posterOf = film => window.WallSurface.read(sized(film.posterUrl, 16));
        const kept = new Map(); // Read for their colour, and about to hang
        const learn = async (film, isKept) => {
            const poster = await posterOf(film);
            if (!poster) return missing.add(film.posterUrl);
            tones.add(film, toneOf(pictures.pixels(poster, 12) || [0, 0, 0, 0]));
            if (isKept) kept.set(film, poster);
            else poster.close();
        };
        const tiles = [];
        for (let x = 0; x < grid.cols; x++)
            for (let y = 0; y < grid.rows; y++)
                tiles.push({
                    place: {
                        width: grid.width,
                        top: -grid.height / 2,
                        height: grid.height,
                        x: (x + 0.5) * grid.width,
                        y: grid.top + (y + 0.5) * grid.height,
                    },
                    delay: (x / grid.cols) * 2400 + y * 70,
                    since: [0, 0], // When its poster was there, on both sides
                });

        /** The purest colours of a part of the library, so that every wall is another one */
        let last = new Set();
        const choose = () => {
            const all = shuffled(known());
            const fresh = all.filter(film => !last.has(film));
            const from = fresh.length < total ? [...fresh, ...all.filter(f => last.has(f))] : fresh;
            const best = from
                .slice(0, total * 3)
                .map(film => ({ film, ...tones.of(film) }))
                .sort((a, b) => b.pure - a.pure)
                .slice(0, total);
            for (let i = 0; best.length && best.length < total; i++) best.push(best[i]);
            last = new Set(best.map(one => one.film));
            best.sort((a, b) => a.hue - b.hue);
            const places = [];
            for (let x = 0; x < grid.cols; x++) {
                const column = best.slice(x * grid.rows, (x + 1) * grid.rows);
                places.push(...column.sort((a, b) => b.light - a.light));
            }
            return places;
        };
        /** From the left to the right, a few at a time */
        const hang = (side, places) => {
            tiles.forEach(tile => (tile.since[side] = 0));
            let next = 0;
            let there = 0;
            const one = async () => {
                while (next < places.length && !run.isOver) {
                    const i = next++;
                    const { film } = places[i];
                    const poster = kept.get(film) || (await posterOf(film));
                    kept.delete(film);
                    if (!poster) continue;
                    await surface.load(i * 2 + side, poster);
                    tiles[i].since[side] = performance.now();
                    if (++there >= grid.rows) run.ready();
                }
            };
            return Promise.all(Array.from({ length: 8 }, one));
        };
        /** The wall while it turns from this side to the other, so many milliseconds on its way */
        const draw = (side, passed, now = performance.now()) =>
            surface.draw(
                tiles.flatMap(({ place, delay, since }, i) => {
                    const turned = since[1 - side]
                        ? turnedAt((passed - delay) / 1250) * Math.PI
                        : 0;
                    const isOver = turned > Math.PI / 2;
                    const shown = isOver ? 1 - side : side;
                    if (!since[shown]) return [];
                    const angle = isOver ? turned - Math.PI : turned;
                    // A poster that turns away from you catches less light
                    const light = (0.3 + 0.7 * Math.cos(angle)) * litAfter(now - since[shown]);
                    return { ...place, angle, light, layer: i * 2 + shown };
                })
            );

        // Not all of them: the wall hangs with the first that are read, and gets better by itself
        const enough = Math.min(run.films.length, Math.round(total * 1.25));
        const first = shuffled(unknown()).slice(0, Math.max(0, enough - known().length));
        const read = async () => {
            while (first.length && !run.isOver) await learn(first.pop(), true);
        };
        await run.soon(Promise.all(Array.from({ length: 10 }, read)), 6000);
        tones.keep();
        if (!known().length) return null;
        run.frames(now => {
            surface.take(8);
            draw(0, 0, now);
        }, surface);
        await run.soon(hang(0, choose()), 9000);
        kept.forEach(poster => poster.close());
        kept.clear();
        await run.wait(600);

        return async () => {
            for (let side = 0; !run.isOver; side = 1 - side) {
                run.frames(null);
                draw(side, 0);
                let isWaiting = true;
                const waited = run.rest(run.pace() * 1.6).then(() => (isWaiting = false));
                // Meanwhile it learns the colours of more films
                for (const film of shuffled(unknown())) {
                    if (!isWaiting) break;
                    await Promise.all([learn(film), run.wait(90)]);
                }
                tones.keep();
                await waited;
                run.frames(() => surface.take(4), surface);
                await run.soon(hang(1 - side, choose()), 9000);
                await new Promise(resolve => {
                    let passed = 0;
                    run.frames((now, step) => {
                        surface.keepUp(now);
                        passed = isStill() ? 1e6 : passed + step;
                        draw(side, passed, now);
                        if (passed > 2400 + grid.rows * 70 + 1300) resolve(true);
                    }, surface);
                });
            }
        };
    }
    /** A poster that has just come lights up */
    const litAfter = ms => {
        const x = Math.max(0, Math.min(1, ms / 700));
        return isStill() ? 1 : 1 - (1 - x) ** 2;
    };
    /** Slowly from its place, quickly past the middle, and gently to its new place */
    const turnedAt = part => {
        const x = 1 - (1 - Math.max(0, Math.min(1, part))) ** 1.4;
        return x * x * (3 - 2 * x);
    };

    /* -------------------------------------- The round room ----------------------------------- */

    async function round(run) {
        const tall = isTall();
        const [wide, tallness] = [window.innerWidth, window.innerHeight];
        const rows = tall ? 4 : 3;
        const high = tallness * (tall ? 0.185 : 0.262);
        const width = high / 1.5;
        const gap = high * 0.05;
        const columns = tall ? 26 : 30; // Of a whole round
        const reach = ((width + gap) * columns) / (2 * Math.PI);
        // As sharp as the largest that a poster gets, before it is lost in the dark at the side
        const size = Math.min(720, Math.round(high * (window.devicePixelRatio || 1) * 1.75));
        // Only the columns that you can see are there, and some that are about to come
        const room = 18;
        const surface = window.WallSurface.create({
            layers: room * rows,
            width: Math.round(size / 1.5),
            height: size,
            levels: 3,
            eye: reach * 1.02,
            axis: reach * 0.62,
            sides: [0.8, 0.22],
        });
        if (!surface) return null;
        run.stage.append(surface.canvas);

        const step = (2 * Math.PI) / columns;
        const foot = rows * (high + gap);
        const middle = { x: wide / 2, y: tallness * 0.46 };
        const start = tallness * ((tall ? 0 : 0.05) - 0.46);
        const slots = Array.from({ length: room }, () => ({ column: null, has: [] }));
        const slotOf = column => ((column % room) + room) % room;
        let turned = 0; // How far the room has turned, in columns
        let there = 0;
        const first = () => Math.floor(turned - room / 2) + 1;

        /** A column gets its films before it comes into sight */
        const fill = column => {
            const at = slotOf(column);
            const slot = slots[at];
            if (slot.column === column) return null;
            Object.assign(slot, { column, has: [] });
            return Promise.all(
                Array.from({ length: rows }, async (_, y) => {
                    const units = (high / tallness) * (tall ? 260 : 175);
                    const found = await run.poster(units, window.WallSurface.read);
                    if (!found || run.isOver || slot.column !== column) return;
                    await surface.load(at * rows + y, found.img);
                    if (slot.column !== column) return;
                    slot.has[y] = performance.now();
                    if (++there > rows * 3) run.ready();
                })
            );
        };
        const fillAll = () => Array.from({ length: room }, (_, i) => fill(first() + i));
        /** To begin with from the middle to both sides, a few columns at a time */
        const fillFirst = () => {
            const columns = Array.from({ length: room }, (_, i) => first() + i).sort(
                (a, b) => Math.abs(b) - Math.abs(a)
            );
            const some = async () => {
                while (columns.length && !run.isOver) await fill(columns.pop());
            };
            return Promise.all([some(), some(), some()]);
        };
        const draw = now => {
            const posters = [];
            for (let i = 0; i < room; i++) {
                const column = first() + i;
                const at = slotOf(column);
                const angle = (column - turned) * step;
                if (slots[at].column !== column || Math.cos(angle) < -0.1) continue;
                for (let y = 0; y < rows; y++) {
                    if (!slots[at].has[y]) continue;
                    const one = { width, height: high, reach, ...middle, angle: -angle };
                    one.layer = at * rows + y;
                    one.light = litAfter(now - slots[at].has[y]);
                    posters.push({ ...one, top: start + y * (high + gap) });
                    // The floor shines: the lowest row stands in it on its head
                    if (y === rows - 1)
                        posters.push({
                            ...one,
                            top: start + foot - gap * 0.4,
                            light: 0.36 * one.light,
                            mirror: high * 0.95,
                        });
                }
            }
            surface.draw(posters);
        };
        run.frames(now => {
            surface.take(4);
            draw(now);
        }, surface);
        await run.soon(fillFirst(), 8000);
        await run.wait(700);

        return async () => {
            let speed = 1;
            let hurried = 0;
            run.next = () => (hurried = 1500);
            const seconds = () => 60 + run.pace() * 10; // For one round
            await new Promise(() => {
                run.frames((now, passed) => {
                    if (isResting() || isStill()) return;
                    surface.keepUp(now);
                    surface.take(1);
                    // Somebody wants to see more: it turns on for a moment, without a jerk
                    hurried = Math.max(0, hurried - passed);
                    speed += ((hurried ? 14 : 1) - speed) * Math.min(1, passed / 400);
                    turned += (passed / 1000 / seconds()) * columns * speed;
                    fillAll();
                    draw(now);
                }, surface);
            });
        };
    }

    const DESIGNS = { reveal, rainbow, round };

    window.WallDesigns = {
        NAMES,
        _run: null,

        /** Something else right away (remote control) */
        next() {
            this._run?.next();
        },
        /** Another list, from the next change on */
        updateMedia(queue) {
            const films = filmsOf(queue);
            if (this._run && films.length) this._run.films = films;
        },
        stop() {
            this._run?.stop();
            this._run = null;
        },
        /**
         * @param {{container: HTMLElement, name: string, mediaQueue: any[],
         *   rate: () => number, onReady: () => void, onFilm: (film: any) => void}} params
         * @returns {boolean} False when there is nothing to hang
         */
        initialize(wishes) {
            const { container, name, mediaQueue, rate, onReady, onFilm } = wishes;
            this.stop();
            const films = filmsOf(mediaQueue);
            if (!container || !DESIGNS[name] || !films.length) return false;
            if (['rainbow', 'round'].includes(name) && !window.WallSurface?.isAble()) {
                console.warn('[Wallart] This screen cannot draw that wall, using equal posters');
                return false;
            }
            container.replaceChildren();
            container.className = 'wall-room';
            container.removeAttribute('style');
            const stage = el(`wall-design wall-${name}`);
            container.append(stage);
            const run = createRun({ stage, films, rate, onFilm });
            this._run = run;
            const fonts = document.fonts?.load
                ? Promise.all(
                      ["20px 'League Gothic'", "500 20px 'Archivo'"].map(font =>
                          document.fonts.load(font)
                      )
                  ).catch(() => {})
                : null;
            let isReady = false;
            /** There is something to see. A design says so before it is complete. */
            run.ready = () => {
                if (isReady || run.isOver) return;
                isReady = true;
                stage.classList.add('is-in');
                onReady();
            };
            (async () => {
                await run.soon(Promise.resolve(fonts), 3000);
                const go = await DESIGNS[name](run);
                if (run.isOver) return;
                // A browser takes the graphics chip away now and then, for example after sleep
                run.surface?.canvas.addEventListener('webglcontextlost', () => {
                    if (!run.isOver) setTimeout(() => run.isOver || this.initialize(wishes), 1500);
                });
                run.ready();
                await run.wait(900);
                await go?.();
            })().catch(error => console.warn('[Wallart] The design stopped:', error));
            return true;
        },
    };
})();
