/**
 * What every design needs of a picture: its size for this screen, its colours, the light it gives.
 * Used by the cards of the wall, the designs of cinema and those of the screensaver.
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

    /** Whether the letters of a logo are too dark for a dark card */
    const isDarkLogo = img => {
        const data = pixels(img, 32);
        if (!data) return false;
        let [seen, bright] = [0, 0];
        for (let i = 0; i < data.length; i += 4) {
            if (data[i + 3] < 128) continue;
            seen++;
            const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
            // A deep red or blue is darker to the eye than its number
            if (0.3 * r + 0.59 * g + 0.11 * b > 90 || Math.max(r, g, b) > 170) bright++;
        }
        return seen > 0 && bright < seen * 0.12;
    };

    /** The colours of the picture at this address, for paint() */
    const coloursOf = async url => {
        const img = await load(url);
        return { img, palette: paletteOf(hueOf(pixels(img, 32))) };
    };
    /**
     * A logo without the clear border that many of them have, so that it stands exactly in line with
     * the text below it. Gives its address.
     */
    const withoutBorder = img => {
        const FINE = 128;
        const data = pixels(img, FINE);
        const [wide, high] = [img.naturalWidth, img.naturalHeight];
        if (!data || !wide || !high) return img.src;
        let [left, top, right, bottom] = [FINE, FINE, -1, -1];
        for (let i = 3; i < data.length; i += 4) {
            if (data[i] < 20) continue;
            const x = ((i - 3) / 4) % FINE;
            const y = Math.floor((i - 3) / 4 / FINE);
            [left, right] = [Math.min(left, x), Math.max(right, x)];
            [top, bottom] = [Math.min(top, y), Math.max(bottom, y)];
        }
        const isTight = left + top + (FINE - 1 - right) + (FINE - 1 - bottom) < 4;
        if (right < left || isTight) return img.src;
        const [x, y] = [(left * wide) / FINE, (top * high) / FINE];
        const [w, h] = [((right - left + 1) * wide) / FINE, ((bottom - top + 1) * high) / FINE];
        const cut = canvas(w, h);
        const pen = penOf(cut);
        if (!pen) return img.src;
        pen.drawImage(img, x, y, w, h, 0, 0, cut.width, cut.height);
        return cut.toDataURL('image/png');
    };
    /** The logo of a film, in white when its own letters are too dark. Null without one. */
    const logoOf = async (url, title, units) => {
        const img = await load(url && sized(url, units));
        if (!img) return null;
        const logo = picture(withoutBorder(img), title);
        await logo.decode?.().catch(() => {});
        logo.className = isDarkLogo(img) ? 'logo is-white' : 'logo';
        return logo;
    };

    const lengthOf = item => {
        const all = Math.round((Number(item.runtimeMs) || 0) / 60000);
        if (!all) return '';
        return all < 60
            ? `${all} min`
            : `${Math.floor(all / 60)}h ${String(all % 60).padStart(2, '0')}`;
    };
    const starsOf = item => {
        const rating = Number(item.rating);
        return rating > 0 && rating <= 10 ? `★ ${rating.toFixed(1)}` : '';
    };
    /** The line below a title: year, genres, length and rating, as far as they are known */
    const factsOf = item =>
        [
            item.year,
            ...(item.genres || []).slice(0, 2).map(one => one?.name || one),
            lengthOf(item),
            starsOf(item),
        ]
            .filter(Boolean)
            .join('  ·  ');

    window.PosterramaPictures = {
        isTall,
        unit,
        sized,
        load,
        el,
        picture,
        canvas,
        penOf,
        paletteOf,
        pixels,
        hueOf,
        paint,
        airOf,
        isDarkLogo,
        coloursOf,
        logoOf,
        factsOf,
    };
})();
