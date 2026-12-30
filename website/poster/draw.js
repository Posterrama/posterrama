// The tools of every style. A poster is 1000 by 1500 wide units, whatever its size in pixels.
export const W = 1000;
export const H = 1500;

export function canvas(width, height) {
    const made = document.createElement('canvas');
    made.width = Math.max(1, Math.round(width));
    made.height = Math.max(1, Math.round(height));
    return made;
}
/** A layer of the poster, drawn in units */
export function layer(k) {
    const made = canvas(W * k, H * k);
    const g = made.getContext('2d');
    g.scale(k, k);
    return g;
}
export const clamp = (value, from = 0, to = 1) => Math.min(to, Math.max(from, value));
export function random(seed) {
    let a = seed * 7919 + 13;
    return () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
const parts = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
export const rgba = (hex, alpha = 1) => `rgba(${parts(hex).join(',')},${alpha})`;

/** Gradients, with stops as [place, colour] */
export function down(g, stops, from = 0, to = H) {
    const made = g.createLinearGradient(0, from, 0, to);
    for (const [at, colour] of stops) made.addColorStop(at, colour);
    return made;
}
export function round(g, x, y, radius, stops, inner = 0) {
    const made = g.createRadialGradient(x, y, inner, x, y, radius);
    for (const [at, colour] of stops) made.addColorStop(at, colour);
    return made;
}
export function fill(g, style, x = 0, y = 0, w = W, h = H) {
    g.fillStyle = style;
    g.fillRect(x, y, w, h);
}
export function glow(g, x, y, radius, colour, alpha = 1, mode = 'screen') {
    g.save();
    g.globalCompositeOperation = mode;
    fill(
        g,
        round(g, x, y, radius, [
            [0, rgba(colour, alpha)],
            [0.35, rgba(colour, alpha * 0.45)],
            [0.7, rgba(colour, alpha * 0.1)],
            [1, rgba(colour, 0)],
        ]),
        x - radius,
        y - radius,
        radius * 2,
        radius * 2
    );
    g.restore();
}

/** Soft, also in browsers whose canvas has no filters: small, and large again, a few times */
export function soften(source, amount) {
    let from = source;
    let w = source.width;
    let h = source.height;
    const least = Math.max(2, w / amount);
    while (w > least * 2) {
        const next = canvas((w /= 2), (h /= 2));
        const g = next.getContext('2d');
        g.imageSmoothingQuality = 'high';
        g.drawImage(from, 0, 0, next.width, next.height);
        from = next;
    }
    while (w < source.width) {
        const next = canvas(
            (w = Math.min(source.width, w * 2)),
            (h = Math.min(source.height, h * 2))
        );
        const g = next.getContext('2d');
        g.imageSmoothingQuality = 'high';
        g.drawImage(from, 0, 0, next.width, next.height);
        from = next;
    }
    return from;
}

/** Changes every pixel: (light 0..1, r, g, b, x 0..1, y 0..1) => [r, g, b] or [r, g, b, alpha] */
export function regrade(source, change) {
    const made = canvas(source.width, source.height);
    const g = made.getContext('2d', { willReadFrequently: true });
    g.drawImage(source, 0, 0);
    const all = g.getImageData(0, 0, made.width, made.height);
    const { data } = all;
    for (let i = 0, p = 0; i < data.length; i += 4, p++) {
        if (!data[i + 3]) continue;
        const [r, gr, b] = [data[i], data[i + 1], data[i + 2]];
        const light = (r * 0.299 + gr * 0.587 + b * 0.114) / 255;
        const out = change(
            light,
            r,
            gr,
            b,
            (p % made.width) / made.width,
            Math.floor(p / made.width) / made.height
        );
        data[i] = out[0];
        data[i + 1] = out[1];
        data[i + 2] = out[2];
        if (out.length > 3) data[i + 3] *= out[3];
    }
    g.putImageData(all, 0, 0);
    return made;
}
/** From dark to light through these colours */
export function ramp(colours) {
    const all = colours.map(parts);
    return light => {
        const at = clamp(light) * (all.length - 1);
        const i = Math.min(all.length - 2, Math.floor(at));
        return [0, 1, 2].map(c => all[i][c] + (all[i + 1][c] - all[i][c]) * (at - i));
    };
}
export const contrast = (light, much = 1.4, middle = 0.5) =>
    clamp((light - middle) * much + middle);

/** The shape of something in one colour */
export function shape(source, colour) {
    const made = canvas(source.width, source.height);
    const g = made.getContext('2d');
    g.drawImage(source, 0, 0);
    g.globalCompositeOperation = 'source-in';
    g.fillStyle = colour;
    g.fillRect(0, 0, made.width, made.height);
    return made;
}
/** Light that falls on the edge of somebody from one side, as from a lamp behind */
export function rim(source, colour, dx, dy, blur = 6, strength = 1) {
    const edge = shape(source, colour);
    const g = edge.getContext('2d');
    const other = soften(shape(source, '#000000'), blur);
    g.globalCompositeOperation = 'destination-out';
    g.drawImage(other, dx, dy);
    const made = canvas(source.width, source.height);
    const m = made.getContext('2d');
    m.drawImage(source, 0, 0);
    m.globalCompositeOperation = 'source-atop';
    m.globalAlpha = strength;
    m.drawImage(edge, 0, 0);
    m.globalCompositeOperation = 'lighter';
    m.globalAlpha = strength * 0.55;
    m.globalCompositeOperation = 'source-atop';
    m.drawImage(soften(edge, 10), 0, 0);
    return made;
}

/**
 * Where somebody stands on the poster. Who is cut off by the edge of the photo is never shown with
 * that straight edge: it goes to the edge of the poster, or fades away.
 */
export function place(d, { wide = 0.9, top = 0.24, until = 0.86 } = {}) {
    const { box } = d;
    // Of some stars only the head is there: smaller, or the title hides the mouth
    let s = (wide * W * (d.close || 1)) / box.w;
    // A little further than the edge, so that neither its light nor its movement shows where it ends
    if (box.left && box.right) s = Math.max(s, (W + 80) / box.w);
    // Cut off on one side: then the other is often the face, and that stays on the poster
    else if (box.left || box.right) s = Math.min(s, (W + 5) / box.w);
    let y = top * H;
    if (box.bottom) {
        const wanted = until * H;
        if (y + box.h * s < wanted) s = Math.min(s * 1.22, (wanted - y) / box.h);
        if (y + box.h * s < wanted) y = wanted - box.h * s;
    } else s = Math.min(s, ((until - top) * H) / box.h);
    let x = (W - box.w * s) / 2;
    if (box.left && !box.right) x = Math.min(-40, x);
    if (box.right && !box.left) x = Math.max(W + 40 - box.w * s, x);
    return {
        x: x - box.x * s,
        y: y - box.y * s,
        s,
        left: x,
        top: y,
        wide: box.w * s,
        high: box.h * s,
    };
}
export function stand(g, picture, at) {
    g.imageSmoothingQuality = 'high';
    g.drawImage(picture, at.x, at.y, picture.width * at.s, picture.height * at.s);
}
/** Lets a layer disappear downwards */
export function fade(g, from, to) {
    g.save();
    g.globalCompositeOperation = 'destination-out';
    fill(
        g,
        down(
            g,
            [
                [0, 'rgba(0,0,0,0)'],
                [0.5, 'rgba(0,0,0,0.55)'],
                [1, 'rgba(0,0,0,1)'],
            ],
            from,
            to
        ),
        0,
        from,
        W,
        H - from
    );
    g.restore();
}

/* ---- Letters ---- */

export function spaced(g, space) {
    if ('letterSpacing' in g) g.letterSpacing = `${space}px`;
}
/** The largest letters that fit, in as many lines as wanted. Longer words never leave the poster. */
export function fit(
    g,
    text,
    font,
    { width = 880, height = 400, most = 3, size = 400, line = 0.9, space = 0 }
) {
    const words = text.trim().split(/\s+/);
    const measure = (lines, px) => {
        g.font = font(px);
        spaced(g, space * px);
        return Math.max(...lines.map(one => g.measureText(one).width - space * px));
    };
    let best = null;
    const ways = Math.min(most, words.length);
    for (let count = 1; count <= ways; count++) {
        // Every way to divide the words over so many lines
        const divide = (rest, left) =>
            left === 1
                ? [[rest.join(' ')]]
                : rest
                      .slice(0, rest.length - left + 1)
                      .flatMap((_, i) =>
                          divide(rest.slice(i + 1), left - 1).map(more => [
                              rest.slice(0, i + 1).join(' '),
                              ...more,
                          ])
                      );
        const all = words.length > 9 ? [divide(words, count)[0]] : divide(words, count);
        for (const lines of all) {
            const px = Math.min(size, height / (count * line), (100 * width) / measure(lines, 100));
            if (!best || px > best.px * 1.04) best = { lines, px };
        }
    }
    g.font = font(best.px);
    spaced(g, space * best.px);
    return { ...best, step: best.px * line, high: best.px * line * best.lines.length };
}
export function write(g, set, x, y, draw = (line, a, b) => g.fillText(line, a, b)) {
    set.lines.forEach((line, i) => draw(line, x, y + i * set.step, i));
}

/** The small letters at the bottom, with everybody in it */
export function billing(
    g,
    d,
    y,
    { colour = '#ffffff', soft = 0.62, width = 820, font = "'League Gothic'" } = {}
) {
    const [first = 'Nobody You Know', ...rest] = d.names;
    const last = d.names.at(-1) || first;
    const some = i => d.names[i % Math.max(1, d.names.length)] || first;
    const pieces = [
        ['a', 0],
        ['living room', 1],
        ['production', 0],
        [first, 1],
        ...(rest.length
            ? [
                  ['with', 0],
                  ...rest.flatMap((one, i) =>
                      i
                          ? [
                                ['and', 0],
                                [one, 1],
                            ]
                          : [[one, 1]]
                  ),
              ]
            : []),
        ['in', 0],
        [d.title, 1],
        ['snacks by', 0],
        [some(1), 1],
        ['stunts by', 0],
        [some(2), 1],
        ['directed by', 0],
        [last, 1],
    ].map(([text, large]) => ({ text: String(text).toUpperCase(), large }));
    const size = 34;
    const set = one => {
        g.font = `400 ${one.large ? size : size * 0.62}px ${font}, Impact, sans-serif`;
        spaced(g, one.large ? 1.4 : 1);
    };
    for (const one of pieces) {
        set(one);
        one.width = g.measureText(one.text).width;
    }
    const lines = [[]];
    let wide = 0;
    for (const one of pieces) {
        if (wide + one.width > width && lines.at(-1).length) {
            lines.push([]);
            wide = 0;
        }
        lines.at(-1).push(one);
        wide += one.width + 9;
    }
    g.save();
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.fillStyle = colour;
    lines.slice(0, 4).forEach((line, i) => {
        let x = (W - line.reduce((sum, one) => sum + one.width + 9, -9)) / 2;
        for (const one of line) {
            set(one);
            g.globalAlpha = one.large ? soft + 0.22 : soft;
            g.fillText(one.text, x, y + i * 39);
            x += one.width + 9;
        }
    });
    g.restore();
    spaced(g, 0);
    return Math.min(4, lines.length) * 39;
}
export function line(
    g,
    text,
    y,
    font,
    { colour = '#fff', space = 0, align = 'center', x = W / 2, width = 880, alpha = 1 } = {}
) {
    if (!text) return;
    g.save();
    let px = Number(/(\d+(?:\.\d+)?)px/.exec(font)[1]);
    const at = size => font.replace(/\d+(?:\.\d+)?px/, `${size}px`);
    g.font = at(px);
    spaced(g, space);
    const wide = g.measureText(text).width;
    if (wide > width) {
        px *= width / wide;
        g.font = at(px);
        spaced(g, (space * width) / wide);
    }
    g.textAlign = align;
    g.globalAlpha = alpha;
    g.fillStyle = colour;
    g.fillText(text, x + (align === 'center' ? space / 2 : 0), y);
    g.restore();
    spaced(g, 0);
}

/* ---- What gives it life ---- */

let grains = null;
export function grain(g, alpha = 0.1, mode = 'overlay') {
    if (!grains) {
        grains = canvas(320, 320);
        const n = grains.getContext('2d');
        const all = n.createImageData(320, 320);
        const next = random(5);
        for (let i = 0; i < all.data.length; i += 4) {
            const value = 128 + (next() + next() + next() - 1.5) * 150;
            all.data.set([value, value, value, 255], i);
        }
        n.putImageData(all, 0, 0);
    }
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = mode;
    g.globalAlpha = alpha;
    g.fillStyle = g.createPattern(grains, 'repeat');
    g.fillRect(0, 0, g.canvas.width, g.canvas.height);
    g.restore();
}
/** Clouds of soft light, as mist or as the sky */
export function mist(
    g,
    seed,
    colours,
    { count = 24, top = 0, bottom = H, size = 420, alpha = 0.2, mode = 'screen' } = {}
) {
    const next = random(seed);
    for (let i = 0; i < count; i++)
        glow(
            g,
            next() * W * 1.2 - W * 0.1,
            top + next() * (bottom - top),
            size * (0.4 + next() * 0.8),
            colours[Math.floor(next() * colours.length)],
            alpha * (0.4 + next() * 0.6),
            mode
        );
}
export function rays(
    g,
    x,
    y,
    colour,
    { count = 26, alpha = 0.12, length = 1700, seed = 3, spread = 0.08 } = {}
) {
    const next = random(seed);
    g.save();
    g.globalCompositeOperation = 'screen';
    for (let i = 0; i < count; i++) {
        const angle = next() * Math.PI * 2;
        const half = spread * (0.15 + next() * 0.85);
        const paint = round(g, x, y, length, [
            [0, rgba(colour, alpha * (0.3 + next() * 0.7))],
            [1, rgba(colour, 0)],
        ]);
        g.fillStyle = paint;
        g.beginPath();
        g.moveTo(x, y);
        g.lineTo(x + Math.cos(angle - half) * length, y + Math.sin(angle - half) * length);
        g.lineTo(x + Math.cos(angle + half) * length, y + Math.sin(angle + half) * length);
        g.fill();
    }
    g.restore();
}
export function sparks(
    g,
    seed,
    colour,
    { count = 90, top = 300, bottom = H, size = 3.2, away = 1 } = {}
) {
    const next = random(seed);
    g.save();
    g.globalCompositeOperation = 'lighter';
    for (let i = 0; i < count; i++) {
        const [x, y] = [next() * W, top + next() * (bottom - top)];
        const r = size * (0.3 + next() * next() * 2.4) * away;
        glow(g, x, y, r * 5, colour, 0.5 * next() + 0.15, 'lighter');
        g.globalAlpha = 0.5 + next() * 0.5;
        g.fillStyle = '#fff3dc';
        g.beginPath();
        g.ellipse(x, y, r * 0.55, r * 0.9, next() * 3, 0, 7);
        g.fill();
        g.globalAlpha = 1;
    }
    g.restore();
}
export function stars(g, seed, count = 500, bottom = H) {
    const next = random(seed);
    g.save();
    for (let i = 0; i < count; i++) {
        const r = 0.4 + next() ** 8 * 3.4;
        const [x, y] = [next() * W, next() * bottom];
        g.globalAlpha = 0.25 + next() * 0.75;
        g.fillStyle = ['#ffffff', '#cfe1ff', '#ffe3c4'][Math.floor(next() * 3)];
        g.beginPath();
        g.arc(x, y, r, 0, 7);
        g.fill();
        if (r > 1.9) glow(g, x, y, r * 9, '#bcd3ff', 0.5);
    }
    g.restore();
}
/** Dots as in an old newspaper: the darker, the larger. In units, sharp at every size. */
export function halftone(
    g,
    picture,
    at,
    colour,
    { step = 9, angle = 0.35, much = 1.35, middle = 0.5, most = 0.78 } = {}
) {
    const wide = Math.ceil((picture.width * at.s) / 4);
    const high = Math.ceil((picture.height * at.s) / 4);
    const small = canvas(wide, high);
    const s = small.getContext('2d', { willReadFrequently: true });
    s.drawImage(picture, 0, 0, wide, high);
    const { data } = s.getImageData(0, 0, wide, high);
    g.save();
    g.fillStyle = colour;
    g.beginPath();
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const reach = Math.ceil((W + H) / step);
    for (let a = -reach; a < reach; a++)
        for (let b = -reach; b < reach; b++) {
            const x = (a * cos - b * sin) * step + W / 2;
            const y = (a * sin + b * cos) * step + H / 2;
            if (x < -step || x > W + step || y < -step || y > H + step) continue;
            const px = Math.round((x - at.x) / 4);
            const py = Math.round((y - at.y) / 4);
            if (px < 0 || py < 0 || px >= wide || py >= high) continue;
            const i = (py * wide + px) * 4;
            if (data[i + 3] < 110) continue;
            const light = (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114) / 255;
            const r = Math.sqrt(1 - contrast(light, much, middle)) * step * most;
            if (r < 0.4) continue;
            g.moveTo(x + r, y);
            g.arc(x, y, r, 0, 7);
        }
    g.fill();
    g.restore();
}
