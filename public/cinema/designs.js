/**
 * The designs of cinema: complete compositions, instead of a poster with a text above and below it.
 *
 * "lightbox" (a lit poster case), "premiere" (a large poster in its own soft light), "scene" (a
 * picture of the film with its logo), "museum" (framed under a lamp, with a brass plate) and "door"
 * (the sign at the door of a home cinema, which says what is going on inside).
 *
 * cinema-display.js decides what is shown and which words come with it. In a lit case and in a
 * frame the posters change (changes.js) while the case hangs still; in the two others that is the
 * whole picture, and the words wait until it is over.
 */
(function () {
    'use strict';

    const { isTall, sized, load, el, picture, canvas, penOf, paint, airOf, coloursOf, logoOf } =
        window.PosterramaPictures;

    const FADES = 1100;
    const QUIET = 450; // In which the words leave, before the picture behind them changes
    /** The dark below and above a picture of the film: from where to where, and how much (.shade) */
    const SHADES = [
        [
            [0, 1, 0, 0],
            [
                [0, 1],
                [0.17, 0.95],
                [0.32, 0.62],
                [0.48, 0.18],
                [0.6, 0],
            ],
        ],
        [
            [0, 0, 0, 1],
            [
                [0, 0.92],
                [0.09, 0.78],
                [0.19, 0.3],
                [0.3, 0],
            ],
        ],
    ];
    const inLine = parts => parts.filter(Boolean).join('  ·  ');

    /* ------------------------------------ What there is to tell ------------------------------ */

    const lengthOf = minutes => {
        const all = Math.round(Number(minutes) || 0);
        if (all <= 0) return '';
        return all < 60
            ? `${all} min`
            : `${Math.floor(all / 60)}h ${String(all % 60).padStart(2, '0')}`;
    };
    const factsOf = film => {
        const rating = Number(film.rating);
        const certificate = String(film.contentRating || film.certification || '');
        const quality = String(film.resolution || film.qualityLabel || '');
        const is4K = /2160|4k/i.test(quality);
        return {
            time: lengthOf(film.runtime),
            rating: rating > 0 && rating <= 10 ? rating.toFixed(1) : '',
            certificate: certificate.length < 10 ? certificate : '',
            picture: film.hasDolbyVision ? 'Dolby Vision' : film.hasHDR ? 'HDR' : '',
            quality: is4K ? '4K' : /1080/.test(quality) ? 'HD' : '',
            sound:
                /atmos/i.test(film.audioCodec || '') || !film.audioChannels
                    ? film.audioCodec || ''
                    : String(film.audioChannels),
            genres: (film.genres || []).slice(0, 2),
        };
    };
    const fact = (value, label) => value && el('fact', [el('value', value), el('label', label)]);
    /** The cover of an album, also of one that plays, and a wide picture have to stay whole */
    const isCover = film => !!film.isWhole || film.type === 'music';
    /** Four at most, the most telling first: a row that fits on every screen */
    const plateOf = (facts, withGenre = true) =>
        el(
            'plate',
            [
                fact(facts.time, 'Running time'),
                fact(facts.rating, 'Rating'),
                fact(facts.certificate, 'Certificate'),
                fact(facts.sound, 'Sound') || fact(facts.quality || facts.picture, 'Picture'),
                withGenre && fact(facts.genres[0], 'Genre'),
            ]
                .filter(Boolean)
                .slice(0, 4)
        );
    /** Letters that become smaller as the text grows longer, so that it stays within its lines */
    const sizeFor = (text, most, room) => Math.min(most, most * Math.sqrt(room / text.length));

    /* ----------------------------------------- The designs ------------------------------------ */

    /** What is behind a poster case or a frame, in the colours of the poster */
    const roomOf = (parts, palette) => {
        const room = el('room', parts);
        paint(room, palette);
        return room;
    };
    const signOf = (words, size = 1) => {
        const sign = el('sign', words);
        sign.dataset.size = size;
        const fit = words && sizeFor(words, isTall() ? 6.4 : 11, 15) * size;
        if (fit) sign.style.setProperty('--fit', fit.toFixed(2));
        return sign;
    };

    const DESIGNS = {
        lightbox: {
            hangs: true,
            units: () => (isTall() ? 84 : 54),
            frame: () => [el('case', [el('place'), el('glass')])],
            room: ({ img, palette }) => roomOf([img && airOf(img), el('edge')], palette),
            sign: signOf,
            words: ({ film }) => [plateOf(factsOf(film))],
        },

        museum: {
            hangs: true,
            units: () => (isTall() ? 60 : 38),
            frame: () => [
                el('lamp'),
                el('case', [el('mat', [el('place')]), el('glass')]),
                el('floor'),
            ],
            room: ({ palette }) => roomOf([el('beam')], palette),
            words: ({ film, words }) => {
                // Under a name that ends with its year, the year is not needed again
                const name = film.title.replace(` (${film.year})`, '');
                const title = el('title', name);
                title.style.setProperty('--fit', sizeFor(name, 3.7, 26).toFixed(2));
                return [
                    el('brass', [
                        el('when', words || ''),
                        title,
                        el(
                            'small',
                            inLine([film.artist || (film.director || '').split(', ')[0], film.year])
                        ),
                    ]),
                ];
            },
        },

        premiere: {
            units: () => (isTall() ? 100 : 58),
            async make({ film, palette, words, img }) {
                const facts = factsOf(film);
                // Without any picture there is no empty frame, and the words say which film it is
                const isBare = !img && !film.motionUrl;
                const line = (!isBare && film.type !== 'music' && film.tagline) || film.title;
                const tag = el('tag', line);
                tag.style.setProperty(
                    '--fit',
                    (isTall() ? sizeFor(line, 6.6, 50) : sizeFor(line, 11, 42)).toFixed(2)
                );
                const director = (film.director || '').split(', ')[0];
                const card = [
                    glowOf(palette),
                    !film.motionUrl && !isBare && el('melt', '', 'canvas'),
                    el(isBare ? 'words is-bare' : 'words', [
                        el('kind', words || ''),
                        tag,
                        el(
                            'meta',
                            inLine([
                                film.type === 'music' && film.artist,
                                film.year,
                                ...facts.genres,
                                director && `Directed by ${director}`,
                            ])
                        ),
                        plateOf(facts, false),
                    ]),
                ];
                return { card, palette, place: film.motionUrl ? 1 : 0 };
            },
        },

        scene: {
            async make({ film, words, ends }) {
                const wide = film.backgroundUrl;
                if (!wide) return null;
                const [{ img, palette }, logo] = await Promise.all([
                    coloursOf(sized(wide, isTall() ? 178 : 178)),
                    logoOf(film.clearLogoUrl || film.clearlogo, film.title, 70),
                ]);
                if (!img) return null;
                const facts = factsOf(film);
                const name = el('name', film.title);
                name.style.setProperty('--fit', sizeFor(film.title, 14, 16).toFixed(2));
                const cast = (film.cast || []).slice(0, 4).map(one => one?.name || one);
                const strong = [facts.quality, facts.picture, facts.sound].filter(Boolean);
                const stars = facts.rating && `★ ${facts.rating}`;
                const artist = film.type === 'music' && film.artist;
                const about = [artist, film.year, facts.time, facts.certificate, ...facts.genres];
                // A line for the stars alone would look lost
                (strong.length ? strong : about).push(stars);
                const still = picture(img.src, '');
                still.className = 'still';
                const card = [
                    still,
                    el('shade'),
                    el('top', [el('kind', words || ''), el('hour', ends || '')]),
                    el('words', [
                        logo || name,
                        cast.length > 0 &&
                            el(
                                'cast',
                                cast.map(one => el('', one, 'span'))
                            ),
                        el('meta', inLine(about)),
                        strong.length > 0 && el('meta strong', inLine(strong)),
                    ]),
                ];
                return { card, palette };
            },
        },

        door: {
            async make({ film }) {
                const url = film.backgroundUrl || film.posterUrl;
                const [{ img, palette }, logo] = await Promise.all([
                    coloursOf(url && sized(url, 178)),
                    logoOf(film.clearLogoUrl || film.clearlogo, film.title, 60),
                ]);
                const facts = factsOf(film);
                const name = el('name', film.title);
                name.style.setProperty(
                    '--fit',
                    sizeFor(film.title, isTall() ? 15 : 12, 20).toFixed(2)
                );
                const still = img && picture(img.src, '');
                if (still) still.className = film.backgroundUrl ? 'still' : 'still is-poster';
                const shade = el('shade');
                const css = doorShades().map(([[x0, , x1], steps]) => {
                    const to = x0 === x1 ? 'bottom' : 'right';
                    const parts = steps.map(
                        ([at, seen]) => `rgb(var(--dark) / ${seen}) ${Math.round(at * 100)}%`
                    );
                    return `linear-gradient(to ${to}, ${parts.join(', ')})`;
                });
                shade.style.background = css.join(', ');
                const card = [
                    still,
                    shade,
                    el('words', [
                        logo || name,
                        el('meta', inLine([film.year, facts.time, facts.certificate])),
                    ]),
                ];
                return { card, palette };
            },
        },
    };

    /* ------------------------------------- The sign at the door ------------------------------- */

    /** Beside a door, or a broad bar above it */
    const isBar = () => window.innerWidth > window.innerHeight * 2.4;
    /** The dark that the words lie on: from where to where, as parts of the screen, and how much */
    const doorShades = () =>
        isTall()
            ? [
                  [
                      [0, 0, 0, 1],
                      [
                          [0, 0.94],
                          [0.26, 0.84],
                          [0.44, 0.5],
                          [0.6, 0.06],
                          [0.68, 0.1],
                          [0.82, 0.8],
                          [1, 1],
                      ],
                  ],
              ]
            : [
                  [
                      [0, 0, 1, 0],
                      [
                          [0, 0.97],
                          [0.34, 0.86],
                          [0.58, 0.4],
                          [0.8, isBar() ? 0.5 : 0.05],
                          [1, isBar() ? 0.8 : 0.15],
                      ],
                  ],
              ];
    /** A name in two lines that are about as long, which makes its letters twice as large */
    const halves = text => {
        const words = text.split(/\s+/);
        if (words.length < 2 || isBar()) return [text];
        const cuts = words.slice(1).map((_, i) => {
            const [a, b] = [words.slice(0, i + 1).join(' '), words.slice(i + 1).join(' ')];
            return { lines: [a, b], uneven: Math.abs(a.length - b.length) };
        });
        return cuts.sort((a, b) => a.uneven - b.uneven)[0].lines;
    };
    /**
     * What is going on inside. It stays while the films behind it change.
     * @param {HTMLElement} own
     * @param {{state: string, kind?: string, word: string, line?: string, done?: number, name?: string, dim?: boolean}} door
     */
    function putDoor(own, door) {
        if (!door) return;
        own.dataset.state = door.state;
        own.classList.toggle('is-dimmed', !!door.dim);
        if (!own.querySelector('.lamp'))
            own.append(el('dusk'), el('lamp'), el('states'), el('done'));
        const done = own.querySelector('.done');
        done.classList.toggle('is-on', door.done >= 0);
        if (door.done >= 0) done.style.transform = `scaleX(${Math.min(1, door.done).toFixed(4)})`;
        const states = own.querySelector('.states');
        const now = states.lastChild;
        const says = [door.name, door.kind, door.word].join('|');
        if (now?.dataset.says === says) {
            // Only the minutes go on: those do not need to come in again
            const line = now.querySelector('.line');
            if (line.textContent !== (door.line || '')) line.textContent = door.line || '';
            return;
        }
        const word = el(
            'word',
            halves(door.word || ' ').map(one => el('', one, 'span'))
        );
        word.classList.toggle('is-one', word.children.length < 2);
        const fresh = el('state', [
            el('cinema', door.name || ''),
            el('kind', door.kind || ''),
            word,
            el('line', door.line || ''),
        ]);
        fresh.dataset.says = says;
        swapAll(states, 'one', fresh);
        const fit = () => {
            word.style.removeProperty('--fit');
            const widest = Math.max(...[...word.children].map(one => one.offsetWidth));
            const part = widest ? Math.min(1, word.clientWidth / widest) : 1;
            word.style.setProperty('--fit', (part * 0.995).toFixed(3));
        };
        fit();
        document.fonts?.ready?.then(fit);
    }

    /**
     * The shape of a poster for a picture that has another: the whole picture, with its own colours
     * softly behind it.
     * @param {HTMLImageElement} img
     * @param {number} at - Where it is: 0 at the top, 0.5 in the middle
     * @returns {Promise<HTMLImageElement>} The picture itself when that cannot be made
     */
    async function wholeOf(img, at) {
        const { naturalWidth: w, naturalHeight: h } = img;
        const out = canvas(w, w * 1.5);
        const tiny = canvas(12, 18);
        const [pen, soft] = [penOf(out), penOf(tiny)];
        if (!pen || !soft || !w || h > w * 1.3) return img;
        // So small, and then large again, leaves only the colours
        const across = Math.max(12, (18 * w) / h);
        soft.drawImage(img, (12 - across) / 2, 0, across, 18);
        pen.imageSmoothingQuality = 'high';
        pen.drawImage(tiny, 0, 0, out.width, out.height);
        pen.fillStyle = 'rgba(0, 0, 0, 0.45)';
        pen.fillRect(0, 0, out.width, out.height);
        pen.shadowColor = 'rgba(0, 0, 0, 0.5)';
        pen.shadowBlur = w * 0.05;
        pen.drawImage(img, 0, (out.height - h) * at, w, h);
        try {
            return (await load(out.toDataURL('image/jpeg', 0.92))) || img;
        } catch (_) {
            return img; // A picture from elsewhere cannot be read
        }
    }

    /**
     * The soft light around a poster, in its own colours. Worked out for every dot, with a grain too
     * fine to see: a gradient of the browser shows as broad stripes in the dark of a TV.
     */
    let grain = null;
    function glowOf(palette) {
        const { innerWidth: w, innerHeight: h } = window;
        const ratio = Math.min(window.devicePixelRatio || 1, 1920 / Math.max(w, h));
        const out = canvas(w * ratio, h * ratio);
        out.className = 'glow';
        const pen = penOf(out);
        if (!pen?.createImageData) return out;
        const { width, height } = out;
        const made = pen.createImageData(width, height);
        const { data } = made;
        if (!grain) {
            grain = new Float32Array(65536);
            for (let i = 0; i < grain.length; i++) grain[i] = Math.random() + Math.random() - 1;
        }
        // In the middle under an upright poster, and beside one on a screen on its side
        const [x0, y0, far, tall, most] = isTall()
            ? [0.5, 0.8, 0.95, 0.5, 0.4]
            : [0.78, 0.5, 0.72, 1, 0.42];
        const [r, g, b] = palette.dark;
        const [dr, dg, db] = palette.mid.map((one, i) => (one - palette.dark[i]) * most);
        for (let y = 0, at = 0; y < height; y++) {
            const down = (y / height - y0) / tall;
            let n = (Math.random() * 65536) | 0;
            for (let x = 0; x < width; x++, at += 4) {
                const along = (x / width - x0) / far;
                const near = 1 - along * along - down * down;
                const lit = near > 0 ? near * near : 0;
                data[at] = r + dr * lit + grain[n++ & 65535];
                data[at + 1] = g + dg * lit + grain[n++ & 65535];
                data[at + 2] = b + db * lit + grain[n++ & 65535];
                data[at + 3] = 255;
            }
        }
        pen.putImageData(made, 0, 0);
        return out;
    }

    /**
     * The poster of a premiere hangs whole, on whole dots, so that it is sharp to its edge and its title is
     * whole wherever the maker put it. On a screen on its side it hangs beside the words; on an
     * upright one above them, as far from the top as from the sides, and as large as the words leave
     * room for. Only on the screen is known how high those are, so this comes after that.
     */
    const posters = new WeakMap();
    function putPoster(card) {
        const ratio = Math.min(2, window.devicePixelRatio || 1);
        const { innerWidth: w, innerHeight: h } = window;
        const whole = px => Math.round(px * ratio) / ratio;
        const box = { high: whole(h * 0.86), top: whole(h * 0.07) };
        if (isTall()) {
            const room = (card.querySelector('.words')?.offsetTop || h * 0.8) - w * 0.045;
            const even = Math.min(w * 0.94, room - w / 2); // As wide as it is with the same edge all round
            const top = Math.min((w - even) / 2, w * 0.06); // A wide screen would leave it small
            box.high = whole(Math.min(w * 1.41, room - top));
            box.top = whole(top);
        }
        box.wide = whole(box.high / 1.5);
        box.edge = isTall() ? whole((w - box.wide) / 2) : box.top;
        const known = parseFloat(card.style.getPropertyValue('--high'));
        if (!(box.high > 0) || known === box.high) return;
        for (const [name, px] of Object.entries(box))
            card.style.setProperty(`--${name}`, `${px}px`);
        const out = card.querySelector('.melt');
        const img = posters.get(card);
        if (!out || !img) return;
        out.width = Math.round(box.wide * ratio);
        out.height = Math.round(box.high * ratio);
        const pen = penOf(out);
        if (!pen) return;
        const { width, height } = out;
        const scale = Math.max(width / img.naturalWidth, height / img.naturalHeight);
        const [pw, ph] = [img.naturalWidth * scale, img.naturalHeight * scale];
        pen.imageSmoothingQuality = 'high';
        pen.drawImage(img, (width - pw) / 2, (height - ph) / 2, pw, ph);
    }

    /* ----------------------------------------- On the screen ----------------------------------- */

    let stage = null;
    let shape = '';
    let turn = 0;
    let latest = null; // What is on the screen, to make it again when the screen turns
    const timers = new Set();
    const later = (what, ms) => {
        const timer = setTimeout(() => {
            timers.delete(timer);
            what();
        }, ms);
        timers.add(timer);
    };

    const shapeOf = () => (isTall() ? 'tall' : 'wide');
    const stageFor = design => {
        const wanted = `${design} ${shapeOf()}`;
        if (stage && shape === wanted) return stage;
        const before = stage;
        stage = el('');
        stage.id = 'cinema-design';
        stage.dataset.design = design;
        stage.className = `design-stage design-${design}`;
        shape = wanted;
        document.body.append(stage);
        if (before) later(() => before.remove(), FADES * 2);
        return stage;
    };
    const fadeIn = one => {
        void one.offsetWidth;
        one.classList.add('is-on');
    };
    const swapAll = (parent, className, fresh) => {
        const before = [...parent.children].filter(one => one.classList.contains(className));
        fresh.classList.add(className);
        parent.append(fresh);
        fadeIn(fresh);
        for (const one of before) {
            one.classList.remove('is-on');
            later(() => one.remove(), FADES + 200);
        }
    };

    /** The lit words above a poster case. The same words go on being there. */
    function putSign(own, { words, size = 1 }, ms = 800) {
        const signs = own.querySelector('.signs');
        if (!signs || !DESIGNS[own.dataset.design]?.sign) return;
        const old = signs.lastChild;
        const isSame = old?.textContent === (words || '');
        if (isSame && old.querySelector('.sign')?.dataset.size === String(size)) return;
        const sign = signOf(words || '', size);
        changeWords(signs, el('', [sign]), ms);
        const fit = () => {
            const [room, need] = [sign.clientWidth, sign.scrollWidth];
            const size = parseFloat(sign.style.getPropertyValue('--fit'));
            if (room && need > room)
                sign.style.setProperty('--fit', (((size * room) / need) * 0.99).toFixed(2));
        };
        fit();
        // Its own letters can be wider than those that stand in for them
        document.fonts?.ready?.then(fit);
    }

    /** The words of the present film leave first; those of the next come with its poster */
    function changeWords(parent, fresh, ms = 2000) {
        const before = [...parent.children];
        fresh.className = 'one words-of-film';
        parent.append(fresh);
        for (const one of before) {
            one.classList.remove('is-on');
            later(() => one.remove(), ms * 0.5);
        }
        later(() => fadeIn(fresh), before.length ? ms * 0.5 : 0);
    }

    let MEASURES = [];
    /** Where trailers and codes belong: over the poster, or over the picture */
    function tellPlace(design) {
        const box = stage.querySelector('.place, .melt') || stage;
        // Not where it is during a movement
        const isPicture = ['scene', 'door'].includes(design);
        const { innerWidth: w, innerHeight: h } = window;
        const rect = isPicture
            ? { left: 0, top: 0, width: w, height: isTall() && design === 'scene' ? w * 1.5 : h }
            : box.getBoundingClientRect();
        const { body } = document;
        body.dataset.design = design;
        // The same measures as those of a poster without a design, so that all that lies on it fits
        const measures = {
            '--design-left': rect.left,
            '--design-bottom': h - rect.top - rect.height,
            '--poster-top': rect.top,
            '--poster-bottom': h - rect.top - rect.height,
            '--poster-height': rect.height,
            '--cinema-card-height': rect.height,
            '--cinema-card-width': rect.width,
        };
        for (const [name, size] of Object.entries(measures))
            body.style.setProperty(name, `${size}px`);
        MEASURES = Object.keys(measures);
    }

    /** A film that has a video as its poster */
    const videoOf = url => {
        const video = el('moving', '', 'video');
        Object.assign(video, { muted: true, loop: true, autoplay: true, playsInline: true });
        video.src = url;
        video.play?.()?.catch?.(() => {});
        return video;
    };

    /** The title of something without a poster, on a poster of its own */
    const blankOf = (film, width) => {
        const title = film.title || ' ';
        const longest = Math.max(...title.split(/\s+/).map(word => word.length));
        const name = el('name', title);
        const fit = Math.min(sizeFor(title, width / 5, 24), (width * 0.82) / (longest * 0.44));
        name.style.setProperty('--fit', fit.toFixed(2));
        return el('blank', [name, el('', String(film.year || ''), 'span')]);
    };

    /** From one colour of a card to nothing, in so many steps */
    const fadeOf = (pen, line, rgb, steps) => {
        const fade =
            line.length > 4 ? pen.createRadialGradient(...line) : pen.createLinearGradient(...line);
        for (const [at, seen] of steps) fade.addColorStop(at, `rgba(${rgb.join(', ')}, ${seen})`);
        return fade;
    };
    /**
     * Everything of a card but its words, as one picture: what the changes are played with. The
     * same as designs.css draws.
     * @returns {Promise<HTMLImageElement|null>}
     */
    async function sceneryOf(card) {
        const { innerWidth: w, innerHeight: h } = window;
        const ratio = Math.min(window.devicePixelRatio || 1, 1920 / Math.max(w, h));
        const out = canvas(w * ratio, h * ratio);
        const pen = penOf(out);
        if (!pen || !out.toBlob) return null;
        const colour = name => card.style.getPropertyValue(`--${name}`).split(' ');
        pen.scale(ratio, ratio);
        pen.imageSmoothingQuality = 'high';
        pen.fillStyle = `rgb(${colour('dark').join(', ')})`;
        pen.fillRect(0, 0, w, h);
        const still = card.querySelector('.still');
        const melted = card.querySelector('.melt');
        if (still) {
            const near =
                Number(/^matrix\(([\d.]+)/.exec(getComputedStyle(still).transform)?.[1]) || 1;
            const cover = Math.max(w / still.naturalWidth, h / still.naturalHeight);
            const [pw, ph] = [still.naturalWidth * cover, still.naturalHeight * cover];
            const from = parseFloat(getComputedStyle(still).objectPosition.split(' ')[1]) / 100;
            pen.save();
            pen.translate(w / 2, h / 2);
            pen.scale(near, near);
            pen.drawImage(still, -pw / 2, (h - ph) * from - h / 2, pw, ph);
            pen.restore();
            for (const [line, steps] of card.dataset.of === 'door' ? doorShades() : SHADES) {
                pen.fillStyle = fadeOf(
                    pen,
                    [line[0] * w, line[1] * h, line[2] * w, line[3] * h],
                    colour('dark'),
                    steps
                );
                pen.fillRect(0, 0, w, h);
            }
        } else if (melted) {
            pen.drawImage(card.querySelector('.glow'), 0, 0, w, h);
            const at = melted.getBoundingClientRect();
            pen.shadowColor = 'rgba(0, 0, 0, 0.6)';
            pen.shadowBlur = 0.05 * Math.min(w, h) * ratio;
            pen.shadowOffsetY = 0.012 * Math.min(w, h) * ratio;
            pen.drawImage(melted, at.left, at.top, at.width, at.height);
        } else return null;
        try {
            const blob = await new Promise(done => out.toBlob(done, 'image/jpeg', 0.94));
            return blob && picture(URL.createObjectURL(blob));
        } catch (_) {
            return null; // A picture from elsewhere cannot be read
        }
    }

    /**
     * The whole picture makes way for the next one, in the way that was chosen.
     * @returns {Promise<boolean>} Whether it did: otherwise it fades
     */
    async function changeWhole(own, old, card, design, { change, ms }, isMine) {
        const name = window.PosterramaChanges?.nameOf(change);
        if (!old || !name || name === 'dissolve') return false;
        for (const one of [old, card]) one.classList.add('is-quiet');
        const since = Date.now();
        const both = await Promise.all([sceneryOf(old), sceneryOf(card)]);
        const free = () => both.forEach(one => one && URL.revokeObjectURL(one.src));
        const words = QUIET - (Date.now() - since);
        if (both.every(Boolean) && words > 0) await new Promise(done => setTimeout(done, words));
        if (!both.every(Boolean) || !isMine()) {
            free();
            if (isMine()) for (const one of [old, card]) one.classList.remove('is-quiet');
            return false;
        }
        await window.PosterramaChanges.play(own, both[0], both[1], {
            name,
            ms,
            started() {
                card.classList.add('is-there', 'is-on');
                for (const one of [...own.querySelectorAll('.card')])
                    if (one !== card) one.remove();
                tellPlace(design);
            },
        });
        free();
        card.classList.remove('is-quiet');
        return true;
    }

    async function hang(kind, info, own, design) {
        const place = own.querySelector('.place');
        const { film } = info;
        const fresh = film.motionUrl
            ? videoOf(film.motionUrl)
            : info.img
              ? picture(info.img.src, film.title)
              : blankOf(film, kind.units());
        const before = [...place.children].filter(one => !one.classList.contains('change'));
        const old = before.find(one => one.tagName === 'IMG');
        const under = () => {
            place.prepend(fresh);
            before.forEach(one => one.remove());
        };
        swapAll(own.querySelector('.rooms'), 'one', kind.room(info));
        changeWords(own.querySelector('.texts'), el('', kind.words(info)), info.ms);
        putSign(own, info, info.ms);
        later(() => tellPlace(design), 60);
        if (old && info.img && !film.motionUrl)
            await window.PosterramaChanges.play(place, picture(old.src), picture(info.img.src), {
                name: info.change,
                ms: info.ms,
                started: under,
            });
        else under();
    }

    /**
     * Shows a film in a design.
     * @param {string} design
     * @param {object} film - As cinema-display.js has it, with runtime, director, resolution
     * @param {{words?: string, size?: number, ends?: string, door?: any, change?: string, ms?: number}} options
     */
    async function show(design, film, options = {}) {
        const mine = ++turn;
        latest = { design, film, options };
        let name = DESIGNS[design] ? design : 'lightbox';
        // Without a picture of the film, or without a poster, another design has more to show
        if (name === 'scene' && !film.backgroundUrl) name = 'premiere';
        if (name === 'premiere' && !film.posterUrl) name = 'lightbox';
        const kind = DESIGNS[name];
        const units = kind.units?.() || 0;
        const looked = units
            ? await coloursOf(film.posterUrl && sized(film.posterUrl, units))
            : await Promise.resolve({ img: false });
        if (looked.img && isCover(film)) looked.img = await wholeOf(looked.img, 0.5);
        if (mine !== turn) return;
        // Its poster cannot be fetched: a picture of the film says more than words alone
        if (name === 'premiere' && !looked.img && !film.motionUrl && film.backgroundUrl)
            return show('scene', film, options);
        const info = { film, ...options, ...looked };
        if (kind.hangs) {
            const own = stageFor(name);
            own.style.setProperty('--words', options.size || 1);
            if (!own.children.length) {
                own.append(el('rooms'), ...kind.frame(), el('signs'), el('texts'));
                fadeIn(own);
            }
            return hang(kind, info, own, name);
        }
        const made = await kind.make(info);
        if (mine !== turn) return;
        if (!made) return show('premiere', { ...film, backgroundUrl: '' }, options);
        const card = el('card', made.card);
        card.dataset.of = name;
        if (made.place) card.querySelector('.glow').after(videoOf(film.motionUrl));
        paint(card, made.palette);
        const pictures = [...card.querySelectorAll('img')].map(one =>
            one.decode?.().catch(() => {})
        );
        await Promise.race([Promise.all(pictures), new Promise(done => setTimeout(done, 4000))]);
        if (mine !== turn) return;
        const own = stageFor(name);
        own.style.setProperty('--words', options.size || 1);
        const before = [...own.querySelectorAll('.card')];
        own.append(card);
        if (name === 'premiere') {
            posters.set(card, looked.img);
            putPoster(card);
            // The words are lower in their own letters than in those that stand in for them
            if (document.fonts?.status === 'loading') {
                const fits = document.fonts.ready.then(() => card.isConnected && putPoster(card));
                await Promise.race([fits, new Promise(done => setTimeout(done, 1500))]);
                if (mine !== turn) return card.remove();
            }
        }
        fadeIn(own);
        if (name === 'door') putDoor(own, options.door);
        const isMine = () => mine === turn;
        const old = before.filter(one => one.classList.contains('is-on')).pop();
        const isStill = !film.motionUrl && !old?.querySelector('.moving');
        if (isStill && (await changeWhole(own, old, card, name, options, isMine))) return;
        if (!isMine()) return card.classList.contains('is-on') || card.remove();
        // The old one goes into the dark first: two titles through each other are never beautiful
        const ms = options.ms || 2000;
        for (const one of before) {
            one.style.transitionDuration = `${ms * 0.4}ms`;
            one.classList.add('is-gone');
            later(() => one.remove(), ms * 0.4 + 300);
        }
        if (before.length) card.style.transitionDuration = `${ms * 0.6}ms`;
        later(
            () => {
                fadeIn(card);
                tellPlace(name);
            },
            before.length ? ms * 0.4 : 30
        );
    }

    /** Other words, or another time at which it ends, with the same film */
    function say({ words, size, ends, door }) {
        if (!latest || !stage) return;
        latest.options = { ...latest.options, words, size, ends, door };
        stage.style.setProperty('--words', size || 1);
        const card = [...stage.querySelectorAll('.card')].pop();
        const put = (selector, text) => {
            const one = card?.querySelector(selector);
            if (one && one.textContent !== (text || '')) one.textContent = text || '';
        };
        put('.kind', words);
        const onPlate = [...stage.querySelectorAll('.brass .when')].pop();
        if (onPlate) onPlate.textContent = words || '';
        put('.hour', ends);
        // Larger words leave less room for the poster
        if (stage.dataset.design === 'premiere' && card) putPoster(card);
        putSign(stage, { words, size });
        if (stage.dataset.design === 'door') putDoor(stage, door);
    }

    /** Something that moves, over the poster of now. False when this design has no poster. */
    function lay(element) {
        const melted = stage?.querySelector('.card:last-of-type:not(.is-gone) > .melt');
        const place = melted || stage?.querySelector('.place > img:last-of-type');
        if (!place) return false;
        element.classList.add('moving');
        place.after(element);
        return true;
    }

    function clear() {
        turn++;
        latest = null;
        timers.forEach(clearTimeout);
        timers.clear();
        document.querySelectorAll('#cinema-design').forEach(one => one.remove());
        for (const name of MEASURES) document.body.style.removeProperty(name);
        delete document.body.dataset.design;
        stage = null;
        shape = '';
    }

    let resized = 0;
    window.addEventListener('resize', () => {
        clearTimeout(resized);
        resized = setTimeout(() => {
            if (!latest) return;
            const { design, film, options } = latest;
            // Sizes of pictures and canvases belong to the shape of the screen
            document.querySelectorAll('#cinema-design').forEach(one => one.remove());
            stage = null;
            show(design, film, { ...options, change: 'dissolve' });
        }, 250);
    });

    /** Has the pictures of the next film ready */
    function prepare(design, film) {
        const units = DESIGNS[design]?.units?.();
        const isWide = ['scene', 'door'].includes(design);
        if (isWide && film.backgroundUrl) load(sized(film.backgroundUrl, 178));
        else if (units && film.posterUrl) load(sized(film.posterUrl, units));
        if (film.clearLogoUrl && isWide)
            load(sized(film.clearLogoUrl, design === 'door' ? 60 : 70));
    }

    window.PosterramaDesigns = { NAMES: Object.keys(DESIGNS), show, say, lay, clear, prepare };
})();
