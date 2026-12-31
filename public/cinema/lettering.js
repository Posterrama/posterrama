/**
 * The text above the poster, drawn instead of written: metal, bulbs, glass, light of the film.
 * cinema-display.js loads this for a screen that uses one of them. The real text stays in the page,
 * invisible, at the same place: it gives the size and is there for who cannot see the picture.
 */
(function () {
    'use strict';

    const TURN = Math.PI * 2;
    const clamp = (value, low = 0, high = 1) => Math.min(high, Math.max(low, value));
    const mix = (from, to, part) => from.map((value, i) => value + (to[i] - value) * part);
    const rgb = (colour, alpha = 1, light = 1) =>
        `rgba(${colour.map(value => Math.round(clamp(value * light, 0, 255))).join()},${alpha})`;
    /** Always the same "random" number for the same n */
    const noise = n => {
        const value = Math.sin(n * 127.1) * 43758.5453;
        return value - Math.floor(value);
    };
    const WHITE = [255, 255, 255];
    const sheet = (width, height) => {
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, width);
        canvas.height = Math.max(1, height);
        return canvas;
    };

    /** Three colours of a film that differ, the strongest first. Warm white for a grey picture. */
    function coloursOf(picture) {
        const data = picture && window.PosterramaPictures?.pixels(picture, 16);
        const plain = [
            [255, 214, 160],
            [226, 178, 130],
            [170, 190, 214],
        ];
        if (!data) return plain;
        const all = [];
        for (let i = 0; i < data.length; i += 4) {
            const one = [data[i], data[i + 1], data[i + 2]];
            const [most, least] = [Math.max(...one), Math.min(...one)];
            const weight = (most - least) * (most > 50 ? 1 : 0.2);
            all.push({ weight, colour: one.map(value => value * Math.max(1, 200 / (most + 1))) });
        }
        all.sort((a, b) => b.weight - a.weight);
        if (all[0].weight < 26) return plain;
        const chosen = [all[0].colour];
        const isNew = colour =>
            chosen.every(other => Math.hypot(...other.map((v, i) => v - colour[i])) > 95);
        for (const { colour } of all) if (chosen.length < 3 && isNew(colour)) chosen.push(colour);
        while (chosen.length < 3) chosen.push(chosen[0].map(v => Math.min(255, v * 0.6 + 90)));
        return chosen;
    }

    /**
     * Everything the effects need of one text: its shape, and shadows and edges made of that shape.
     * Blurs are made with a shadow, as Safari cannot blur a canvas.
     */
    function makeTools({ text, font, size, gap, ratio, colours, art }) {
        const s = Math.max(8, Math.round(size * ratio));
        const space = gap * ratio;
        const type = font(s);
        const probe = sheet(1, 1).getContext('2d');
        probe.font = type;
        let end = 0;
        const letters = Array.from(text, char => {
            const width = probe.measureText(char).width;
            const letter = { char, x: end, width };
            end += width + space;
            return letter;
        });
        const wide = Math.ceil(end - space);
        const cap = Math.round(probe.measureText('H').actualBoundingBoxAscent || s * 0.7);
        const left = Math.round(s * 1.3);
        const top = Math.round(s * 0.75);
        const [W, H] = [wide + left * 2, cap + top * 2];
        const base = top + cap;
        const canvas = sheet(W, H);
        const pen = canvas.getContext('2d');
        const mask = sheet(W, H);
        const cut = mask.getContext('2d', { willReadFrequently: true });
        cut.font = type;
        cut.fillStyle = '#fff';
        for (const letter of letters) cut.fillText(letter.char, left + letter.x, base);

        const spare = sheet(W, H).getContext('2d');
        /** What paint() draws, only inside the letters */
        const inside = paint => {
            spare.globalCompositeOperation = 'source-over';
            spare.globalAlpha = 1;
            spare.clearRect(0, 0, W, H);
            paint(spare);
            spare.globalAlpha = 1;
            spare.globalCompositeOperation = 'destination-in';
            spare.drawImage(mask, 0, 0);
            return spare.canvas;
        };
        const tint = (shape, colour) => {
            const one = sheet(W, H);
            const c = one.getContext('2d');
            c.drawImage(shape, 0, 0);
            c.globalCompositeOperation = 'source-in';
            c.fillStyle = colour;
            c.fillRect(0, 0, W, H);
            return one;
        };
        /** The edge of the letters on one side: how far it is from the other side */
        const edge = (dx, dy, colour) => {
            const one = sheet(W, H);
            const c = one.getContext('2d');
            c.drawImage(mask, 0, 0);
            c.globalCompositeOperation = 'destination-out';
            c.drawImage(mask, dx, dy);
            return tint(one, colour);
        };
        const soft = (shape, colour, blur) => {
            const one = sheet(W, H);
            const c = one.getContext('2d');
            c.shadowColor = colour;
            c.shadowBlur = blur * 2;
            c.shadowOffsetX = W * 2;
            c.drawImage(shape, -W * 2, 0);
            return one;
        };
        const upright = (c, stops) => {
            const fill = c.createLinearGradient(0, top, 0, base);
            stops.forEach(([at, colour]) => fill.addColorStop(at, colour));
            return fill;
        };
        /** A gleam that passes the letters. part: 0 before the first, 1 past the last one. */
        const gleam = (c, part, strength, width) => {
            if (part <= 0 || part >= 1) return;
            const at = left + (part * 1.6 - 0.3) * wide;
            const fill = c.createLinearGradient(at - width / 2, 0, at + width / 2, H * 0.35);
            fill.addColorStop(0, 'rgba(255,255,255,0)');
            fill.addColorStop(0.5, `rgba(255,255,255,${strength})`);
            fill.addColorStop(1, 'rgba(255,255,255,0)');
            c.globalCompositeOperation = 'lighter';
            c.fillStyle = fill;
            c.fillRect(0, 0, W, H);
            c.globalCompositeOperation = 'source-over';
        };
        const isInk = (() => {
            let data = null;
            return (x, y) => {
                data = data || cut.getImageData(0, 0, W, H).data;
                return data[(Math.round(y) * W + Math.round(x)) * 4 + 3] > 128;
            };
        })();
        const shade = soft(mask, 'rgba(0,0,0,.85)', s * 0.05);
        // One pixel of a letter that is 100 high
        const u = s / 100;
        return {
            ...{ canvas, pen, mask, letters, colours, art, type, inside, tint, edge, soft },
            ...{ upright, gleam, isInk, shade, s, u, space, wide, cap, left, top, base, W, H },
        };
    }

    /** Time within something that comes back: 0 to 1, and past 1 while it rests */
    const nowAndThen = (t, every, lasts, first = 1.5) => {
        const since = t - first;
        return since < 0 ? 0 : (since % every) / lasts;
    };
    const restsBetween = (every, lasts) => t => {
        const part = nowAndThen(t, every, lasts);
        return part <= 0 || part >= 1;
    };

    function metal(stops, light, dark, strength) {
        return tools => {
            const { pen, u, s, shade, W, cap, top, inside, edge, upright, gleam } = tools;
            const above = edge(0, 1.6 * u, light);
            const below = edge(0, -1.8 * u, dark);
            const side = edge(1.2 * u, 0, light);
            return {
                isStill: restsBetween(9, 2.8),
                draw(t) {
                    pen.drawImage(shade, 0, 3 * u);
                    const letters = inside(c => {
                        c.fillStyle = upright(c, stops);
                        c.fillRect(0, 0, W, tools.H);
                        // The fine lines of polished metal
                        c.globalAlpha = 0.03;
                        for (let i = 0; i < 60; i++) {
                            c.fillStyle = i % 2 ? '#fff' : '#000';
                            c.fillRect(0, top + noise(i) * cap, W, u * 0.8);
                        }
                        c.globalAlpha = 1;
                        c.drawImage(below, 0, 0);
                        c.drawImage(above, 0, 0);
                        c.globalAlpha = 0.5;
                        c.drawImage(side, 0, 0);
                        c.globalAlpha = 1;
                        gleam(c, nowAndThen(t, 9, 2.8), strength, s * 1.2);
                    });
                    pen.drawImage(letters, 0, 0);
                },
            };
        };
    }

    /** Where the bulbs are: on a grid, moved a little to the middle of thin parts of a letter */
    function bulbsOf({ letters, isInk, s, left, top, cap }) {
        const step = s * 0.083;
        const r = step * 0.24;
        const reach = r * 1.3;
        const isFree = (x, y) =>
            isInk(x, y) &&
            isInk(x - reach, y) &&
            isInk(x + reach, y) &&
            isInk(x, y - reach) &&
            isInk(x, y + reach);
        const moves = [];
        for (let x = -3; x <= 3; x++)
            for (let y = -3; y <= 3; y++) moves.push([x * 0.15 * step, y * 0.15 * step]);
        moves.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
        const bulbs = [];
        for (const { x: from, width } of letters) {
            const columns = Math.max(1, Math.round((width - s * 0.02) / step));
            const rows = Math.round((cap - s * 0.11) / step);
            for (let i = 0; i <= columns; i++)
                for (let j = 0; j <= rows; j++) {
                    const x = left + from + width / 2 + (i - columns / 2) * step;
                    const y = top + s * 0.055 + (j * (cap - s * 0.11)) / rows;
                    const move = moves.find(([dx, dy]) => isFree(x + dx, y + dy));
                    if (!move) continue;
                    const one = [x + move[0], y + move[1]];
                    if (bulbs.every(([a, b]) => Math.hypot(a - one[0], b - one[1]) > step * 0.72))
                        bulbs.push(one);
                }
        }
        return { bulbs, r };
    }

    const EFFECTS = {
        gold: metal(
            [
                [0, '#8a5a22'],
                [0.16, '#d9a958'],
                [0.4, '#fff1cd'],
                [0.5, '#e3b56a'],
                [0.56, '#93602a'],
                [0.8, '#e9c384'],
                [1, '#a06d31'],
            ],
            '#fff6dd',
            '#4f3111',
            0.75
        ),

        steel: metal(
            [
                [0, '#5d6670'],
                [0.2, '#c4ccd4'],
                [0.44, '#ffffff'],
                [0.5, '#8f9aa5'],
                [0.55, '#47505a'],
                [0.8, '#cfd6dc'],
                [1, '#79838d'],
            ],
            '#ffffff',
            '#20262c',
            0.9
        ),

        bulbs(tools) {
            const { pen, u, s, shade, mask, tint, edge, left, wide } = tools;
            const box = tint(mask, '#1b1512');
            const above = edge(0, 1.4 * u, '#a98462');
            const below = edge(0, -1.4 * u, '#4d3829');
            const { bulbs, r } = bulbsOf(tools);
            const bulb = sheet(64, 64);
            const c = bulb.getContext('2d');
            const glow = c.createRadialGradient(32, 32, 0, 32, 32, 32);
            glow.addColorStop(0, '#fffdf4');
            glow.addColorStop(0.24, '#ffeec9');
            glow.addColorStop(0.34, 'rgba(255,196,112,.62)');
            glow.addColorStop(1, 'rgba(255,150,60,0)');
            c.fillStyle = glow;
            c.fillRect(0, 0, 64, 64);
            return {
                draw(t) {
                    pen.drawImage(shade, 0, 4 * u);
                    for (const part of [box, below, above]) pen.drawImage(part, 0, 0);
                    pen.globalCompositeOperation = 'lighter';
                    bulbs.forEach(([x, y], i) => {
                        // They come on from left to right, and then light runs through them
                        const lit = clamp((t - ((x - left) / wide) * 1.4) * 6);
                        if (!lit) return;
                        const wave = 0.5 + 0.5 * Math.sin(((x + y * 0.6) / s) * 3.2 - t * 3.4);
                        const old = noise(i) > 0.985 && noise(Math.floor(t * 9) + i) > 0.5;
                        pen.globalAlpha = lit * (0.78 + 0.22 * wave) * (old ? 0.35 : 1);
                        const large = r * (7.6 + wave * 1.4);
                        pen.drawImage(bulb, x - large / 2, y - large / 2, large, large);
                    });
                    pen.globalAlpha = 1;
                    pen.globalCompositeOperation = 'source-over';
                },
            };
        },

        backlit(tools) {
            const { pen, u, s, mask, tint, edge, soft, colours } = tools;
            const warm = [255, 225, 190];
            const wall = soft(mask, rgb(mix(colours[0], warm, 0.35), 0.95), s * 0.3);
            const near = soft(mask, rgb(mix(colours[0], [255, 238, 214], 0.8)), s * 0.1);
            const body = tint(mask, '#080707');
            const rim = edge(0, 1.1 * u, 'rgba(255,255,255,.34)');
            return {
                draw(t) {
                    // The tube needs a moment
                    const starts = t < 0.9 && noise(Math.floor(t * 24)) < 0.45;
                    pen.globalCompositeOperation = 'lighter';
                    pen.globalAlpha = starts ? 0.2 : 0.9 + 0.1 * Math.sin(t * 0.9);
                    pen.drawImage(wall, 0, 0);
                    pen.drawImage(wall, 0, 0);
                    pen.drawImage(near, 0, 0);
                    pen.globalAlpha = 1;
                    pen.globalCompositeOperation = 'source-over';
                    pen.drawImage(body, 0, 0);
                    pen.drawImage(rim, 0, 0);
                },
            };
        },

        film(tools) {
            const { pen, u, shade, inside, edge, colours, art, wide, cap, left, top, W, H } = tools;
            const rim = edge(0, 1.2 * u, 'rgba(255,255,255,.55)');
            return {
                isStill: () => !art,
                draw(t) {
                    pen.drawImage(shade, 0, 3 * u);
                    const letters = inside(c => {
                        c.fillStyle = rgb(mix(colours[0], WHITE, 0.3));
                        c.fillRect(0, 0, W, H);
                        if (art) {
                            const width = wide * 1.9;
                            const height = (width / art.naturalWidth) * art.naturalHeight;
                            const x = left - (width - wide) * (0.5 + 0.5 * Math.sin(t / 7));
                            const y = top - (height - cap) * (0.38 + 0.14 * Math.sin(t / 5));
                            c.drawImage(art, x, y, width, height);
                            // Once more as light: a dark film has to be read as well
                            c.globalCompositeOperation = 'lighter';
                            c.globalAlpha = 0.5;
                            c.drawImage(art, x, y, width, height);
                            c.globalAlpha = 1;
                        }
                        c.globalCompositeOperation = 'lighter';
                        c.fillStyle = 'rgba(255,255,255,.24)';
                        c.fillRect(0, 0, W, H);
                        c.globalCompositeOperation = 'source-over';
                        c.drawImage(rim, 0, 0);
                    });
                    pen.drawImage(letters, 0, 0);
                },
            };
        },

        flare(tools) {
            const { pen, u, s, shade, mask, tint, soft, left, top, cap, W, H } = tools;
            const white = tint(mask, '#f4f7fb');
            const glow = soft(mask, 'rgba(150,196,255,1)', s * 0.07);
            const light = sheet(W, H).getContext('2d');
            const y = top + cap / 2;
            const spot = (c, r, stops) => {
                const fill = c.createRadialGradient(0, 0, 0, 0, 0, r);
                stops.forEach(([at, colour]) => fill.addColorStop(at, colour));
                c.fillStyle = fill;
                c.fillRect(-r, -r, r * 2, r * 2);
            };
            return {
                isStill: restsBetween(14, 6),
                draw(t) {
                    pen.drawImage(shade, 0, 3 * u);
                    pen.drawImage(white, 0, 0);
                    const part = nowAndThen(t, 14, 6);
                    if (part <= 0 || part >= 1) return;
                    const strength = Math.sin(part * Math.PI);
                    const x = left * 0.2 + (W - left * 0.4) * (1 - Math.pow(1 - part, 2));
                    // The letters light up where it passes
                    light.globalCompositeOperation = 'source-over';
                    light.clearRect(0, 0, W, H);
                    light.save();
                    light.translate(x, y);
                    spot(light, s * 1.5, [
                        [0, `rgba(255,255,255,${strength})`],
                        [1, 'rgba(255,255,255,0)'],
                    ]);
                    light.restore();
                    light.globalCompositeOperation = 'source-in';
                    light.drawImage(glow, 0, 0);
                    pen.globalCompositeOperation = 'lighter';
                    pen.drawImage(light.canvas, 0, 0);
                    pen.drawImage(light.canvas, 0, 0);
                    pen.save();
                    pen.translate(x, y);
                    for (const [long, high, a] of [
                        [W * 0.62, 1.1, 1],
                        [W * 0.5, 5, 0.42],
                        [W * 0.3, 15, 0.2],
                    ]) {
                        pen.save();
                        pen.scale(long, high * u);
                        spot(pen, 1, [
                            [0, `rgba(214,234,255,${a * strength})`],
                            [0.35, `rgba(82,150,255,${a * strength * 0.55})`],
                            [1, 'rgba(30,90,255,0)'],
                        ]);
                        pen.restore();
                    }
                    spot(pen, s * 0.5, [
                        [0, `rgba(255,255,255,${strength * 0.9})`],
                        [0.16, `rgba(190,220,255,${strength * 0.45})`],
                        [1, 'rgba(60,120,255,0)'],
                    ]);
                    pen.restore();
                    pen.globalCompositeOperation = 'source-over';
                },
            };
        },

        flap(tools) {
            const { pen, u, s, type, letters, wide, cap, top, base, W } = tools;
            const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
            const width = Math.max(...letters.map(one => one.width)) + s * 0.15;
            const between = s * 0.045;
            const all = letters.length * (width + between) - between;
            const fit = Math.min(1, (wide + s * 0.5) / all);
            const first = (W - all) / 2;
            const high = cap * 1.34;
            const up = top - cap * 0.17;
            const middle = up + high / 2;
            const EACH = 0.085;
            const endOf = i => 0.5 + i * 0.16;
            const last = endOf(letters.length - 1);
            /** The letter that is n turns before the right one */
            const before = (char, n) => {
                const at = LETTERS.indexOf(char.toUpperCase());
                return n <= 0 || at < 0 ? char : LETTERS[(at - (n % 26) + 26) % 26];
            };
            const plate = x => {
                pen.beginPath();
                if (pen.roundRect) pen.roundRect(x, up, width, high, s * 0.045);
                else pen.rect(x, up, width, high);
                pen.fill();
            };
            const half = (char, x, isLower, turned, dark) => {
                pen.save();
                pen.translate(0, middle);
                pen.scale(1, Math.max(0.001, turned));
                pen.translate(0, -middle);
                pen.beginPath();
                pen.rect(x - 2, isLower ? middle : up - 2, width + 4, high / 2 + 2);
                pen.clip();
                const fill = pen.createLinearGradient(0, up, 0, up + high);
                fill.addColorStop(0, '#34343a');
                fill.addColorStop(0.49, '#1c1c20');
                fill.addColorStop(0.51, '#29292e');
                fill.addColorStop(1, '#131316');
                pen.fillStyle = fill;
                plate(x);
                pen.font = type;
                pen.textAlign = 'center';
                pen.fillStyle = '#f5efe3';
                pen.fillText(char, x + width / 2, base);
                if (dark) {
                    pen.fillStyle = `rgba(0,0,0,${dark})`;
                    pen.fillRect(x, up, width, high);
                }
                pen.restore();
            };
            return {
                isStill: t => t % 60 > last + 0.2,
                draw(time) {
                    const t = time % 60;
                    pen.save();
                    pen.translate(W / 2, middle);
                    pen.scale(fit, fit);
                    pen.translate(-W / 2, -middle);
                    letters.forEach(({ char }, i) => {
                        if (!char.trim()) return;
                        const x = first + i * (width + between);
                        const left = Math.max(0, (endOf(i) - t) / EACH);
                        const n = Math.ceil(left);
                        const part = n - left;
                        const [shown, next] = [before(char, n), before(char, n - 1)];
                        pen.save();
                        pen.shadowColor = 'rgba(0,0,0,.65)';
                        pen.shadowBlur = s * 0.08;
                        pen.shadowOffsetY = s * 0.03;
                        pen.fillStyle = '#111';
                        plate(x);
                        pen.restore();
                        half(n ? next : shown, x, false, 1);
                        half(shown, x, true, 1);
                        const turn = Math.cos(part * Math.PI);
                        if (n && part < 0.5) half(shown, x, false, turn, part * 0.9);
                        else if (n) half(next, x, true, -turn, (1 - part) * 0.9);
                        pen.fillStyle = '#050506';
                        pen.fillRect(x, middle - u * 0.9, width, u * 1.8);
                        pen.fillStyle = 'rgba(255,255,255,.11)';
                        pen.fillRect(x + s * 0.03, up + u * 0.4, width - s * 0.06, u * 0.8);
                    });
                    pen.restore();
                },
            };
        },

        glass(tools) {
            const { pen, u, s, mask, soft, edge, upright, gleam, inside, colours, art } = tools;
            const { wide, left, top, W, H } = tools;
            const bright = edge(1.5 * u, 1.7 * u, '#ffffff');
            const far = edge(-1.3 * u, -1.5 * u, rgb(mix(colours[0], WHITE, 0.45)));
            const thick = soft(bright, '#ffffff', 2.4 * u);
            const glow = soft(mask, rgb(colours[0], 0.75), s * 0.13);
            // Behind thick glass a picture is only colours: small, and then large again
            const behind = art && sheet(28, 16);
            if (behind) behind.getContext('2d').drawImage(art, 0, 0, 28, 16);
            return {
                draw(t) {
                    pen.globalAlpha = 0.55;
                    pen.drawImage(glow, 0, s * 0.06);
                    pen.globalAlpha = 1;
                    const letters = inside(c => {
                        c.fillStyle = rgb(mix(colours[0], WHITE, 0.2), 0.8);
                        c.fillRect(0, 0, W, H);
                        if (behind) {
                            const width = wide * 1.3;
                            const height = width * 0.57;
                            const x = left - wide * 0.15 + Math.sin(t / 6) * wide * 0.1;
                            c.imageSmoothingQuality = 'high';
                            c.drawImage(behind, x, top - height * 0.4, width, height);
                            c.globalCompositeOperation = 'lighter';
                            c.globalAlpha = 0.35;
                            c.drawImage(behind, x, top - height * 0.4, width, height);
                            c.globalAlpha = 1;
                            c.globalCompositeOperation = 'source-over';
                        }
                        c.fillStyle = upright(c, [
                            [0, 'rgba(255,255,255,.62)'],
                            [0.45, 'rgba(255,255,255,.26)'],
                            [0.52, 'rgba(255,255,255,.1)'],
                            [1, 'rgba(255,255,255,.4)'],
                        ]);
                        c.fillRect(0, 0, W, H);
                        for (const part of [thick, far, bright]) c.drawImage(part, 0, 0);
                        gleam(c, nowAndThen(t, 10, 3), 0.55, s * 0.7);
                    });
                    pen.drawImage(letters, 0, 0);
                },
            };
        },

        solid(tools) {
            const { pen, u, s, mask, tint, soft, edge, inside, colours, wide, left, W, H } = tools;
            const DEEP = 26;
            const sides = Array.from({ length: DEEP }, (_, i) =>
                tint(mask, rgb(mix(colours[0], [18, 14, 16], 0.15 + (0.8 * i) / DEEP), 1, 1.05))
            );
            const face = tint(mask, '#fbf6ec');
            const rim = edge(0, 1.1 * u, '#ffffff');
            const floor = soft(mask, 'rgba(0,0,0,.95)', s * 0.09);
            return {
                draw(t) {
                    const turn = Math.sin(t * 0.55) * 0.75;
                    pen.drawImage(floor, turn * s * 0.22, s * 0.3);
                    for (let i = DEEP - 1; i >= 0; i--)
                        pen.drawImage(sides[i], turn * (i + 1) * u * 0.85, (i + 1) * u * 0.82);
                    const letters = inside(c => {
                        c.drawImage(face, 0, 0);
                        const x = left + wide * (0.5 + turn * 0.7);
                        const fill = c.createLinearGradient(x - s * 2.2, 0, x + s * 2.2, 0);
                        fill.addColorStop(0, 'rgba(70,52,44,.26)');
                        fill.addColorStop(0.5, 'rgba(255,255,255,0)');
                        fill.addColorStop(1, 'rgba(70,52,44,.26)');
                        c.fillStyle = fill;
                        c.fillRect(0, 0, W, H);
                        c.drawImage(rim, 0, 0);
                    });
                    pen.drawImage(letters, 0, 0);
                },
            };
        },

        flow(tools) {
            const { pen, u, s, shade, inside, colours, wide, cap, left, top, W, H } = tools;
            const [one, two, three] = colours;
            const streams = [one, two, three]
                .concat([mix(one, WHITE, 0.55), mix(two, WHITE, 0.3), mix(three, WHITE, 0.4)])
                .map(colour => mix(colour, WHITE, 0.16));
            return {
                draw(t) {
                    pen.drawImage(shade, 0, 3 * u);
                    const letters = inside(c => {
                        c.fillStyle = rgb(mix(one, WHITE, 0.25), 1, 1.15);
                        c.fillRect(0, 0, W, H);
                        streams.forEach((colour, i) => {
                            const across = Math.sin(t * (0.21 + i * 0.037) + i * 1.9);
                            const down = Math.cos(t * (0.33 + i * 0.05) + i * 2.4);
                            const x = left + wide * (0.5 + 0.55 * across);
                            const y = top + cap * (0.5 + 0.6 * down);
                            const r = s * (1.25 + 0.3 * Math.sin(t * 0.4 + i));
                            const fill = c.createRadialGradient(x, y, 0, x, y, r);
                            fill.addColorStop(0, rgb(colour, 1, 1.3));
                            fill.addColorStop(0.5, rgb(colour, 0.6, 1.2));
                            fill.addColorStop(1, rgb(colour, 0));
                            c.fillStyle = fill;
                            c.fillRect(0, 0, W, H);
                        });
                    });
                    pen.drawImage(letters, 0, 0);
                },
            };
        },

        spot(tools) {
            const { pen, s, mask, tint, soft, inside, colours, letters } = tools;
            const { space, wide, cap, left, top, W, H } = tools;
            const dim = tint(mask, '#6d665d');
            const lit = tint(mask, '#fffaf0');
            const cast = soft(mask, 'rgba(0,0,0,.9)', s * 0.035);
            const lamp = mix(colours[0], [255, 226, 184], 0.6);
            const y = top + cap / 2;
            const r = s * 1.75;
            return {
                draw(t) {
                    const x = W / 2 + Math.sin(t * 0.5) * wide * 0.42;
                    const wall = pen.createRadialGradient(x, y, 0, x, y, r);
                    [0.5, 0.3, 0.1, 0].forEach((a, i) =>
                        wall.addColorStop([0, 0.3, 0.6, 1][i], rgb(lamp, a))
                    );
                    pen.save();
                    pen.translate(0, y);
                    pen.scale(1, 0.5);
                    pen.translate(0, -y);
                    pen.fillStyle = wall;
                    pen.fillRect(0, y - H, W, H * 2);
                    pen.restore();
                    // A shadow falls away from the lamp
                    pen.globalAlpha = 0.75;
                    for (const { x: from, width } of letters) {
                        const away = clamp((left + from + width / 2 - x) / wide, -1, 1);
                        const [at, long] = [left + from - space / 2, width + space];
                        pen.drawImage(
                            cast,
                            at,
                            0,
                            long,
                            H,
                            at + away * s * 0.42,
                            s * 0.07,
                            long,
                            H
                        );
                    }
                    pen.globalAlpha = 1;
                    pen.drawImage(dim, 0, 0);
                    const bright = inside(c => {
                        const fill = c.createRadialGradient(x, y, s * 0.5, x, y, r);
                        fill.addColorStop(0, '#fff');
                        fill.addColorStop(1, 'rgba(255,255,255,0)');
                        c.fillStyle = fill;
                        c.fillRect(0, 0, W, H);
                        c.globalCompositeOperation = 'source-in';
                        c.drawImage(lit, 0, 0);
                    });
                    pen.drawImage(bright, 0, 0);
                },
            };
        },

        dust(tools) {
            const { pen, u, s, mask, tint, soft, isInk, colours, wide, cap, left, top } = tools;
            const grains = [];
            for (let i = 0; grains.length < 1800 && i < 40000; i++) {
                const [x, y] = [left + noise(i) * wide, top + noise(i + 0.37) * cap];
                if (isInk(x, y)) grains.push([x, y, noise(i + 7.1), noise(i + 3.3)]);
            }
            // By colour: changing it for every grain takes longer than drawing them
            grains.sort((a, b) => a[2] - b[2]);
            const white = tint(mask, '#fff4e2');
            const halo = soft(mask, rgb(mix(colours[0], [255, 200, 140], 0.5)), s * 0.1);
            const warm = rgb(mix(colours[0], [255, 214, 160], 0.6));
            const EVERY = 45;
            return {
                draw(time) {
                    const t = time % EVERY;
                    const there = clamp((t - 0.2) / 3.2);
                    const away = clamp((t - EVERY + 2.2) / 2);
                    const full = clamp((t - 2.6) / 1.1) * (1 - clamp((t - EVERY + 2.5) / 0.8));
                    pen.globalAlpha = full * 0.55;
                    pen.globalCompositeOperation = 'lighter';
                    pen.drawImage(halo, 0, 0);
                    pen.globalAlpha = full;
                    pen.globalCompositeOperation = 'source-over';
                    pen.drawImage(white, 0, 0);
                    pen.globalCompositeOperation = 'lighter';
                    const isFull = full >= 1;
                    let colour = '';
                    grains.forEach(([x, y, a, b], i) => {
                        // Once it is a text only a few of them still glitter
                        if (isFull && i % 7) return;
                        const come = 1 - Math.pow(1 - clamp(there * 1.5 - a * 0.5), 3);
                        const late = clamp(away * 1.6 - ((x - left) / wide) * 0.6);
                        const gone = Math.pow(late, 1.6);
                        const glitter = 0.35 + 0.65 * Math.abs(Math.sin(t * (1 + a) + b * 20));
                        const alpha = clamp(come * 1.3) * (1 - gone) * glitter;
                        if (alpha < 0.02) return;
                        const far = (1 - come) * s * 2.4;
                        const size = u * (0.9 + b * 1.3);
                        const px = x + Math.cos(b * TURN + t * 0.5) * far * 1.5;
                        const py = y + Math.sin(a * TURN + t * 0.6) * far * 0.5;
                        const needed = a > 0.5 ? '#fff' : warm;
                        if (needed !== colour) pen.fillStyle = colour = needed;
                        pen.globalAlpha = alpha;
                        pen.fillRect(
                            px + gone * s * (1 + a * 2.2) - size / 2,
                            py - gone * s * (0.3 + b * 0.7) - size / 2,
                            size,
                            size
                        );
                    });
                    pen.globalAlpha = 1;
                    pen.globalCompositeOperation = 'source-over';
                },
            };
        },
    };

    /* ------------------------------------ In the page ---------------------------------------- */

    const isCalm = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    // Everything has come by then, and nothing is on its way out
    const CALM_MOMENT = 6;
    let shown = null;
    let frame = 0;

    function drawAt(one, t) {
        const isStill = !!one.effect.isStill?.(t);
        if (isStill && one.wasStill) return;
        one.wasStill = isStill;
        one.pen.setTransform(1, 0, 0, 1, 0, 0);
        one.pen.clearRect(0, 0, one.canvas.width, one.canvas.height);
        one.effect.draw(t);
    }

    function run(now) {
        frame = 0;
        if (!shown?.canvas.isConnected) return;
        if (!window.__posterramaPoweredOff) drawAt(shown, Math.max(0, now - shown.since) / 1000);
        frame = requestAnimationFrame(run);
    }

    /** Where the letters of the real text stand: the drawn ones go exactly there */
    function place({ canvas, tools, ratio }, host) {
        const foot = document.createElement('i');
        foot.style.cssText = 'display:inline-block;width:0;height:0';
        host.appendChild(foot);
        const line = foot.offsetTop + foot.offsetHeight;
        foot.remove();
        canvas.style.cssText = [
            `width:${tools.W / ratio}px`,
            `height:${tools.H / ratio}px`,
            `left:${(host.offsetWidth - tools.W / ratio) / 2}px`,
            `top:${line - tools.base / ratio}px`,
        ].join(';');
    }

    /**
     * Draw the text of this element.
     * @param {HTMLElement} host - Has the text in its own letters and size
     * @param {{name: string, poster?: HTMLImageElement|false, art?: HTMLImageElement|false}} wish
     */
    function dress(host, { name, poster, art }) {
        const make = EFFECTS[name];
        const text = host.dataset.text || host.textContent;
        if (!make || !text.trim()) return false;
        const style = window.getComputedStyle(host);
        const size = parseFloat(style.fontSize) || 0;
        if (!size) return false;
        const written = {
            uppercase: text.toUpperCase(),
            lowercase: text.toLowerCase(),
        }[style.textTransform];
        const ratio = Math.min(2, window.devicePixelRatio || 1);
        const tools = makeTools({
            text: name === 'flap' ? text.toUpperCase() : written || text,
            font: px => `${style.fontStyle} ${style.fontWeight} ${px}px ${style.fontFamily}`,
            size,
            gap: parseFloat(style.letterSpacing) || size * 0.03,
            ratio,
            colours: coloursOf(poster),
            art: art || null,
        });
        const { canvas, pen } = tools;
        const next = { canvas, pen, tools, ratio, effect: make(tools), since: performance.now() };
        canvas.className = 'lettering';
        canvas.setAttribute('aria-hidden', 'true');
        place(next, host);
        const old = shown;
        shown = next;
        drawAt(next, isCalm() ? CALM_MOMENT : 0);
        host.appendChild(canvas);
        if (old && old.canvas !== canvas) leave(old.canvas, host);
        if (old?.canvas.parentElement === host)
            canvas.animate?.([{ opacity: 0 }, {}], { duration: 700, easing: 'ease-out' });
        if (!isCalm() && !frame) frame = requestAnimationFrame(run);
        return true;
    }

    function leave(canvas, host) {
        const gone = () => canvas.remove();
        if (canvas.parentElement !== host || !canvas.animate) return gone();
        canvas
            .animate([{}, { opacity: 0 }], { duration: 700, fill: 'forwards' })
            .finished.then(gone, gone);
    }

    window.PosterramaLettering = {
        names: Object.keys(EFFECTS),
        dress,
        /** The same text in a new element goes on where it was */
        keep(host) {
            if (!shown) return false;
            host.appendChild(shown.canvas);
            if (!isCalm() && !frame) frame = requestAnimationFrame(run);
            return true;
        },
        /** A copy of an element has empty canvases */
        copyTo(copy) {
            const empty = copy.querySelector('canvas.lettering');
            if (empty && shown) empty.getContext('2d').drawImage(shown.canvas, 0, 0);
        },
        stop() {
            cancelAnimationFrame(frame);
            frame = 0;
            shown?.canvas.remove();
            shown = null;
        },
    };
})();
