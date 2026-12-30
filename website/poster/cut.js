// Cuts out who is in a photo, in the browser itself: the photo goes nowhere. The work is done in a
// worker, so that the page goes on; the files for it are fetched once, with the first photo.
// What is missed in one size is seen in another
const SHORT_SIDES = [512, 416, 320];

let worker = null;
let number = 0;
const waiting = new Map();

function start() {
    worker = new Worker(new URL('./cutter.js', import.meta.url), { type: 'module' });
    worker.addEventListener('message', ({ data }) => {
        const one = waiting.get(data.number);
        if (!one) return;
        if (data.part !== undefined) return one.progress(data.part);
        waiting.delete(data.number);
        if (data.error) one.fail(new Error(data.error));
        else one.done(data);
    });
    worker.addEventListener('error', () => {
        // Such as a browser that is too old. A next photo starts again.
        waiting.forEach(one => one.fail(new Error('Cutting out does not work in this browser')));
        waiting.clear();
        worker.terminate();
        worker = null;
    });
}

/**
 * @param {HTMLCanvasElement} photo - What is around somebody is taken away in this one
 * @param {(part: number) => void} progress
 * @returns {Promise<boolean>} Whether there was somebody
 */
export async function cutOut(photo, progress) {
    if (!worker) start();
    const { width, height } = photo;
    // A very long photo would take too much memory
    if (Math.max(width, height) > Math.min(width, height) * 3)
        throw new Error('This photo is too long and narrow');
    const looks = SHORT_SIDES.map(side => {
        const scale = side / Math.min(width, height);
        const [w, h] = [width, height].map(one => Math.round((one * scale) / 32) * 32);
        const small = document.createElement('canvas');
        [small.width, small.height] = [w, h];
        const s = small.getContext('2d', { willReadFrequently: true });
        s.imageSmoothingQuality = 'high';
        s.drawImage(photo, 0, 0, w, h);
        return { w, h, pixels: s.getImageData(0, 0, w, h).data };
    });
    const g = photo.getContext('2d', { willReadFrequently: true });
    const large = g.getImageData(0, 0, width, height);
    const own = ++number;
    const { found, pixels } = await new Promise((done, fail) => {
        waiting.set(own, { done, fail, progress });
        worker.postMessage({ number: own, looks, large: large.data, width, height }, [
            ...looks.map(one => one.pixels.buffer),
            large.data.buffer,
        ]);
    });
    if (found) g.putImageData(new ImageData(pixels, width, height), 0, 0);
    return found;
}
