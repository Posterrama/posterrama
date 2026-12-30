/**
 * Intermission: the film is paused, and the screen in the hall becomes the stage of an old cinema.
 * A curtain in the colour of the poster closes, a sign with bulbs lights up, and under it hangs the
 * film with how long it still takes. When the film goes on, the curtain opens again.
 *
 * The cloth is painted once, on small canvases, so that a simple device only has to move pictures.
 */
(function () {
    'use strict';

    const GOLD = [214, 170, 84];
    const SVG = 'http://www.w3.org/2000/svg';
    const VELVET = '#7a1424'; // For posters without a colour of their own
    let stage = null; // What is on the screen
    let shown = {}; // What it says
    let leaving = 0;
    let clock = 0;

    const el = (name, parent, tag = 'div') => {
        const node = document.createElement(tag);
        node.className = `intermission-${name}`;
        parent?.appendChild(node);
        return node;
    };
    const drawn = (name, attributes, parent) => {
        const node = document.createElementNS(SVG, name);
        for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
        parent?.appendChild(node);
        return node;
    };

    /** The colour of the cloth: that of the poster, but always deep, and never grey */
    function clothOf(color) {
        const rgb = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16));
        let own = /^#[0-9a-f]{6}$/i.test(color || '') ? rgb(color) : rgb(VELVET);
        const range = one => Math.max(...one) - Math.min(...one);
        if (range(own) < 0.22 * Math.max(...own) || Math.max(...own) < 24) own = rgb(VELVET);
        const top = Math.max(...own);
        const low = Math.min(...own);
        // Velvet, not neon: deep, and with a little of every colour in it
        return own.map(v => {
            const place = (v - low) / (top - low);
            return 24 + 104 * place;
        });
    }

    function paint(canvas, width, height, colorAt) {
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d');
        const picture = context.createImageData(width, height);
        const { data } = picture;
        for (let y = 0, at = 0; y < height; y++)
            for (let x = 0; x < width; x++, at += 4) {
                const [r, g, b, a = 255] = colorAt(x / width, y / height);
                // A little noise, or the dark folds become stripes
                const noise = (((x * 73) ^ (y * 151)) % 7) / 3 - 1;
                data[at] = r + noise;
                data[at + 1] = g + noise;
                data[at + 2] = b + noise;
                data[at + 3] = a;
            }
        context.putImageData(picture, 0, 0);
    }

    /** 1 between the two edges, and soft at both, or a slanted line gets steps */
    const band = (at, from, to) =>
        Math.min(1, Math.max(0, Math.min(at - from, to - at) / 0.003 + 0.5));

    /** One half of the curtain: folds with light from the front, brightest in the middle */
    function paintCurtain(canvas, side, cloth, wide) {
        const folds = wide ? 11 : 7;
        const width = wide ? 440 : 280;
        const height = wide ? 420 : 640;
        paint(canvas, width, height, (x, y) => {
            const inward = side === 'left' ? x : 1 - x;
            const place =
                inward + 0.021 * Math.sin(inward * 17 + 1) + 0.011 * Math.sin(inward * 41 + 2);
            const turn = place * folds * 2 * Math.PI + 0.45 * Math.sin(y * 2.6 + inward * 5);
            const wave = 0.5 + 0.5 * Math.sin(turn);
            const small = 0.5 + 0.5 * Math.sin(turn * 2 + 1.4 + y);
            const fold = 0.1 + 0.68 * Math.pow(wave, 1.6) + 0.16 * small * wave;
            const sheen = Math.pow(wave, 12) * 0.3;
            const away = Math.hypot((1 - inward) * (wide ? 1 : 0.75), (y - 0.46) * 1.55);
            const light = 0.2 + 1.05 * Math.exp(-away * away * 2.1);
            // The gold band near the floor follows the folds
            const hem = y + 0.004 * Math.sin(turn);
            const gold = Math.max(band(hem, 0.943, 0.966), band(hem, 0.974, 0.981));
            const glow = sheen * light * 45;
            return cloth.map(
                (v, at) =>
                    (1 - gold) * (v * light * (fold + sheen) * 1.3 + glow) +
                    gold * GOLD[at] * light * (0.3 + fold) * (at ? 0.72 + 0.28 * light * fold : 1)
            );
        });
    }

    /** The short curtain at the top, that hangs in curves with a gold fringe */
    function paintValance(canvas, cloth, wide) {
        const curves = wide ? 7 : 4;
        paint(canvas, wide ? 1280 : 720, wide ? 200 : 220, (x, y) => {
            const across = ((x * curves) % 1) * 2 - 1;
            const bend = 1 - across * across;
            const edge = 0.5 + 0.46 * bend;
            if (y > edge) return [0, 0, 0, 0];
            const light = 0.35 + 0.65 * Math.exp(-Math.pow((x - 0.5) * 2, 2) * 1.6);
            if (y < 0.055)
                return GOLD.map(v => v * light * (0.45 + 0.75 * Math.sin((y / 0.055) * 3.1)));
            const down = y / edge;
            const fringe = 1 - 0.1 / edge;
            if (down > fringe) {
                const thread = 0.55 + 0.45 * Math.sin(x * curves * 170);
                const isBraid = down < fringe + 0.028;
                return GOLD.map(v => v * light * (isBraid ? 1.15 : thread * 0.85));
            }
            const wave = 0.5 + 0.5 * Math.sin(Math.pow(down, 1.25) * 24 - bend * 1.5);
            const gathered = 0.35 + 0.65 * Math.pow(bend, 0.55);
            const strength = light * gathered * (0.16 + 0.85 * Math.pow(wave, 1.5));
            return cloth.map(v => v * strength * 1.15);
        });
    }

    /** A gold plate with steps in its corners, bulbs along the edge and a rising sun on top */
    function drawSign(sign, height) {
        sign.querySelectorAll('svg').forEach(old => old.remove());
        const viewBox = `0 -150 1000 ${height + 150}`;
        const sheet = name => drawn('svg', { class: name, viewBox, 'aria-hidden': 'true' });
        const svg = sheet('intermission-plate');
        const bulbs = [0, 1, 2].map(third => sheet(`intermission-bulbs is-${third}`));
        const pause = sheet('intermission-pause');
        sign.prepend(svg, ...bulbs, pause);
        svg.innerHTML = `<defs>
            <linearGradient id="im-gold" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stop-color="#fff0bd"/><stop offset=".3" stop-color="#d9a94e"/>
                <stop offset=".55" stop-color="#8d6222"/><stop offset=".8" stop-color="#e5bd68"/>
                <stop offset="1" stop-color="#93682a"/></linearGradient>
            <linearGradient id="im-plate" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stop-color="#2a1a12"/><stop offset="1" stop-color="#0c0705"/></linearGradient>
            <radialGradient id="im-warm"><stop offset="0" stop-color="#ffcf73" stop-opacity=".75"/>
                <stop offset="1" stop-color="#ffb347" stop-opacity="0"/></radialGradient>
            <radialGradient id="im-bulb"><stop offset="0" stop-color="#fffdf2"/>
                <stop offset=".6" stop-color="#ffe6a6"/><stop offset="1" stop-color="#f0a83c"/></radialGradient>
        </defs>`;
        const outline = inset => {
            const step = 26;
            const [l, t, r, b] = [inset, inset, 1000 - inset, height - inset];
            return (
                `M${l + 2 * step} ${t}H${r - 2 * step}v${step}h${step}v${step}h${step}` +
                `V${b - 2 * step}h${-step}v${step}h${-step}v${step}H${l + 2 * step}` +
                `v${-step}h${-step}v${-step}h${-step}V${t + 2 * step}h${step}v${-step}h${step}z`
            );
        };
        // The sun, behind the plate
        const sun = drawn('g', {}, svg);
        drawn('path', { d: 'M330 6a170 150 0 0 1 340 0z', fill: 'url(#im-gold)' }, sun);
        drawn('path', { d: 'M340 6a160 140 0 0 1 320 0z', fill: '#1a0f0a' }, sun);
        for (let i = 0; i <= 12; i++) {
            const angle = Math.PI * (i / 12);
            const [x, y] = [Math.cos(angle), -Math.sin(angle)];
            drawn(
                'path',
                {
                    d: `M${500 + 84 * x} ${6 + 84 * y}L${500 + 150 * x} ${6 + 131 * y}`,
                    stroke: 'url(#im-gold)',
                    'stroke-width': i % 2 ? 4 : 9,
                },
                sun
            );
        }
        drawn('path', { d: outline(4), fill: 'url(#im-gold)' }, svg);
        drawn('path', { d: outline(14), fill: 'url(#im-plate)' }, svg);
        drawn(
            'path',
            { d: outline(62), fill: 'none', stroke: 'url(#im-gold)', 'stroke-width': 4 },
            svg
        );
        // Paused: the first thing to see
        drawn('circle', { cx: 500, cy: -32, r: 74, fill: 'url(#im-gold)' }, svg);
        drawn('circle', { cx: 500, cy: -32, r: 64, fill: '#170d08' }, svg);
        drawn('rect', { x: 473, y: -64, width: 18, height: 64, rx: 2, fill: '#ffe9b0' }, pause);
        drawn('rect', { x: 509, y: -64, width: 18, height: 64, rx: 2, fill: '#ffe9b0' }, pause);

        const line = drawn('path', { d: outline(38), fill: 'none' }, svg);
        const length = line.getTotalLength();
        // By threes, so that the light can run around
        const count = Math.round(length / 46 / 3) * 3;
        for (let i = 0; i < count; i++) {
            const { x, y } = line.getPointAtLength((length * i) / count);
            if (Math.hypot(x - 500, y + 32) < 88) continue;
            // Always a little light, and all of it on the picture that comes and goes
            for (const parent of [drawn('g', { opacity: 0.5 }, svg), bulbs[i % 3]]) {
                drawn('circle', { cx: x, cy: y, r: 25, fill: 'url(#im-warm)' }, parent);
                drawn('circle', { cx: x, cy: y, r: 9.5, fill: 'url(#im-bulb)' }, parent);
            }
        }
    }

    /** The words as large as the sign allows, in any letters */
    function fitText() {
        if (!stage) return;
        const { sign, text } = stage;
        const unit = sign.clientWidth / 1000;
        if (!unit) return;
        text.style.cssText = 'font-size:100px;width:min-content;max-width:none';
        const ems = text.offsetWidth / 100;
        const isLong = text.textContent.length > 16;
        const size = Math.min(730 / ems, isLong ? 92 : 170) * unit;
        text.style.cssText = `font-size:${size}px`;
        // More than two lines: smaller, to stay clear of the corners of the sign
        if (text.offsetHeight > 2.5 * 1.08 * size)
            text.style.cssText = `font-size:${Math.min(size, 78 * unit)}px;max-width:74%`;
        const height = Math.round(Math.max(262, text.offsetHeight / unit + 160));
        if (stage.signHeight === height) return;
        stage.signHeight = height;
        sign.style.setProperty('--sign-height', String(height));
        drawSign(sign, height);
    }

    function build() {
        const root = document.createElement('div');
        root.className = 'cinema-intermission';
        root.setAttribute('role', 'status');
        const left = el('curtain is-left', root, 'canvas');
        const right = el('curtain is-right', root, 'canvas');
        const floor = el('floor', root);
        const valance = el('valance', root, 'canvas');
        const scene = el('scene', root);
        const sign = el('sign', scene);
        const text = el('text', sign);
        const frame = el('frame', scene);
        const poster = el('poster', frame, 'img');
        poster.alt = '';
        const about = el('about', scene);
        const rest = el('rest', about);
        const line = el('line', about);
        const ends = el('ends', about);
        for (const one of [left, right, floor, valance]) one.setAttribute('aria-hidden', 'true');
        document.body.appendChild(root);
        return { root, left, right, valance, sign, text, frame, poster, about, rest, line, ends };
    }

    function dress() {
        const wide = window.innerWidth > window.innerHeight;
        const key = `${shown.color}|${wide}`;
        if (stage.dressed !== key) {
            stage.dressed = key;
            const cloth = clothOf(shown.color);
            stage.root.classList.toggle('is-wide', wide);
            paintCurtain(stage.left, 'left', cloth, wide);
            paintCurtain(stage.right, 'right', cloth, wide);
            paintValance(stage.valance, cloth, wide);
        }
        fitText();
    }

    /** "1 h 25 min to go", or nothing when it is not known */
    function timeToGo(left) {
        const minutes = Math.ceil(left / 60000);
        if (!(minutes > 0)) return '';
        const hours = Math.floor(minutes / 60);
        const rest = minutes % 60;
        return `${[hours && `${hours} h`, rest && `${rest} min`].filter(Boolean).join(' ')} to go`;
    }

    function timeAt(moment) {
        const config = window.appConfig || {};
        const zone = config.clockTimezone;
        const how = {
            hour: 'numeric',
            minute: '2-digit',
            hour12: config.clockFormat === '12h',
            ...(zone && zone !== 'auto' && { timeZone: zone }),
        };
        try {
            return new Date(moment).toLocaleTimeString('en-GB', how);
        } catch (_) {
            return new Date(moment).toLocaleTimeString('en-GB', { ...how, timeZone: undefined });
        }
    }

    const say = (node, words) => {
        if (node.textContent !== words) node.textContent = words;
        node.hidden = !words;
    };

    function tell() {
        if (!stage) return;
        const { length, position } = shown;
        const left = length - position;
        const rest = timeToGo(left);
        say(stage.rest, rest);
        // Moves along with the clock for as long as the film waits
        say(stage.ends, rest && `Play now and it ends at ${timeAt(Date.now() + left)}`);
        stage.line.hidden = !rest;
        stage.line.style.setProperty('--done', String(Math.min(1, Math.max(0, position / length))));
    }

    /**
     * @param {{text?: string, poster?: string, color?: string, font?: string, length: number, position: number}} what
     *   length and position in milliseconds
     */
    function show(what) {
        shown = what;
        clearTimeout(leaving);
        leaving = 0;
        if (!stage) {
            stage = build();
            clock = setInterval(tell, 10000);
            window.addEventListener('resize', dress);
            document.fonts?.addEventListener?.('loadingdone', fitText);
        }
        const { root, text, poster, frame } = stage;
        const wide = window.innerWidth > window.innerHeight ? ' is-wide' : '';
        root.className = `cinema-intermission font-${what.font || 'cinematic'}${wide}`;
        const words = String(what.text || '').trim() || 'Intermission';
        if (text.textContent !== words) text.textContent = words;
        frame.hidden = !what.poster;
        if (what.poster && poster.getAttribute('src') !== what.poster) poster.src = what.poster;
        tell();
        dress();
    }

    /** The curtain opens, and then everything is gone */
    function hide() {
        if (!stage || leaving) return;
        stage.root.classList.add('is-leaving');
        leaving = setTimeout(() => {
            clearInterval(clock);
            window.removeEventListener('resize', dress);
            document.fonts?.removeEventListener?.('loadingdone', fitText);
            stage.root.remove();
            stage = null;
            leaving = 0;
        }, 3200);
    }

    window.PosterramaIntermission = { show, hide };
})();
