/**
 * The cards of the wall: one director, genre, actor, collection or artist at a time, over the whole
 * screen. film-cards.js and artist-cards.js decide what is on them, this how they look and move.
 *
 * Four looks: "showcase" (one film in the light, the others wait below), "portrait" (the maker is the
 * picture), "gallery" (framed posters on a lit wall) and "cover" (one large in its own light).
 *
 * The colours come from the pictures. Everything that costs time (colours, soft light, two tones) is
 * made once, before a card is shown: what moves is only opacity and place, so that a television can
 * follow.
 */
(function () {
    'use strict';

    const isTall = () => window.innerHeight > window.innerWidth;
    /** A hundredth of the short side of the screen: the unit of every size here and in cards.css */
    const unit = () => Math.min(window.innerWidth, window.innerHeight) / 100;
    const sized = (url, units) =>
        window.PosterramaCore?.sizedImage
            ? window.PosterramaCore.sizedImage(url, units * unit())
            : url;
    const isResting = () => window.__posterramaPaused || window.__posterramaPoweredOff;

    const loadPlain = url =>
        new Promise(resolve => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => resolve(false);
            img.src = url;
        });
    /** The picture, or false. Without it the server sends a replacement, which core.js rejects. */
    const load = async url =>
        url ? (window.PosterramaCore?.loadImage || loadPlain)(url) : Promise.resolve(false);

    const el = (className, content, tag = 'div') => {
        const one = document.createElement(tag);
        if (className) one.className = className;
        if (Array.isArray(content)) one.append(...content.filter(Boolean));
        else if (content) one.textContent = content;
        return one;
    };
    const picture = (url, alt = '') => {
        const img = document.createElement('img');
        img.alt = alt;
        img.decoding = 'async';
        if (url) img.src = url;
        return img;
    };
    const canvas = (width, height) => {
        const one = document.createElement('canvas');
        one.width = Math.max(1, Math.round(width));
        one.height = Math.max(1, Math.round(height));
        return one;
    };
    const penOf = one => {
        try {
            return one.getContext('2d', { willReadFrequently: true });
        } catch (_) {
            return null;
        }
    };

    /* ------------------------------------ Colours of a picture ------------------------------- */

    const toHsl = (r, g, b) => {
        const max = Math.max(r, g, b) / 255;
        const min = Math.min(r, g, b) / 255;
        const light = (max + min) / 2;
        const span = max - min;
        if (!span) return [0, 0, light];
        const [x, y, z] = [r / 255, g / 255, b / 255];
        let hue = (x - y) / span + 4;
        if (max === x) hue = ((y - z) / span + 6) % 6;
        else if (max === y) hue = (z - x) / span + 2;
        return [hue * 60, span / (1 - Math.abs(2 * light - 1)), light];
    };
    const toRgb = (hue, strength, light) =>
        [0, 8, 4].map(n => {
            const k = (n + hue / 30) % 12;
            const reach = strength * Math.min(light, 1 - light);
            return Math.round(255 * (light - reach * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
        });

    /** The colours of a card with this hue: null for a grey picture */
    const paletteOf = hue => {
        const isGrey = hue === null;
        const tint = (strength, light) => toRgb(hue || 0, isGrey ? 0.05 : strength, light);
        return {
            dark: tint(0.42, 0.062),
            mid: tint(0.46, 0.2),
            wall: tint(0.2, 0.17),
            light: tint(0.82, 0.78),
            half: tint(0.5, 0.46),
            high: tint(0.5, 0.95),
        };
    };

    /** Pixels of a picture, made small. Null when the browser does not let us look. */
    const pixels = (img, size) => {
        const small = canvas(size, size);
        const pen = penOf(small);
        if (!pen || !img) return null;
        try {
            pen.drawImage(img, 0, 0, size, size);
            return pen.getImageData(0, 0, size, size).data;
        } catch (_) {
            return null;
        }
    };

    /** The colour that a picture is remembered by: of everything that is coloured, the most */
    const hueOf = data => {
        if (!data) return null;
        const parts = new Array(24).fill(0);
        for (let i = 0; i < data.length; i += 4) {
            const [hue, strength, light] = toHsl(data[i], data[i + 1], data[i + 2]);
            const weight = strength * (1 - Math.abs(2 * light - 1));
            if (weight >= 0.06) parts[Math.floor(hue / 15) % 24] += weight * weight;
        }
        const sums = parts.map((own, i) => own + (parts[(i + 1) % 24] + parts[(i + 23) % 24]) / 2);
        const most = Math.max(...sums);
        return most < 6 ? null : sums.indexOf(most) * 15 + 7.5;
    };

    const paint = (card, palette) => {
        for (const name of ['dark', 'mid', 'wall', 'light'])
            card.style.setProperty(`--${name}`, palette[name].join(' '));
    };

    /** The soft light of a picture. Small, so that the browser smears it out by itself. */
    const airOf = img => {
        const data = pixels(img, 10);
        const small = canvas(10, 10);
        const large = canvas(64, 64);
        large.className = 'air';
        const [from, to] = [penOf(small), penOf(large)];
        if (!data || !from || !to) return large;
        const out = from.createImageData(10, 10);
        for (let i = 0; i < data.length; i += 4) {
            const [hue, strength, light] = toHsl(data[i], data[i + 1], data[i + 2]);
            const rgb = toRgb(hue, Math.min(0.85, strength * 1.3), Math.min(0.46, light * 0.7));
            out.data.set([...rgb, 255], i);
        }
        from.putImageData(out, 0, 0);
        to.imageSmoothingEnabled = true;
        to.imageSmoothingQuality = 'high';
        to.drawImage(small, 1, 1, 8, 8, 0, 0, 64, 64);
        return large;
    };

    const breath = () => new Promise(resolve => setTimeout(resolve, 0));

    /**
     * A photo in the tones of the card, that melts into it at one side. In pieces, so that whatever
     * moves at that moment goes on.
     */
    const twoTones = async (img, palette, width, height) => {
        const ratio = Math.min(2, window.devicePixelRatio || 1);
        const out = canvas(width * ratio, height * ratio);
        const pen = penOf(out);
        const { naturalWidth: wide, naturalHeight: high } = img;
        if (!pen || !wide || !high) return null;
        const scale = Math.max(out.width / wide, out.height / high);
        const [w, h] = [wide * scale, high * scale];
        pen.imageSmoothingQuality = 'high';
        pen.drawImage(img, (out.width - w) / 2, (out.height - h) * (isTall() ? 0.06 : 0.18), w, h);
        const { dark, half, high: top } = palette;
        const tones = Array.from({ length: 256 }, (_, i) => {
            const line = Math.max(0, Math.min(1, (i / 255 - 0.04) * 1.12));
            const at = line * line * (3 - 2 * line) * 0.55 + line * 0.45;
            const [a, b, t] = at < 0.5 ? [dark, half, at * 2] : [half, top, at * 2 - 1];
            return a.map((from, n) => from + (b[n] - from) * t);
        });
        const rows = 120;
        for (let y = 0; y < out.height; y += rows) {
            const part = pen.getImageData(0, y, out.width, Math.min(rows, out.height - y));
            const { data } = part;
            for (let i = 0; i < data.length; i += 4) {
                const grey = (data[i] * 77 + data[i + 1] * 151 + data[i + 2] * 28) >> 8;
                const tone = tones[grey];
                data[i] = tone[0];
                data[i + 1] = tone[1];
                data[i + 2] = tone[2];
            }
            pen.putImageData(part, 0, y);
            await breath();
        }
        const edge = isTall()
            ? pen.createLinearGradient(0, out.height, 0, out.height * 0.42)
            : pen.createLinearGradient(0, 0, out.width * 0.62, 0);
        const soft = [
            [0, 0],
            [0.12, 0.03],
            [0.3, 0.17],
            [0.5, 0.45],
            [0.7, 0.76],
            [0.88, 0.95],
            [1, 1],
        ];
        for (const [at, seen] of soft) edge.addColorStop(at, `rgba(0, 0, 0, ${seen})`);
        pen.globalCompositeOperation = 'destination-in';
        pen.fillStyle = edge;
        pen.fillRect(0, 0, out.width, out.height);
        return out;
    };

    /** Whether the letters of a logo are too dark for a dark card */
    const isDarkLogo = img => {
        const data = pixels(img, 32);
        if (!data) return false;
        let [seen, bright] = [0, 0];
        for (let i = 0; i < data.length; i += 4) {
            if (data[i + 3] < 128) continue;
            seen++;
            if (Math.max(data[i], data[i + 1], data[i + 2]) > 95) bright++;
        }
        return seen > 0 && bright < seen * 0.12;
    };

    /* ------------------------------------------- Letters ------------------------------------- */

    let ruler;
    const NAME = "800 100px 'Archivo'";
    const POSTER_NAME = "400 100px 'League Gothic'";
    /** How large the letters can be, in units, for the longest of these lines */
    const fit = (lines, font, room, most) => {
        ruler = ruler || penOf(canvas(1, 1));
        if (ruler) ruler.font = font;
        const widths = lines.map(line =>
            ruler ? ruler.measureText(line).width : line.length * (font === NAME ? 58 : 40)
        );
        return Math.min(most, (room / Math.max(1, ...widths)) * 97);
    };
    /** A name in two lines that are about as long */
    const halves = name => {
        const words = name.split(/\s+/);
        const cuts = words.slice(1).map((_, i) => {
            const [a, b] = [words.slice(0, i + 1).join(' '), words.slice(i + 1).join(' ')];
            return { lines: [a, b], uneven: Math.abs(a.length - b.length) };
        });
        return cuts.length ? cuts.sort((a, b) => a.uneven - b.uneven)[0].lines : [name];
    };
    const setLines = (name, lines, size) => {
        name.replaceChildren(...lines.map(line => el('', line, 'span')));
        name.style.setProperty('--fit', size.toFixed(2));
    };
    const DOT = '  ·  ';
    const inLine = parts => parts.filter(Boolean).join(DOT);
    const rise = (one, order = 0) => {
        one.classList.add('rise');
        one.style.setProperty('--i', String(order));
        return one;
    };

    /* ------------------------------------------- Looks --------------------------------------- */

    /** Puts something over what was there. The one below stays until the new one covers it. */
    const swap = (place, fresh, wait, later) => {
        const before = [...place.children];
        place.append(fresh);
        void fresh.offsetWidth; // Without this it is there at once
        fresh.classList.add('on');
        before.forEach(one => one.classList.remove('on'));
        later(() => before.forEach(one => one.remove()), wait);
    };

    /**
     * A row of pictures, of which one can be in the light. With more films than places, others come
     * when it is their turn. Those that stay keep their place, and no film is there twice.
     */
    const rowOf = (group, places, size, later, caption) => {
        const { films } = group;
        const count = Math.min(places, films.length);
        const shown = films.slice(0, count);
        const say = (tile, film) => {
            tile.dataset.poster = film.poster;
            const text = tile.querySelector('figcaption');
            if (text) text.textContent = String(film.year || '');
        };
        const tiles = shown.map((film, i) => {
            const frame = el('frame', [picture(sized(film.poster, size), film.title)]);
            frame.firstChild.classList.add('on');
            const tile = el('tile', [frame, caption && el('', ' ', 'figcaption')], 'figure');
            say(tile, film);
            return rise(tile, i + 3);
        });
        let turn = 0;
        const bring = async wanted => {
            const mine = ++turn;
            const coming = wanted.filter(film => !shown.includes(film));
            const free = shown.map((_, i) => i).filter(i => !wanted.includes(shown[i]));
            const urls = coming.map(film => sized(film.poster, size));
            const loaded = await Promise.all(urls.map(load));
            if (mine !== turn) return;
            coming.forEach((film, i) => {
                if (!loaded[i]) return;
                const place = free.shift();
                shown[place] = film;
                later(() => {
                    say(tiles[place], film);
                    swap(tiles[place].firstChild, picture(urls[i], film.title), 1200, later);
                }, i * 140);
            });
        };
        let start = 0;
        return {
            row: el('row', tiles),
            count,
            /** Puts this film in the light */
            async show(at) {
                const film = films[at];
                if (!shown.includes(film)) {
                    const first = Math.min(Math.floor(at / count) * count, films.length - count);
                    await bring(films.slice(first, first + count));
                }
                tiles.forEach((tile, i) => tile.classList.toggle('on', shown[i] === film));
            },
            /** Shows the ones after these */
            async turn() {
                const from = (start + count) % films.length;
                await bring(shown.map((_, i) => films[(from + i) % films.length]));
                start = from;
            },
        };
    };

    const LOOKS = {
        showcase(card, group, { later, square }) {
            const { films } = group;
            const places = isTall() ? 4 : square ? 7 : 8;
            const tiles = rowOf(group, places, 20, later);
            const scenes = el('scenes');
            const words = el('nows');
            const name = rise(el('name'), 1);
            const photo =
                group.photo && !square && rise(picture(sized(group.photo, 24), group.name));
            if (photo) photo.onerror = () => photo.remove();
            const about = [
                rise(el('kind', group.label)),
                name,
                rise(el('small', inLine([group.count, ...group.genres.slice(0, 3)])), 2),
            ];
            card.append(scenes, el('shade'), el('who', [photo, el('', about)]), words, tiles.row);
            const back = film => sized(film.back, isTall() ? 178 : window.innerWidth / unit());
            let shown = '';
            return {
                back: films[0].back,
                main: () => [back(films[0]), films[0].logo && sized(films[0].logo, 46)],
                letters() {
                    const lines = isTall() ? halves(group.name) : [group.name];
                    const [room, most] = isTall() ? [square ? 88 : 64, 9.5] : [92, 9];
                    setLines(name, lines, fit(lines, NAME, room, most));
                },
                async show(at) {
                    const film = films[at];
                    const [scene, logo] = await Promise.all([
                        film.back === shown ? true : load(back(film)),
                        load(film.logo && sized(film.logo, 46)),
                    ]);
                    if (!scene && shown) return false;
                    if (film.back !== shown) {
                        const one = el('scene', [picture(back(film))]);
                        swap(scenes, one, 1900, later);
                        shown = film.back;
                    }
                    const title = logo
                        ? picture(sized(film.logo, 46), film.title)
                        : el('title', film.title);
                    if (logo) title.classList.toggle('is-dark', isDarkLogo(logo));
                    swap(words, el('now', [title, el('line', film.line)]), 1000, later);
                    tiles.show(at);
                    return true;
                },
            };
        },

        portrait(card, group, { later }) {
            const { films } = group;
            const tiles = rowOf(group, isTall() ? 4 : 6, 20, later, true);
            const panel = el('panel');
            const name = rise(el('name'), 1);
            const kind = rise(el('kind', inLine([group.label, group.count])));
            card.append(el('glow'), panel, el('words', [kind, name]), tiles.row);
            const [width, height] = isTall()
                ? [window.innerWidth, window.innerHeight * 0.64]
                : [window.innerWidth * 0.52, window.innerHeight];
            const photo = () => sized(group.photo, isTall() ? 100 : 95);
            const still = () => sized(films[0].back, isTall() ? 178 : 140);
            return {
                back: films[0].back,
                main: () => [group.photo ? photo() : still()],
                async pictures(palette) {
                    const img = (group.photo && (await load(photo()))) || (await load(still()));
                    if (!img) return;
                    let toned = null;
                    try {
                        toned = await twoTones(img, palette, width, height);
                    } catch (_) {
                        /* A picture of another server: as it is */
                    }
                    panel.replaceChildren(toned || picture(img.src));
                },
                letters() {
                    const lines = halves(group.name).map(line => line.toUpperCase());
                    const [room, most] = isTall() ? [88, 25] : [98, 27.5];
                    setLines(name, lines, fit(lines, POSTER_NAME, room, most));
                },
                turn: films.length > tiles.count ? () => tiles.turn() : null,
            };
        },

        gallery(card, group, { square }) {
            const films = group.films.slice(0, 12);
            const [tile, gap] = [square ? (isTall() ? 62 : 47) : isTall() ? 66 : 36, 8];
            const wide = window.innerWidth / unit();
            const loop = films.length * (tile + gap);
            const passes = loop >= wide + tile;
            const make = (film, i) => {
                const text = el('', film.title, 'figcaption');
                text.append(el('', String(film.year || ''), 'i'));
                const img = picture(sized(film.poster, tile), film.title);
                img.className = 'on';
                const parts = [el('beam'), el('lamp'), el('frame', [img]), text];
                const one = el('piece', parts, 'figure');
                return passes ? one : rise(one, i + 2);
            };
            // One before the first and enough behind the last, so that the end is the beginning
            const list = passes
                ? Array.from(
                      { length: films.length + Math.ceil(wide / (tile + gap)) + 1 },
                      (_, i) => films[(i + films.length - 1) % films.length]
                  )
                : films;
            const strip = el(passes ? 'strip' : 'strip is-still', list.map(make));
            for (const [key, value] of [
                ['--tile', tile],
                ['--gap', gap],
                ['--loop', loop],
                ['--time', `${(loop / 2.6).toFixed(1)}s`],
            ])
                card.style.setProperty(key, String(value));
            const name = rise(el('name'), 1);
            const words = el('words', [
                el('', [rise(el('kind', group.label)), name]),
                rise(el('small', group.count), 2),
            ]);
            card.append(el('paint'), el('floor'), el('edges'), strip, words);
            return {
                back: films[0].back,
                main: () => films.slice(0, 5).map(film => sized(film.poster, tile)),
                letters() {
                    const [room, most] = isTall() ? [86, 12] : [120, 9.5];
                    setLines(name, [group.name], fit([group.name], NAME, room, most));
                },
            };
        },

        cover(card, group, { later, square }) {
            const { films } = group;
            const ratio = square ? 1 : 2 / 3;
            const high = square ? 62 : isTall() ? 92 : 80;
            const left = square ? 9 + high * 1.44 + 7 : 9 + high * ratio + 8;
            const places = square ? (isTall() ? 5 : 4) : 6;
            const tiles = rowOf(group, places, 14, later);
            const [airs, big, words] = [el('airs'), el('big'), el('nows')];
            const name = rise(el('name'), 1);
            const kind = rise(el('kind', inLine([group.label, group.count])));
            card.append(airs, el('dim'), big, el('words', [kind, name]), words, tiles.row);
            for (const [key, value] of [
                ['--high', high],
                ['--ratio', ratio],
                ['--left', left],
            ])
                card.style.setProperty(key, value.toFixed(3));
            const poster = film => sized(film.poster, high * ratio);
            return {
                back: films[0].poster,
                main: () => [poster(films[0])],
                letters() {
                    const room = isTall() ? 84 : window.innerWidth / unit() - left - 7;
                    const [one, two] = [[group.name], halves(group.name)];
                    const [a, b] = [one, two].map(lines => fit(lines, NAME, room, 12));
                    const isTwo = b > a * 1.25;
                    setLines(name, isTwo ? two : one, isTwo ? b : a);
                },
                async show(at) {
                    const film = films[at];
                    const img = await load(poster(film));
                    if (!img && big.children.length) return false;
                    const label = square && picture(sized(film.poster, 20));
                    const disc = square && el('disc', [el('grooves', [label]), el('shine')]);
                    swap(airs, airOf(img), 1900, later);
                    const one = el('one', [disc, picture(poster(film), film.title)]);
                    swap(big, one, 1000, later);
                    const text = [el('title', film.title), el('line', film.line)];
                    swap(words, el('now', text), 1000, later);
                    tiles.show(at);
                    return true;
                },
            };
        },
    };

    /** The looks there were before these */
    const BEFORE = { classic: 'portrait', cinema: 'showcase' };

    /** A copy of the group with only what can be shown, the newest first */
    const ready = (group, from) => {
        const seen = new Set();
        const films = group.films
            .filter(film => {
                const key = film.poster && `${String(film.title).toLowerCase()}|${film.year || ''}`;
                return key && !seen.has(key) && seen.add(key);
            })
            .sort((a, b) => (b.year || 0) - (a.year || 0))
            .map(film => ({ ...film, back: film.back || film.poster }));
        const at = from % Math.max(1, films.length);
        return { ...group, films: [...films.slice(at), ...films.slice(0, at)] };
    };

    window.PosterCards = {
        looks: Object.keys(LOOKS),
        lookOf: look => (LOOKS[look] ? look : BEFORE[look] || 'showcase'),

        /**
         * Shows the groups one after another
         * @param {object} what
         * @param {HTMLElement} what.container
         * @param {string} what.className - Of every card
         * @param {string} what.look
         * @param {boolean} [what.square] - Album covers
         * @param {any[]} what.groups
         * @param {(group: any) => {name: string, label: string, count: string, photo?: string,
         *   genres: string[], films: {title: string, year?: number, line: string, poster: string,
         *   back?: string, logo?: string}[]}} what.contentOf
         * @param {number} what.cardSeconds - How long a card stays
         * @param {number} what.turnSeconds - How long one film is in the light
         */
        run({ container, className, look, square, groups, contentOf, cardSeconds, turnSeconds }) {
            const timers = new Set();
            let isOver = false;
            const later = (what, ms) => {
                if (isOver) return null;
                const timer = setTimeout(() => {
                    timers.delete(timer);
                    what();
                }, ms);
                timers.add(timer);
                return timer;
            };
            const every = (what, seconds) => {
                const timer = setInterval(() => isResting() || what(), seconds * 1000);
                timers.add(timer);
                return timer;
            };
            const drop = timer => {
                clearInterval(timer);
                timers.delete(timer);
            };
            const kind = this.lookOf(look);
            const from = new Map(); // Where a group goes on when it comes back
            let list = groups;
            let at = 0;
            let [cardTimer, turnTimer, current, next] = [null, null, null, null];

            container.replaceChildren();
            container.style.cssText = [
                'display:block',
                'background:#000',
                'width:100vw',
                'height:100vh',
                'position:fixed',
                'top:0',
                'left:0',
                'overflow:hidden',
                'box-sizing:border-box',
                'z-index:1000',
                'padding:0',
            ]
                .map(rule => `${rule} !important`)
                .join(';');

            /** Makes a card. Its pictures are fetched meanwhile, and it is not shown yet. */
            const make = index => {
                const own = list[index];
                const group = ready(contentOf(own), from.get(own.name) || 0);
                if (!group.films.length) return null;
                const card = el(
                    `poster-card look-${kind} ${square ? 'is-square ' : ''}${className}`
                );
                paint(card, paletteOf(null));
                const one = LOOKS[kind](card, group, { later, square });
                one.letters();
                const prepare = async () => {
                    const fonts = document.fonts?.load
                        ? Promise.all(
                              [NAME, POSTER_NAME].map(font => document.fonts.load(font))
                          ).then(
                              () => one.letters(),
                              () => {}
                          )
                        : null;
                    const main = Promise.all(one.main().map(load));
                    const palette = paletteOf(hueOf(pixels(await load(sized(one.back, 20)), 40)));
                    paint(card, palette);
                    await one.pictures?.(palette);
                    if (one.show) await one.show(0);
                    await fonts;
                    return (await main).some(Boolean);
                };
                return { card, one, group, own, isReady: prepare() };
            };

            const soon = (promise, ms) =>
                Promise.race([promise, new Promise(resolve => later(() => resolve(null), ms))]);

            const show = made => {
                drop(turnTimer);
                const before = [...container.children];
                before.forEach(card => card.classList.remove(className));
                current = made;
                container.append(made.card);
                // Not empty, and not for ever: a slow server shows what there is by then
                soon(made.isReady, 6000).then(() => {
                    if (isOver || current !== made) return;
                    void made.card.offsetWidth;
                    made.card.classList.add('in');
                    later(() => before.forEach(card => card.remove()), 1500);
                });
                const { one, group, own } = made;
                let film = 0;
                const step = async () => {
                    const following = (film + 1) % group.films.length;
                    if ((await one.show(following)) === false) return;
                    film = following;
                    from.set(own.name, (from.get(own.name) || 0) + 1);
                };
                if (one.turn) turnTimer = every(one.turn, turnSeconds);
                else if (one.show && group.films.length > 1) turnTimer = every(step, turnSeconds);
                // The next card is made while this one hangs there
                next = null;
                later(() => {
                    if (current === made && list.length > 1) next = { list, made: make(after()) };
                }, 4000);
            };
            const after = () => (at + 1) % list.length;
            /** @returns {ReturnType<typeof make>} The next card, made already or now */
            const take = () => {
                const made = next && next.list === list ? next.made : make(after());
                next = null;
                at = after();
                return made;
            };

            const startCards = () => {
                drop(cardTimer);
                if (list.length < 2 && at >= 0) return;
                cardTimer = every(async () => {
                    const [timer, own] = [cardTimer, list];
                    const made = take();
                    // The old card stays while there are no pictures for a new one
                    if (!made || !(await made.isReady)) return;
                    if (isOver || timer !== cardTimer || own !== list || isResting()) return;
                    show(made);
                }, cardSeconds);
            };

            const first = make(0);
            if (first) show(first);
            startCards();

            return {
                next() {
                    const made = take();
                    if (made) show(made);
                    startCards();
                },
                /** Other groups, from the next card on */
                update(groupsNow) {
                    list = groupsNow;
                    at = -1;
                    startCards();
                },
                stop() {
                    isOver = true;
                    timers.forEach(timer => clearInterval(timer));
                    timers.clear();
                },
            };
        },
    };
})();
