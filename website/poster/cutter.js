// The worker of cut.js. MODNet (Apache 2.0) says how much of every pixel is somebody, in small; the
// rest makes that sharp again along the edges of the real photo.
import * as ort from './ort/ort.wasm.min.mjs';

const HERE = ['localhost', '127.0.0.1'].includes(self.location.hostname);
const FROM = HERE
    ? new URL('./files/', import.meta.url).href
    : 'https://download.posterrama.app/poster-maker/';
const FILES = {
    'ort-wasm-simd-threaded.wasm': [
        14848852,
        '4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d',
    ],
    'modnet.onnx': [25888640, '07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9'],
};
const TOTAL = Object.values(FILES).reduce((sum, [size]) => sum + size, 0);

/** One file, from an earlier visit or from the internet */
async function get(name, tell) {
    const [size, sum] = FILES[name];
    // Not there in a private window of some browsers
    const store = await self.caches?.open('poster-maker-1').catch(() => null);
    const kept = await store?.match(FROM + name);
    if (kept) {
        tell(size);
        return kept.arrayBuffer();
    }
    const answer = await fetch(FROM + name).catch(() => null);
    if (!answer?.ok || !answer.body)
        throw new Error('The files for cutting out could not be fetched. Are you online?');
    const all = new Uint8Array(size);
    let at = 0;
    const reader = answer.body.getReader();
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (at + value.length > size) throw new Error('The files for cutting out are not right');
        all.set(value, at);
        at += value.length;
        tell(value.length);
    }
    const mark = [...new Uint8Array(await crypto.subtle.digest('SHA-256', all))]
        .map(one => one.toString(16).padStart(2, '0'))
        .join('');
    if (mark !== sum) throw new Error('The files for cutting out are not right');
    await store?.put(FROM + name, new Response(all)).catch(() => {});
    return all.buffer;
}

let opening = null;
function open(tell) {
    opening ||= (async () => {
        let here = 0;
        const more = size => tell((here += size) / TOTAL);
        const [wasm, model] = await Promise.all(Object.keys(FILES).map(name => get(name, more)));
        ort.env.wasm.wasmBinary = wasm;
        ort.env.wasm.wasmPaths = {
            mjs: new URL('./ort/ort-wasm-simd-threaded.mjs', import.meta.url).href,
        };
        // More need a header that GitHub Pages does not send
        ort.env.wasm.numThreads = 1;
        return ort.InferenceSession.create(model, { graphOptimizationLevel: 'all' });
    })();
    // What went wrong once can go right the next time
    opening.catch(() => (opening = null));
    return opening;
}

/** Mean of everything within r pixels, in both directions */
function blur(from, w, h, r) {
    const half = new Float32Array(w * h);
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
        let sum = 0;
        const row = y * w;
        for (let x = 0; x < Math.min(r, w); x++) sum += from[row + x];
        for (let x = 0; x < w; x++) {
            if (x + r < w) sum += from[row + x + r];
            if (x - r - 1 >= 0) sum -= from[row + x - r - 1];
            half[row + x] = sum / (Math.min(w - 1, x + r) - Math.max(0, x - r) + 1);
        }
    }
    const sums = new Float64Array(w);
    for (let y = 0; y < Math.min(r, h); y++) for (let x = 0; x < w; x++) sums[x] += half[y * w + x];
    for (let y = 0; y < h; y++) {
        const count = Math.min(h - 1, y + r) - Math.max(0, y - r) + 1;
        for (let x = 0; x < w; x++) {
            if (y + r < h) sums[x] += half[(y + r) * w + x];
            if (y - r - 1 >= 0) sums[x] -= half[(y - r - 1) * w + x];
            out[y * w + x] = sums[x] / count;
        }
    }
    return out;
}

/** Loose spots go, small holes are filled. Gives how much of the picture is left, 0 to 1. */
function tidy(mask, w, h) {
    const seen = new Uint8Array(w * h);
    const stack = new Int32Array(w * h);
    const areas = [];
    for (let start = 0; start < w * h; start++) {
        if (seen[start]) continue;
        const solid = mask[start] > 0.5;
        const spots = [];
        let edge = false;
        let high = 1;
        stack[0] = start;
        seen[start] = 1;
        while (high) {
            const at = stack[--high];
            spots.push(at);
            const x = at % w;
            const y = (at - x) / w;
            if (!x || !y || x === w - 1 || y === h - 1) edge = true;
            for (const next of [
                x && at - 1,
                x < w - 1 && at + 1,
                y && at - w,
                y < h - 1 && at + w,
            ]) {
                if (next === false || (next === 0 && at !== 1 && at !== w) || seen[next]) continue;
                if (mask[next] > 0.5 !== solid) continue;
                seen[next] = 1;
                stack[high++] = next;
            }
        }
        areas.push({ solid, edge, spots });
    }
    const people = areas.filter(one => one.solid).sort((a, b) => b.spots.length - a.spots.length);
    const largest = people[0]?.spots.length || 0;
    let left = 0;
    for (const one of people) {
        // Two friends next to each other both stay
        if (one.spots.length > largest * 0.12) left += one.spots.length;
        else for (const at of one.spots) mask[at] = 0;
    }
    for (const { solid, edge, spots } of areas)
        if (!solid && !edge && spots.length < largest * 0.05) for (const at of spots) mask[at] = 1;
    return left / (w * h);
}

