// From a photo to what the styles need: who is cut out, and where that is in the picture.
import { cutOut } from './cut.js';
import { canvas, clamp, down, fill } from './draw.js';

/** Large enough for a print, small enough for a phone */
const MOST = 1400;

/** @param {ImageBitmap | HTMLImageElement} picture */
function onCanvas(picture, most) {
    const scale = Math.min(1, most / Math.max(picture.width, picture.height));
    const made = canvas(picture.width * scale, picture.height * scale);
    const g = made.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingQuality = 'high';
    g.drawImage(picture, 0, 0, made.width, made.height);
    return made;
}
async function open(src) {
    const picture = new Image();
    picture.src = src;
    await picture.decode();
    return picture;
}

/** The part of the picture with something in it, and at which edges it was cut off */
function measure(cut) {
    const small = canvas(
        (200 * cut.width) / Math.max(cut.width, cut.height),
        (200 * cut.height) / Math.max(cut.width, cut.height)
    );
    const g = small.getContext('2d', { willReadFrequently: true });
    g.drawImage(cut, 0, 0, small.width, small.height);
    const { data } = g.getImageData(0, 0, small.width, small.height);
    let [x0, y0, x1, y1] = [small.width, small.height, -1, -1];
    const lights = [];
    const middles = [];
    for (let y = 0; y < small.height; y++) {
        let [sum, count] = [0, 0];
        for (let x = 0; x < small.width; x++)
            if (data[(y * small.width + x) * 4 + 3] > 60) {
                x0 = Math.min(x0, x);
                x1 = Math.max(x1, x);
                y0 = Math.min(y0, y);
                y1 = Math.max(y1, y);
                const i = (y * small.width + x) * 4;
                lights.push((data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114) / 255);
                sum += x;
                count++;
            }
        if (count) middles.push(sum / count);
    }
    if (x1 < 0) return null;
    const scale = cut.width / small.width;
    // How light somebody is, so that black cats and white dogs both come out well
    const middle = clamp(lights.sort((a, b) => a - b)[lights.length >> 1], 0.3, 0.62);
    // Which side the head is of the rest: that is where the light should fall
    const half = middles.length >> 1;
    const mean = all => all.reduce((sum, one) => sum + one, 0) / Math.max(1, all.length);
    const looks = mean(middles.slice(0, half)) < mean(middles.slice(half)) ? -1 : 1;
    const box = {
        x: x0 * scale,
        y: y0 * scale,
        w: (x1 - x0 + 1) * scale,
        h: (y1 - y0 + 1) * scale,
        left: x0 <= 1,
        right: x1 >= small.width - 2,
        bottom: y1 >= small.height - 2,
        top: y0 <= 1,
    };
    return { box, middle, looks };
}

/** Nobody to cut out, such as a landscape: the whole photo, with soft edges */
function soft(photo) {
    const made = canvas(photo.width, photo.height);
    const g = made.getContext('2d');
    g.drawImage(photo, 0, 0);
    g.globalCompositeOperation = 'destination-in';
    fill(
        g,
        down(
            g,
            [
                [0, 'rgba(0,0,0,0)'],
                [0.22, '#000'],
                [1, '#000'],
            ],
            0,
            made.height
        ),
        0,
        0,
        made.width,
        made.height
    );
    return made;
}

function ready(cut, found) {
    const all = measure(cut);
    if (!all) throw new Error('There is nothing in this photo');
    // A head that was cut off at the top of the photo gets a soft top instead of a flat one
    if (all.box.top && found) {
        const g = cut.getContext('2d');
        const high = all.box.h * 0.018;
        g.globalCompositeOperation = 'destination-out';
        fill(
            g,
            down(
                g,
                [
                    [0, '#000'],
                    [1, 'rgba(0,0,0,0)'],
                ],
                0,
                high
            ),
            0,
            0,
            cut.width,
            high
        );
        g.globalCompositeOperation = 'source-over';
    }
    return { cut, ...all, found };
}

/** Somebody who was cut out before
 * @param {string} src */
export const readStar = async src => ready(onCanvas(await open(src), MOST), true);

/** A photo of the visitor. It stays in this browser.
 * @param {Blob} file
 * @param {(part: number) => void} progress - How much of the files for cutting out is here, 0 to 1 */
export async function readPhoto(file, progress) {
    const url = URL.createObjectURL(file);
    let photo;
    try {
        photo = onCanvas(await open(url), MOST);
    } catch {
        const heic = /hei[cf]/i.test(file.type + file.name);
        throw new Error(
            heic
                ? 'This browser cannot open photos of the kind HEIC. Safari can, or save it as JPG first'
                : 'This photo cannot be opened. Try another one'
        );
    } finally {
        URL.revokeObjectURL(url);
    }
    const found = await cutOut(photo, progress);
    return found ? ready(photo, true) : ready(soft(photo), false);
}

/** The same, smaller: for a small poster that has to be ready at once */
export function smaller(photo, most) {
    const scale = Math.min(1, most / Math.max(photo.cut.width, photo.cut.height));
    if (scale === 1) return photo;
    const cut = canvas(photo.cut.width * scale, photo.cut.height * scale);
    const g = cut.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(photo.cut, 0, 0, cut.width, cut.height);
    const { box } = photo;
    return {
        ...photo,
        cut,
        box: { ...box, x: box.x * scale, y: box.y * scale, w: box.w * scale, h: box.h * scale },
    };
}
