// "Guess the film": a title comes in without its name. Its scene is out of focus, like through the
// lens of a film camera, and gets a little sharper with every hint. Then the answer.
// screensaver.js loads this only when the option is on, and shows the answer itself.
(function initGuess() {
    const FEWEST_HINTS = 2;
    const LONGEST_TAGLINE = 140;
    /** How far out of focus, as a part of what is on the screen; the last one is on its way to sharp */
    const FOCUS = [0.15, 0.105, 0.07, 0.045, 0.016];
    /** A small picture is enough for something without edges */
    const PIXELS = 52000;
    /** How much of the colour of the scene a nearly white part takes */
    const PALE_TAKES = 0.68;
    /** The countdown, and with it all other sizes: at most this part of the short side */
    const LARGEST_CLOCK = 0.14;
    const SMALL = '$1width=480&height=320';
    const SLICE_MS = 6;
    /** After the answer: until the hints are gone, and until the scene is sharp (guess.css) */
    const WORDS_GO_MS = 340;
    const SHARP_MS = 1500;
    // Too common to tell anything, unless the title has no other words
    const COMMON = new Set(
        (
            'a an and are as at be but by for from he her his how i if in into is it its me my no not ' +
            'of off on or our out she so than that the their them then they this to up us was we were ' +
            'what when where who will with you your ' +
            'de het een en van der die das und le la les un une et el los las y il lo'
        ).split(' ')
    );

    // ----- What may be told -----

    const wordsOf = text =>
        String(text || '')
            .normalize('NFKD')
            .replace(/[\p{M}'’]/gu, '')
            .toLowerCase()
            .match(/[\p{L}\p{N}]+/gu) || [];
    const secretsOf = item => {
        const all = [item.title, item.originalTitle].map(wordsOf);
        return all.flatMap(words => {
            const own = words.filter(word => !COMMON.has(word));
            return own.length ? own : words;
        });
    };
    const startsTheSame = (a, b) => a.length > 4 && b.length > 4 && a.slice(0, 5) === b.slice(0, 5);
    // Letters of a script that has no spaces between its words
    const isUnspaced = word => /[\u0e00-\u0eff\u3040-\u30ff\u3400-\u9fff]/.test(word);

    /** Whether a text gives the title away: one of its words, a part of one or another form of it */
    function tells(text, item) {
        const words = wordsOf(text);
        const together = words.join('');
        return secretsOf(item).some(
            secret =>
                words.includes(secret) ||
                ((secret.length > 3 || isUnspaced(secret)) && together.includes(secret)) ||
                words.some(
                    word =>
                        (word.length > 3 && secret.includes(word)) || startsTheSame(word, secret)
                )
        );
    }

    /** The hints of a title in the order in which they come, without the answer in them */
    function hintsOf(item) {
        const safe = text => !!text && !tells(text, item);
        const names = list =>
            (Array.isArray(list) ? list : [])
                .map(one => String(one?.name || (typeof one === 'string' ? one : '')).trim())
                .filter(safe)
                .slice(0, 2)
                .join(' & ');
        const tagline = String(item.tagline || '').trim();
        const year = /^\d{4}$/.test(item.year) && safe(item.year) ? String(item.year) : '';
        const genres = (Array.isArray(item.genres) ? item.genres : [])
            .filter(genre => typeof genre === 'string' && safe(genre))
            .slice(0, year ? 1 : 2);
        return [
            {
                kind: 'tagline',
                text: tagline.length <= LONGEST_TAGLINE && safe(tagline) ? tagline : '',
            },
            {
                kind: 'credit',
                label: !year ? 'Genre' : genres.length ? 'Year and genre' : 'Year',
                text: [year, ...genres].filter(Boolean).join(' · '),
            },
            { kind: 'credit', label: 'Directed by', text: names(item.directors) },
            { kind: 'credit', label: 'With', text: names(item.cast) },
        ].filter(hint => hint.text);
    }

    const isSeries = item => /^(show|series|tv)$/i.test(item.type || '');

    /** Only films and series with a scene of their own and something to tell about */
    function canGuess(item) {
        return (
            !!item?.title &&
            !!item.backgroundUrl &&
            item.backgroundUrl !== 'null' &&
            !item.comingSoon &&
            !item.ownPoster &&
            (isSeries(item) || /^movie$/i.test(item.type || '')) &&
            hintsOf(item).length >= FEWEST_HINTS
        );
    }

    /**
     * When everything comes, in milliseconds. The answer stays at least 40% of the time.
     * @param {number} ms - How long the title is on the screen
     * @param {number} hints
     */
    function timesOf(ms, hints) {
        const answer = ms - Math.max(ms * 0.4, Math.min(4200, ms * 0.5));
        const first = Math.min(2600, answer * 0.2);
        // Each one needs a moment to be read
        const count = Math.max(1, Math.min(hints, Math.floor((answer - first) / 850)));
        const last = answer * 0.8;
        const step = count > 1 ? (last - first) / (count - 1) : 0;
        return {
            answer,
            hints: Array.from({ length: count }, (_, i) => Math.round(first + i * step)),
            focus: [0, 1, 2].map(i => Math.round(first + ((answer - first) * i) / 3)),
            focusMs: Math.round(((answer - first) / 3) * 0.8),
        };
    }

    // ----- The scene, out of focus -----

    const TO_LIGHT = Float32Array.from({ length: 256 }, (_, i) => {
        const v = i / 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    const TO_SCREEN = Float32Array.from({ length: 4097 }, (_, i) => {
        const v = i / 4096;
        return 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
    });
    const smooth = (from, to, value) => {
        const part = Math.min(1, Math.max(0, (value - from) / (to - from)));
        return part * part * (3 - 2 * part);
    };

    /** How bright a scene is, from 0 for most of them to 1 for snow in the sun */
    function brightnessOf(data) {
        let light = 0;
        for (let i = 0; i < data.length; i += 4)
            light += data[i] * 0.21 + data[i + 1] * 0.72 + data[i + 2] * 0.07;
        return smooth(0.28, 0.75, light / (data.length / 4) / 255);
    }

    const rest = () => new Promise(resolve => setTimeout(resolve, 0));

    /**
     * The light of a picture, added up along each row, so that a blur of any size costs the same.
     * With `glows` lamps and stars glow as in a real lens, dark scenes get some light, and bright ones
     * deeper colours, so that white letters can be read on them.
     */
    async function lightOf({ data }, width, height, room, glows, tint, breathe) {
        const size = width * height;
        let gain = 1;
        let colour = 1;
        if (glows) {
            const steps = new Uint32Array(64);
            for (let i = 0; i < size; i++) {
                const at = i * 4;
                const light =
                    TO_LIGHT[data[at]] * 0.21 +
                    TO_LIGHT[data[at + 1]] * 0.72 +
                    TO_LIGHT[data[at + 2]] * 0.07;
                steps[Math.min(63, Math.floor(light * 64))]++;
            }
            let brightest = 63;
            for (let seen = 0; brightest > 1; brightest--) {
                seen += steps[brightest];
                if (seen > size * 0.04) break;
            }
            const bright = brightnessOf(data);
            gain = Math.min(1.9, Math.max(1, 0.62 / ((brightest + 1) / 64))) * (1 - bright * 0.5);
            colour = 1.45 + bright * 1.6;
        }
        const wide = width + room * 2;
        const sums = [0, 1, 2].map(() => new Float32Array((wide + 1) * height));
        for (let y = 0; y < height; y++) {
            await breathe();
            for (let x = 0; x < wide; x++) {
                const from = (y * width + Math.min(width - 1, Math.max(0, x - room))) * 4;
                let r = TO_LIGHT[data[from]] * gain;
                let g = TO_LIGHT[data[from + 1]] * gain;
                let b = TO_LIGHT[data[from + 2]] * gain;
                if (glows) {
                    // What is nearly white takes on the colour of the scene; more of its own
                    // yellow would be olive in the shade
                    const most = Math.max(r, g, b);
                    const pale =
                        tint && most ? 1 - smooth(0.2, 0.6, (most - Math.min(r, g, b)) / most) : 0;
                    if (pale > 0) {
                        r *= 1 - pale * PALE_TAKES * (1 - tint[0]);
                        g *= 1 - pale * PALE_TAKES * (1 - tint[1]);
                        b *= 1 - pale * PALE_TAKES * (1 - tint[2]);
                    }
                    const more = 1 + (colour - 1) * (1 - pale * 0.6);
                    const light = r * 0.21 + g * 0.72 + b * 0.07;
                    const glow = 1 + 3.5 * smooth(0.35, 1, Math.max(r, g, b));
                    r = Math.max(0, light + (r - light) * more) * glow;
                    g = Math.max(0, light + (g - light) * more) * glow;
                    b = Math.max(0, light + (b - light) * more) * glow;
                }
                const at = y * (wide + 1) + x;
                sums[0][at + 1] = sums[0][at] + r;
                sums[1][at + 1] = sums[1][at] + g;
                sums[2][at + 1] = sums[2][at] + b;
            }
        }
        return { sums, wide };
    }

    /** One picture out of focus: every point becomes a standing oval, as in a lens for wide films */
    async function defocus({ sums, wide }, width, height, room, radius, breathe) {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d', { alpha: false });
        const picture = context.createImageData(width, height);
        const { data } = picture;
        const high = radius * 1.12;
        const rows = [];
        for (let dy = -Math.floor(high); dy <= Math.floor(high); dy++) {
            const half = radius * 0.84 * Math.sqrt(1 - (dy / high) ** 2);
            rows.push([dy, Math.floor(half), half - Math.floor(half)]);
        }
        const area = rows.reduce((sum, [, whole, part]) => sum + 1 + 2 * (whole + part), 0);
        const lines = sums.map(() => new Float32Array(width));
        for (let y = 0; y < height; y++) {
            await breathe();
            for (let channel = 0; channel < 3; channel++) {
                const sum = sums[channel];
                const line = lines[channel].fill(0);
                for (const [dy, whole, part] of rows) {
                    const start = Math.min(height - 1, Math.max(0, y + dy)) * (wide + 1) + room;
                    const right = start + 1 + whole;
                    const left = start - whole;
                    for (let x = 0; x < width; x++) {
                        const r = sum[right + x];
                        const l = sum[left + x];
                        line[x] += r - l + part * (sum[right + x + 1] - r + l - sum[left + x - 1]);
                    }
                }
            }
            const [red, green, blue] = lines;
            for (let x = 0, at = y * width * 4; x < width; x++, at += 4) {
                // Too bright keeps its colour, instead of turning yellow or white
                const scale = 4096 / Math.max(area, red[x], green[x], blue[x]);
                // Half a step of noise, or a slow gradient shows as bands
                const noise = Math.random() - 0.5;
                data[at] = TO_SCREEN[Math.round(red[x] * scale)] + noise;
                data[at + 1] = TO_SCREEN[Math.round(green[x] * scale)] + noise;
                data[at + 2] = TO_SCREEN[Math.round(blue[x] * scale)] + noise;
                data[at + 3] = 255;
            }
        }
        context.putImageData(picture, 0, 0);
        return canvas;
    }

    /** The strongest colour of a scene, light enough to be read */
    function accentOf({ data }) {
        const hues = Array.from({ length: 24 }, () => [0, 0, 0]);
        for (let i = 0; i < data.length; i += 16) {
            const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
            const max = Math.max(r, g, b);
            const range = max - Math.min(r, g, b);
            if (range < 28) continue;
            const hue =
                max === r
                    ? ((g - b) / range + 6) % 6
                    : max === g
                      ? (b - r) / range + 2
                      : (r - g) / range + 4;
            const weight = (range / max) * range;
            const angle = (hue * Math.PI) / 3;
            const bin = hues[Math.floor(hue * 4) % 24];
            bin[0] += weight;
            bin[1] += Math.cos(angle) * weight;
            bin[2] += Math.sin(angle) * weight;
        }
        const [weight, x, y] = hues.reduce((best, one) => (one[0] > best[0] ? one : best));
        if (weight < data.length / 200) return null;
        const hue = Math.round((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
        // The same colour as light, for in lightOf: hsl(hue, 95%, 75%)
        const tint = [0, 8, 4].map(n => {
            const k = (n + hue / 30) % 12;
            const value = 0.75 - 0.2375 * Math.max(-1, Math.min(k - 3, 9 - k, 1));
            return TO_LIGHT[Math.round(value * 255)];
        });
        return { letters: `hsl(${hue}, 95%, 75%)`, shade: `${hue}, 85%, 8%`, tint };
    }

    /**
     * The scene in steps of focus, the most blurred one on top, for in the layer that has the sharp
     * picture. Everything that moves that layer then moves them as well.
     */
    async function sceneOf(picture, isWhole) {
        const { naturalWidth: w, naturalHeight: h } = picture;
        const { innerWidth: vw, innerHeight: vh } = window;
        // The part of it that is on the screen, or all of it when the camera travels along
        const fit = isWhole ? 1 : Math.max(vw / w, vh / h);
        const part = isWhole ? [w, h] : [vw / fit, vh / fit];
        const shrink = Math.sqrt(PIXELS / (part[0] * part[1]));
        const [width, height] = part.map(side => Math.max(8, Math.round(side * shrink)));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
        context.imageSmoothingQuality = 'high';
        const from = [(w - part[0]) / 2, (h - part[1]) / 2, ...part].map(Math.round);
        context.drawImage(picture, ...from, 0, 0, width, height);
        const small = context.getImageData(0, 0, width, height);

        // In small pieces, so that what is on the screen goes on moving
        let since = performance.now();
        const breathe = async () => {
            if (performance.now() - since < SLICE_MS) return;
            await rest();
            since = performance.now();
        };
        // Of a wide picture on an upright screen only a part is in sight
        const seen = isWhole ? Math.min(1, ((vw / vh) * h) / w) : 1;
        const measure = Math.sqrt(width * height * seen);
        const room = Math.ceil(FOCUS[0] * measure) + 3;
        const accent = accentOf(small);
        const glowing = await lightOf(small, width, height, room, true, accent?.tint, breathe);
        const natural = await lightOf(small, width, height, room, false, null, breathe);
        const scene = document.createElement('div');
        scene.className = 'guess-scene';
        for (const [step, size] of FOCUS.entries()) {
            const light = step < FOCUS.length - 1 ? glowing : natural;
            const radius = Math.max(1.2, size * measure);
            const canvas = await defocus(light, width, height, room, radius, breathe);
            canvas.className = `guess-step is-${step < 3 ? 'hint' : 'last'}`;
            scene.prepend(canvas); // Each lies on the next, sharper one
        }
        return { scene, accent };
    }

    // ----- The words -----

    const el = (tag, name, ...inside) => {
        const node = document.createElement(tag);
        if (name) node.className = `guess-${name}`;
        node.append(...inside);
        return node;
    };
    const at = (node, ms) => {
        node.style.setProperty('--at', `${Math.round(ms)}ms`);
        return node;
    };

    /** Word by word, each a little later than the one before */
    const spoken = (node, text, start) => {
        text.split(/\s+/).forEach((word, i) => {
            if (i) node.append(' ');
            node.append(at(el('span', 'word', word), start + Math.min(i, 14) * 55));
        });
        return node;
    };

    /** As large as fits: the lines, the longest word and what stands under it */
    function fitWords(root, tagline, open) {
        const box = root.querySelector('.guess-words');
        const block = root.querySelector('.guess-block');
        const credits = root.querySelector('.guess-credits');
        const clock = root.querySelector('.guess-clock');
        const { innerWidth: vw, innerHeight: vh } = window;
        const isTall = vh > vw;
        root.style.setProperty('--whole', '1');
        const most = Math.min(vw, vh) * LARGEST_CLOCK;
        if (clock.offsetWidth > most) {
            root.style.setProperty('--whole', (most / clock.offsetWidth).toFixed(3));
        }
        const { top, bottom } = box.getBoundingClientRect();
        const room = bottom - Math.max(top, clock.getBoundingClientRect().bottom);
        for (let size = 1; size > 0.3; size *= 0.95) {
            credits.style.setProperty('--names', size.toFixed(3));
            if (credits.scrollWidth <= credits.clientWidth + 1 && credits.offsetHeight <= room / 2)
                break;
        }
        for (const node of [tagline, open].filter(Boolean)) {
            const mostLines = node === open ? 2 : isTall ? 5 : 3;
            // The largest letters for each number of lines
            const sizes = [];
            for (let size = 1; size > 0.3; size *= 0.94) {
                node.style.setProperty('--fit', size.toFixed(3));
                const lineHeight = parseFloat(getComputedStyle(node).lineHeight);
                const lines = Math.round(node.offsetHeight / lineHeight) || 1;
                const fits =
                    node.scrollWidth <= node.clientWidth + 1 &&
                    lines <= mostLines &&
                    Math.max(node.offsetHeight, block.offsetHeight) <= room;
                if (fits) sizes[lines] = sizes[lines] || size;
                if (sizes[1]) break;
            }
            // Fewer lines, unless the letters get much smaller by that
            const largest = Math.max(0, ...sizes.filter(Boolean));
            const best = sizes.find(size => size >= largest * 0.76);
            node.style.setProperty('--fit', (best || 0.3).toFixed(3));
        }
    }

    function drawWords({ item, hints, times, accent }) {
        const name = isSeries(item) ? ['Guess', 'the series'] : ['Guess', 'the film'];
        const root = el('div', 'game');
        root.id = 'guess';
        if (accent) {
            root.style.setProperty('--guess-accent', accent.letters);
            root.style.setProperty('--guess-dark', accent.shade);
        }
        root.style.setProperty('--answer', `${Math.round(times.answer)}ms`);
        root.classList.toggle(
            'is-other-script',
            /[\u0250-\u1dff\u1f00-\u1fff\u2e80-\uffff]/.test(item.tagline || '')
        );
        const count = el('span', 'count');
        const half = side => el('span', `half is-${side}`, el('span', 'arc'));
        const clock = el('div', 'clock', el('span', 'ring'), half('right'), half('left'), count);

        const shown = hints.slice(0, times.hints.length);
        const taglineAt = shown.findIndex(hint => hint.kind === 'tagline');
        const start = times.hints[taglineAt];
        const open = el(
            'p',
            'open',
            ...name.map((line, i) => at(el('span', 'line', line), i * 90))
        );
        const head = el('div', 'head', open);
        let tagline = null;
        if (taglineAt >= 0) {
            // The name of the game makes room for the first hint, and stays small above it
            open.classList.add('is-leaving');
            at(open, start - 260);
            tagline = spoken(el('p', 'tagline'), shown[taglineAt].text, start);
            head.append(
                el('div', 'first', at(el('p', 'kicker', name.join(' ')), start - 60), tagline)
            );
        }
        const credits = el(
            'dl',
            'credits',
            ...shown.flatMap((hint, i) =>
                hint.kind === 'credit'
                    ? [
                          at(
                              el(
                                  'div',
                                  'credit',
                                  el('dt', '', hint.label),
                                  el('dd', '', hint.text)
                              ),
                              times.hints[i]
                          ),
                      ]
                    : []
            )
        );
        root.append(
            el('div', 'shade'),
            clock,
            el('div', 'words', el('div', 'block', head, credits))
        );
        return { root, count, tagline, open };
    }

    // ----- The game -----

    const pictureOf = async url => {
        const picture = new Image();
        picture.src = url;
        await picture.decode();
        return picture;
    };

    /**
     * Everything for one title, ready to be shown, or null when it has to come in as usual
     * @param {Object} options
     * @param {any} options.item
     * @param {string} options.url - The scene, at the size it has on this screen
     * @param {boolean} options.isWhole - Whether the layer holds the whole width of the picture
     * @param {() => boolean} options.wanted - Whether it still has to be shown
     */
    async function prepare({ item, url, isWhole, wanted }) {
        try {
            if (!canGuess(item)) return null;
            // The sharp one is ready before the answer; the others are made of a small one, as reading
            // a large picture holds up a slow browser
            const [sharp, small] = await Promise.all([
                pictureOf(url),
                pictureOf(url.replace(/([?&])width=\d+&height=\d+/, SMALL)).catch(() => null),
                styled(),
            ]);
            if (!wanted()) return null;
            const { scene, accent } = await sceneOf(small || sharp, isWhole);
            // So that it is there at the answer
            if (item.clearLogoUrl) new Image().src = item.clearLogoUrl;
            return createGame({ item, scene, accent });
        } catch (_) {
            return null; // Better the title as usual than none
        }
    }

    function createGame({ item, scene, accent }) {
        const hints = hintsOf(item);
        let words = null;
        let times = null;
        let tellAnswer = null;
        let isOpen = true;
        let isStopped = false;
        let isPaused = false;
        const steps = [...scene.children].reverse(); // The most blurred one first
        // Its own clock, that stands still during a pause
        let timer = null;
        let since = 0;
        let before = 0;
        const elapsed = () => before + (isPaused ? 0 : Date.now() - since);

        const step = () => {
            clearTimeout(timer);
            if (isStopped || isPaused || !isOpen) return;
            const left = times.answer - elapsed();
            if (left <= 0) return answer();
            const seconds = String(Math.ceil(left / 1000));
            if (words.count.textContent !== seconds) words.count.textContent = seconds;
            timer = setTimeout(step, left % 1000 || 1000);
        };

        const answer = () => {
            if (!isOpen || isStopped) return;
            isOpen = false;
            clearTimeout(timer);
            window.removeEventListener('resize', fit);
            freeze(false);
            words.root.classList.add('is-over');
            // From where they are, also when the answer comes earlier than planned
            for (const node of [scene, ...steps]) {
                const { opacity, transform } = getComputedStyle(node);
                Object.assign(node.style, { opacity, transform, animation: 'none' });
            }
            void scene.offsetWidth;
            scene.classList.add('is-over');
            for (const node of steps) node.style.opacity = '0';
            scene.style.transform = 'none';
            const { root } = words;
            // First the hints go, then the title comes
            timer = setTimeout(() => {
                document.body.classList.remove('ss-guessing');
                tellAnswer();
                timer = setTimeout(() => {
                    root.remove();
                    scene.remove();
                }, SHARP_MS - WORDS_GO_MS);
            }, WORDS_GO_MS);
        };

        const fit = () => fitWords(words.root, words.tagline, words.open);

        const freeze = paused => {
            for (const node of [words?.root, scene]) node?.classList.toggle('is-paused', paused);
        };

        return {
            /** Whether the title has still to be guessed */
            get isOpen() {
                return isOpen;
            },
            /** Whether it goes on later than was planned, because somebody paused it */
            wasPaused: false,
            /** Hide the picture of a layer behind the scene out of focus */
            cover: layer => layer.append(scene),
            /** The words come, and the clock runs. `onAnswer` puts the title on the screen. */
            start({ ms, onAnswer }) {
                times = timesOf(ms, hints.length);
                tellAnswer = onAnswer;
                scene.style.setProperty('--answer', `${Math.round(times.answer)}ms`);
                scene.style.setProperty('--focus-ms', `${times.focusMs}ms`);
                steps.forEach((canvas, i) => i < 3 && at(canvas, times.focus[i]));
                scene.classList.add('is-running');
                words = drawWords({ item, hints, times, accent });
                document.body.classList.add('ss-guessing');
                document.body.append(words.root);
                fit();
                window.addEventListener('resize', fit);
                since = Date.now();
                step();
            },
            answer,
            pause() {
                if (!isOpen || isStopped || isPaused || !words) return;
                before = elapsed();
                isPaused = true;
                clearTimeout(timer);
                freeze(true);
            },
            /** @returns {boolean} False when there is nothing to go on with */
            resume() {
                if (!isOpen || isStopped || !isPaused) return false;
                isPaused = false;
                this.wasPaused = true;
                since = Date.now();
                freeze(false);
                step();
                return true;
            },
            /** Another title is on its way: no answer any more. The words leave with the texts. */
            stop() {
                if (!isOpen) return;
                isStopped = true;
                clearTimeout(timer);
                freeze(true);
            },
            /** Everything away, except the scene: that goes with its layer */
            end() {
                clearTimeout(timer);
                isStopped = true;
                window.removeEventListener('resize', fit);
                words?.root.remove();
                document.body.classList.remove('ss-guessing');
                if (!isOpen) scene.remove();
            },
        };
    }

    /** The styles, once */
    let styles = null;
    function styled() {
        styles =
            styles ||
            new Promise((resolve, reject) => {
                const link = document.createElement('link');
                link.rel = 'stylesheet';
                link.href = `/screensaver/guess.css${window.PosterramaCore?.fileVersion?.() || ''}`;
                link.onload = resolve;
                link.onerror = () => {
                    styles = null;
                    link.remove();
                    reject(new Error('No styles'));
                };
                document.head.append(link);
            });
        return styles;
    }

    window.PosterramaGuess = { canGuess, hintsOf, timesOf, prepare };
})();