function larger(mask, w, h, width, height) {
    const out = new Float32Array(width * height);
    for (let y = 0; y < height; y++) {
        const v = Math.min(h - 1, Math.max(0, ((y + 0.5) * h) / height - 0.5));
        const top = Math.floor(v);
        const low = Math.min(h - 1, top + 1);
        for (let x = 0; x < width; x++) {
            const u = Math.min(w - 1, Math.max(0, ((x + 0.5) * w) / width - 0.5));
            const left = Math.floor(u);
            const right = Math.min(w - 1, left + 1);
            const a = mask[top * w + left] * (1 - u + left) + mask[top * w + right] * (u - left);
            const b = mask[low * w + left] * (1 - u + left) + mask[low * w + right] * (u - left);
            out[y * width + x] = a * (1 - v + top) + b * (v - top);
        }
    }
    return out;
}

/** The guided filter of Kaiming He: the edge of the mask moves to the edge in the photo */
function sharpen(mask, pixels, w, h) {
    const light = new Float32Array(w * h);
    for (let i = 0; i < light.length; i++)
        light[i] =
            (pixels[i * 4] * 0.299 + pixels[i * 4 + 1] * 0.587 + pixels[i * 4 + 2] * 0.114) / 255;
    const r = Math.max(2, Math.round(Math.max(w, h) / 190));
    const of = change => blur(Float32Array.from(light, change), w, h, r);
    const [meanLight, meanMask] = [blur(light, w, h, r), blur(mask, w, h, r)];
    const both = of((one, i) => one * mask[i]);
    const square = of(one => one * one);
    const a = new Float32Array(w * h);
    const b = new Float32Array(w * h);
    for (let i = 0; i < a.length; i++) {
        a[i] = (both[i] - meanLight[i] * meanMask[i]) / (square[i] - meanLight[i] ** 2 + 0.0008);
        b[i] = meanMask[i] - a[i] * meanLight[i];
    }
    const [slope, base] = [blur(a, w, h, r), blur(b, w, h, r)];
    for (let i = 0; i < mask.length; i++) {
        const value = Math.min(1, Math.max(0, (slope[i] * light[i] + base[i] - 0.12) / 0.78));
        mask[i] = value * value * (3 - 2 * value);
    }
    return mask;
}

/** Hair keeps no glimpse of the old background: at the edge it takes the colour of what is inside */
function clean(pixels, mask, w, h) {
    const r = Math.max(3, Math.round(Math.max(w, h) / 160));
    const inside = Float32Array.from(mask, one => (one > 0.92 ? 1 : one * one * 0.05));
    const weight = blur(inside, w, h, r);
    for (let c = 0; c < 3; c++) {
        const near = blur(
            Float32Array.from(inside, (one, i) => one * pixels[i * 4 + c]),
            w,
            h,
            r
        );
        for (let i = 0; i < mask.length; i++) {
            if (mask[i] > 0.98 || weight[i] < 0.001) continue;
            const own = mask[i] ** 1.5;
            pixels[i * 4 + c] = pixels[i * 4 + c] * own + (near[i] / weight[i]) * (1 - own);
        }
    }
    for (let i = 0; i < mask.length; i++) pixels[i * 4 + 3] = Math.round(mask[i] * 255);
}

/** How much of every pixel is somebody, 0 to 1 */
async function look(session, { w, h, pixels }) {
    const input = new Float32Array(3 * w * h);
    for (let i = 0; i < w * h; i++)
        for (let c = 0; c < 3; c++) input[c * w * h + i] = pixels[i * 4 + c] / 127.5 - 1;
    const answer = await session.run({
        [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, h, w]),
    });
    return Float32Array.from(answer[session.outputNames[0]].data);
}

async function cut({ looks, large, width, height }, tell) {
    const session = await open(tell);
    const [{ w, h }] = looks;
    const mask = await look(session, looks[0]);
    for (const one of looks.slice(1)) {
        const other = larger(await look(session, one), one.w, one.h, w, h);
        for (let i = 0; i < mask.length; i++) mask[i] = Math.max(mask[i], other[i]);
    }
    if (tidy(mask, w, h) < 0.015) return { found: false };
    clean(large, sharpen(larger(mask, w, h, width, height), large, width, height), width, height);
    return { found: true, pixels: large };
}

// One at a time
let before = Promise.resolve();
self.addEventListener('message', ({ data }) => {
    const { number } = data;
    before = before.then(async () => {
        try {
            const made = await cut(data, part => self.postMessage({ number, part }));
            self.postMessage({ number, ...made }, made.pixels ? [made.pixels.buffer] : []);
        } catch (error) {
            self.postMessage({ number, error: error?.message || 'Cutting out did not work' });
        }
    });
});
