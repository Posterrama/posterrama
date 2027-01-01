/**
 * Two shows of the whole wall (wall-shows.js) that are about colour: all posters together are one
 * large poster, or they lie in the order of the rainbow.
 *
 * Hundreds of posters move at once here, so they are no elements: the graphics chip draws them on
 * one canvas, from one large picture with all of them in it. It also works out where each one is,
 * from the time alone, so a slow processor has next to nothing to do.
 */
(function () {
    'use strict';

    const shows = window.WallShows;
    const { begin, end, newPosters, move, shuffle, wait } = shows.kit;
    const loadImage = url => window.PosterramaCore.loadImage(url);
    const sized = (url, width) => window.PosterramaCore.sizedImage(url, width);

    const MOST_POSTERS = 132;
    const LOADING_MS = 20000; // Then it goes on with what there is
    const AT_ONCE = 6;
    const LONGEST_SIDE = 2560; // Of the canvas: more pixels are not seen, but do cost frames
    const LONGEST_STILL = 720; // Of the copy of the wall for the page Screens

    const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
    /** Does this for all images, a little in every frame. Unpacking them is not done here either. */
    const steadily = async (show, list, each) => {
        let since = performance.now();
        for (const one of list) {
            await one.image.decode?.().catch(() => {});
            if (show.stopped) return;
            if (performance.now() - since > 5) {
                await nextFrame();
                if (show.stopped) return;
                since = performance.now();
            }
            each(one);
        }
    };

    // ----- Drawing -----

    // What the posters do: leave the wall, turn over, or go back to the wall
    const [LEAVE, TURN, RETURN] = [0, 1, 2];

    const VERTEX = `
        precision highp float;
        attribute vec2 aCorner;
        attribute vec4 aFrom, aTo;      // Middle and size, in pixels
        attribute vec4 aSprite, aWall;  // Where its pictures are: corner and size
        attribute vec4 aTime;           // Start, duration, which way it curls, 1 comes and 2 goes
        attribute vec4 aTone;           // A colour, and how much of it
        uniform vec2 uScreen, uAlong;
        uniform vec4 uFrame;            // Middle of the large poster, and of the screen from its edge
        uniform float uTime, uWay, uLift, uSwell, uSweep, uReveal, uMosaic, uPixel;
        varying vec4 vPlace;            // In the picture of all posters, and in that of the wall
        varying vec4 vSpot;             // From the middle of the poster, and in the large poster
        varying vec4 vTone;
        varying vec4 vState;            // How much wall, light, height, seen
        varying vec2 vSize;
        const float PI = 3.14159265;

        void main() {
            float p = clamp((uTime - aTime.x) / aTime.y, 0.0, 1.0);
            float slow = p * p * (3.0 - 2.0 * p);
            float e = mix(slow, 1.0 - pow(1.0 - p, 3.0), 0.45);
            float air = sin(PI * slow);
            vec2 path = aTo.xy - aFrom.xy;
            vec2 middle = mix(aFrom.xy, aTo.xy, e) + vec2(-path.y, path.x) * aTime.z * 0.16 * air;
            vec2 size = aFrom.zw * pow(aTo.zw / aFrom.zw, vec2(e));
            float lift = air * uLift;
            vec2 tilt = clamp(path / uScreen.y, -0.7, 0.7) * vec2(1.0, -1.0) * air * uLift * 1.1;
            float light = 0.0;

            vec2 spot = aTo.xy / uScreen;
            float along = dot(spot, uAlong) + 0.035 * sin(spot.x * 5.0 - spot.y * 3.0);
            float wave = along * 13.0 - uTime * 1.5;
            float swell = uSwell * (0.5 + 0.5 * sin(wave));
            lift += swell * swell * 0.5;
            tilt += uSwell * cos(wave) * 0.30 * vec2(uAlong.x, -uAlong.y);
            light += uSwell * 0.16 * sin(wave);
            float band = (along - uSweep) / 0.085;
            light += 0.28 * exp(-band * band);

            // The large poster comes up from its middle
            float far = length((aTo.xy - uFrame.xy) / uFrame.zw);
            float reveal = smoothstep(0.0, 0.32, uReveal * 1.75 - far);
            light += 0.55 * reveal * (1.0 - reveal) * 2.0 * uMosaic;

            float wall = 1.0 - smoothstep(0.08, 0.6, p);
            float seen = 1.0;
            if (uWay > 0.5 && uWay < 1.5) {
                wall = step(0.5, p);
                tilt.x = PI * (p < 0.5 ? slow : slow - 1.0);
                light += 0.4 * sin(PI * p) * (p < 0.5 ? -1.0 : 0.5);
                light *= step(p, 0.999);
                size *= 1.0 - 0.10 * air;
                lift = 0.0;
            } else if (uWay > 1.5) {
                wall = smoothstep(0.35, 0.92, p);
            }
            if (aTime.w > 1.5) seen = 1.0 - smoothstep(0.62, 0.95, p);
            else if (aTime.w > 0.5) seen = smoothstep(0.0, 0.16, p);

            size *= 1.0 + lift * 0.22;
            float height = clamp(lift * 2.2, 0.0, 1.0);
            // Room around it for its shadow. Lying still it is a hair larger, against seams.
            vec2 room = 1.0 + (height * 0.42 * min(size.x, size.y) + uPixel * 0.5) / size;
            vec2 corner = aCorner * room;
            vec2 at = corner * size;
            float depth = at.x * sin(tilt.x) + at.y * sin(tilt.y);
            float w = 1.0 - depth / (uScreen.y * 1.1);
            vec2 place = middle + at * cos(tilt) / w;
            if (seen < 0.004) place = vec2(-9999.0);
            vec2 clip = place / uScreen * 2.0 - 1.0;
            gl_Position = vec4(clip.x * w, -clip.y * w, 0.0, w);

            light += (tilt.x - tilt.y) * 0.16 * step(uWay * abs(uWay - 2.0), 0.5);
            vPlace = vec4(aSprite.xy + (corner + 0.5) * aSprite.zw, aWall.xy + (corner + 0.5) * aWall.zw);
            vSpot = vec4(corner, (aTo.xy + corner * aTo.zw) / uScreen);
            float landed = uWay < 0.5 ? smoothstep(0.45, 1.0, p) : (uWay < 1.5 ? 1.0 : 1.0 - smoothstep(0.0, 0.5, p));
            float amount = uMosaic > 0.5 ? min(1.0, landed * 0.3 + reveal) : landed * aTone.w;
            vTone = vec4(aTone.rgb, amount);
            vState = vec4(wall * step(0.00001, aWall.z), light, height, seen);
            vSize = size;
        }`;

    const FRAGMENT = `
        #ifdef GL_FRAGMENT_PRECISION_HIGH
        precision highp float;
        #else
        precision mediump float;
        #endif
        uniform sampler2D uPosters, uWallPicture, uPicture;
        uniform float uMosaic, uPixel;
        varying vec4 vPlace, vSpot, vTone, vState;
        varying vec2 vSize;

        float grey(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

        void main() {
            vec2 off = (abs(vSpot.xy) - 0.5) * vSize;
            float outside = length(max(off, 0.0)) + min(max(off.x, off.y), 0.0);
            float moving = step(0.02, vState.z);
            float inside = mix(1.0, clamp(0.5 - outside / uPixel, 0.0, 1.0), moving);
            vec3 color = vec3(0.0);
            if (inside > 0.0) {
                color = texture2D(uPosters, vPlace.xy, -0.6).rgb;
                if (uMosaic > 0.5) {
                    // On average it gets the colour of its spot, and it stays a poster
                    vec3 spot = texture2D(uPicture, vSpot.zw).rgb;
                    vec3 detail = (color - vTone.rgb) * (0.26 + 0.42 * grey(spot));
                    // A fine line around each, or they would flow together
                    float line = 1.0 - 0.22 * vTone.a * smoothstep(-1.1, -0.2, outside / uPixel);
                    color = mix(color, (spot * 0.94 + detail) * line, vTone.a);
                } else {
                    float l = grey(color);
                    vec3 toned = l < 0.5 ? vTone.rgb * (0.12 + 1.76 * l) : mix(vTone.rgb, vec3(1.0), (l - 0.5) * 1.7);
                    color = mix(color, toned, vTone.a);
                    color = mix(vec3(grey(color)), color, 1.0 + 0.22 * min(1.0, vTone.a * 3.0));
                }
                if (vState.x > 0.0) color = mix(color, texture2D(uWallPicture, vPlace.zw).rgb, vState.x);
                float light = vState.y;
                color = light > 0.0 ? color + (color * 0.75 + 0.12) * light : color * (1.0 + light);
                color = clamp(color, 0.0, 1.0);
            }
            float reach = 0.21 * min(vSize.x, vSize.y);
            float shade = 1.0 - smoothstep(-reach * 0.2, reach, outside);
            float shadow = vState.z * 0.62 * shade * shade * moving;
            gl_FragColor = vec4(color * inside, inside + (1.0 - inside) * shadow) * vState.w;
        }`;

    const CORNERS = [
        [-0.5, -0.5],
        [0.5, -0.5],
        [-0.5, 0.5],
        [0.5, 0.5],
    ];
    const ATTRIBUTES = { aCorner: 2, aFrom: 4, aTo: 4, aSprite: 4, aWall: 4, aTime: 4, aTone: 4 };
    const FLOATS = Object.values(ATTRIBUTES).reduce((a, b) => a + b);
    const NOWHERE = [0, 0, 0, 0];

    /** One canvas over the whole screen, or null on a screen that cannot do this */
    function createStage(show) {
        const { innerWidth: w, innerHeight: h } = window;
        const scale = Math.min(window.devicePixelRatio || 1, LONGEST_SIDE / Math.max(w, h));
        const canvas = document.createElement('canvas');
        canvas.className = 'wall-canvas';
        canvas.width = Math.round(w * scale);
        canvas.height = Math.round(h * scale);
        const gl = canvas.getContext('webgl', {
            alpha: false,
            antialias: false,
            depth: false,
            // Without a graphics chip it would stutter
            failIfMajorPerformanceCaveat: true,
        });
        if (!gl) return null;
        const program = gl.createProgram();
        [
            [gl.VERTEX_SHADER, VERTEX],
            [gl.FRAGMENT_SHADER, FRAGMENT],
        ].forEach(([type, text]) => {
            const shader = gl.createShader(type);
            gl.shaderSource(shader, text);
            gl.compileShader(shader);
            gl.attachShader(program, shader);
        });
        gl.linkProgram(program);
        const free = () => gl.getExtension('WEBGL_lose_context')?.loseContext();
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            if (!gl.isContextLost())
                console.warn('[Wallart] No colour show:', gl.getProgramInfoLog(program));
            free();
            return null;
        }
        gl.useProgram(program);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.clearColor(0.012, 0.012, 0.02, 1);
        gl.viewport(0, 0, canvas.width, canvas.height);

        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
        let offset = 0;
        Object.entries(ATTRIBUTES).forEach(([name, count]) => {
            const at = gl.getAttribLocation(program, name);
            gl.enableVertexAttribArray(at);
            gl.vertexAttribPointer(at, count, gl.FLOAT, false, FLOATS * 4, offset * 4);
            offset += count;
        });
        const places = {};
        const set = (name, ...values) => {
            places[name] = places[name] ?? gl.getUniformLocation(program, name);
            gl[`uniform${values.length}f`](places[name], ...values);
        };
        ['uPosters', 'uWallPicture', 'uPicture'].forEach((name, unit) =>
            gl.uniform1i(gl.getUniformLocation(program, name), unit)
        );
        const picture = (unit, source) => {
            gl.activeTexture(gl.TEXTURE0 + unit);
            gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
            [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T].forEach(way =>
                gl.texParameteri(gl.TEXTURE_2D, way, gl.CLAMP_TO_EDGE)
            );
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            const kind = [gl.RGB, gl.UNSIGNED_BYTE];
            if (!source.length) return gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, ...kind, source);
            const [width, height] = source;
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, width, height, 0, ...kind, null);
        };
        /** Many images in one picture, one by one, so that a TV never has to wait for it */
        const together = async (unit, size, list) => {
            picture(unit, size);
            const part = document.createElement('canvas');
            const context = part.getContext('2d', { alpha: false, willReadFrequently: true });
            await steadily(show, list, ({ image, at }) => {
                const [x, y, width, height] = at;
                if (part.width !== width) part.width = width;
                if (part.height !== height) part.height = height;
                context.imageSmoothingQuality = 'high';
                cover(context, image, 0, 0, width, height);
                gl.activeTexture(gl.TEXTURE0 + unit);
                gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, gl.RGB, gl.UNSIGNED_BYTE, part);
            });
        };
        [0, 1, 2].forEach(unit => picture(unit, [1, 1]));
        set('uScreen', w, h);
        set('uPixel', 1 / scale);
        set('uAlong', 0, 1);
        set('uFrame', 0, 0, 1, 1);
        set('uSweep', -9);

        // A screen that cannot keep up gets fewer pixels: moving smoothly matters more
        let pace = 16;
        let late = 0;
        let smallerBy = 0;
        const keepUp = took => {
            late = Math.max(0, late + (took > Math.max(20, pace * 1.5) ? 1 : -0.25));
            if (late < 8 || smallerBy === 2) return;
            late = 0;
            smallerBy++;
            canvas.width = Math.round(canvas.width * 0.75);
            canvas.height = Math.round(canvas.height * 0.75);
            gl.viewport(0, 0, canvas.width, canvas.height);
            set('uPixel', w / canvas.width);
        };

        // Standing still nothing is drawn, and the browser then throws the picture away. A small copy
        // stays for the page Screens: drawing again would show what is ready for the next move.
        let still = null;
        canvas.asItStands = () => still || canvas;
        const keepStill = () => {
            const by = Math.min(1, LONGEST_STILL / Math.max(canvas.width, canvas.height));
            const paper = document.createElement('canvas');
            paper.width = Math.max(1, Math.round(canvas.width * by));
            paper.height = Math.max(1, Math.round(canvas.height * by));
            paper
                .getContext('2d', { alpha: false })
                .drawImage(canvas, 0, 0, paper.width, paper.height);
            still = paper;
        };

        let count = 0;
        const stage = {
            canvas,
            w,
            h,
            scale,
            set,
            /** Posters in the order in which they are drawn: { from, to, sprite, wall, time, tone } */
            put(tiles) {
                count = tiles.length;
                const values = new Float32Array(count * 4 * FLOATS);
                const order = new Uint16Array(count * 6);
                tiles.forEach(({ from, to, sprite, wall, time, tone }, i) => {
                    CORNERS.forEach((corner, n) =>
                        values.set(
                            [
                                ...corner,
                                ...middle(from),
                                ...middle(to),
                                ...(sprite || NOWHERE),
                                ...(wall || NOWHERE),
                                ...time,
                                ...(tone || NOWHERE),
                            ],
                            (i * 4 + n) * FLOATS
                        )
                    );
                    order.set(
                        [0, 1, 2, 2, 1, 3].map(n => i * 4 + n),
                        i * 6
                    );
                });
                gl.bufferData(gl.ARRAY_BUFFER, values, gl.STATIC_DRAW);
                gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, order, gl.STATIC_DRAW);
            },
            /** The wall as it is, with these pictures in its places */
            async wall(tiles) {
                const size = [canvas.width, canvas.height];
                const by = size[0] / w;
                const list = tiles.map(({ image, left, top, width, height }) => {
                    const [x, y, right, bottom] = [left, top, left + width, top + height].map(
                        (v, i) => Math.min(size[i % 2], Math.max(0, Math.round(v * by)))
                    );
                    return { image, at: [x, y, right - x, bottom - y] };
                });
                await together(
                    1,
                    size,
                    list.filter(({ at }) => at[2] > 0 && at[3] > 0)
                );
            },
            /** All posters in one picture. Gives each its `sprite`. */
            async posters(list, ratio) {
                const side = canvas.width * canvas.height > 2.5e6 ? 4096 : 2048;
                const most = Math.min(side, gl.getParameter(gl.MAX_TEXTURE_SIZE));
                let columns = 1;
                const rowsOf = n => Math.ceil(list.length / n);
                while ((rowsOf(columns) * (most / columns)) / ratio > most) columns++;
                const width = Math.min(320, Math.floor(most / columns));
                const height = Math.floor(width / ratio);
                const parts = list.map((one, i) => {
                    const [x, y] = [(i % columns) * width, Math.floor(i / columns) * height];
                    // Not up to the edge, or the one beside it shines through
                    one.sprite = [x + 1, y + 1, width - 2, height - 2].map(v => v / most);
                    return { image: one.image, at: [x, y, width, height] };
                });
                await together(0, [most, most], parts);
                if (show.stopped) return;
                gl.activeTexture(gl.TEXTURE0);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
                gl.generateMipmap(gl.TEXTURE_2D);
            },
            /** What all posters together are: a small picture of the whole screen */
            picture: source => picture(2, source),
            /** How often this screen shows a new picture when there is nothing to do */
            async measure() {
                let last = 0;
                pace = 100;
                for (let i = 0; i < 8; i++) {
                    const now = await nextFrame();
                    if (last) pace = Math.min(pace, now - last);
                    last = now;
                }
            },
            /** Draws for this many seconds; `each` gets the time and how far it is, 0 to 1 */
            play: (seconds, each) =>
                new Promise(resolve => {
                    let time = 0;
                    let last = 0;
                    const tick = now => {
                        if (show.stopped) return resolve();
                        still = null;
                        // A frame that took long does not make it jump
                        const took = last ? now - last : 0;
                        time += Math.min(50, took) / 1000;
                        keepUp(took);
                        last = now;
                        set('uTime', time);
                        each?.(time, Math.min(1, time / seconds));
                        gl.clear(gl.COLOR_BUFFER_BIT);
                        gl.drawElements(gl.TRIANGLES, count * 6, gl.UNSIGNED_SHORT, 0);
                        if (time >= seconds) {
                            keepStill();
                            return resolve();
                        }
                        requestAnimationFrame(tick);
                    };
                    requestAnimationFrame(tick);
                }),
        };
        const giveUp = () => end(show);
        canvas.addEventListener('webglcontextlost', giveUp);
        window.addEventListener('resize', giveUp);
        show.onStop = () => {
            canvas.removeEventListener('webglcontextlost', giveUp);
            window.removeEventListener('resize', giveUp);
            free();
            still = null;
            canvas.width = canvas.height = 0;
        };
        show.layer.appendChild(canvas);
        return stage;
    }

    const middle = ({ left, top, width, height }) => [
        left + width / 2,
        top + height / 2,
        width,
        height,
    ];
    const cover = (context, image, x, y, width, height) => {
        const [w, h] = [image.naturalWidth || image.width, image.naturalHeight || image.height];
        if (!w || !h) return;
        const zoom = Math.max(width / w, height / h);
        const [sw, sh] = [width / zoom, height / zoom];
        context.drawImage(image, (w - sw) / 2, (h - sh) / 2, sw, sh, x, y, width, height);
    };

    // ----- Colours -----

    const HUES = 24;
    /** What colour a poster has: on average, and the one that speaks */
    const look = data => {
        const mean = [0, 0, 0];
        const hues = new Array(HUES).fill(0);
        let light = 0;
        let square = 0;
        const n = data.length / 4;
        for (let i = 0; i < data.length; i += 4) {
            const [r, g, b] = [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255];
            mean[0] += r / n;
            mean[1] += g / n;
            mean[2] += b / n;
            const l = 0.299 * r + 0.587 * g + 0.114 * b;
            light += l / n;
            square += (l * l) / n;
            const most = Math.max(r, g, b);
            const chroma = most - Math.min(r, g, b);
            if (chroma < 0.08) continue;
            // Skin and paper are in every poster: a full colour counts for more
            hues[Math.floor(hueOf(r, g, b, most, chroma) * HUES) % HUES] += chroma ** 1.6 / n;
        }
        const around = hues.map(
            (v, i) => v + 0.6 * (hues[(i + 1) % HUES] + hues[(i + HUES - 1) % HUES])
        );
        const best = around.indexOf(Math.max(...around));
        const [before, after] = [hues[(best + HUES - 1) % HUES], hues[(best + 1) % HUES]];
        const sum = before + hues[best] + after;
        return {
            mean,
            light,
            contrast: Math.sqrt(Math.max(0, square - light * light)),
            hue: (best + 0.5 + (sum ? (after - before) / sum : 0) + HUES) / HUES,
            vivid: sum,
        };
    };
    const hueOf = (r, g, b, most, chroma) => {
        const h =
            most === r
                ? (g - b) / chroma
                : most === g
                  ? 2 + (b - r) / chroma
                  : 4 + (r - g) / chroma;
        return (h / 6 + 1) % 1;
    };
    // The full colours of the rainbow, a little brighter in the middle as light is
    const colorOf = hue => {
        const part = n => {
            const k = (n + hue * 12) % 12;
            return Math.min(1, Math.max(0, 0.53 - 0.47 * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
        };
        return [part(0), part(8), part(4)];
    };

    /** Reads the colours of a list of { image }, and forgets those that cannot be read */
    const readColors = async (show, list) => {
        const [w, h] = [10, 15];
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
        context.imageSmoothingQuality = 'high';
        await steadily(show, list, one => {
            cover(context, one.image, 0, 0, w, h);
            Object.assign(one, look(context.getImageData(0, 0, w, h).data));
        });
    };

    /** Small pictures of these films, a few at a time so that the media server keeps up */
    const loadPosters = async (show, items) => {
        const found = [];
        const todo = [...items];
        const abort = new AbortController();
        const late = setTimeout(() => abort.abort(), LOADING_MS);
        const worker = async () => {
            while (todo.length && !show.stopped && !abort.signal.aborted) {
                const item = todo.pop();
                const url = sized(item.posterUrl, 110);
                const image = await window.PosterramaCore.loadImage(url, abort.signal);
                if (image) found.push({ item, image });
            }
        };
        await Promise.all(Array.from({ length: AT_ONCE }, worker));
        clearTimeout(late);
        return found;
    };

    /** Every film once, without those of which the wall already gives the picture */
    const others = ({ pool, idOf }, known) => {
        const seen = new Set(known);
        return shuffle(
            pool.filter(item => item.posterUrl && !seen.has(idOf(item)) && seen.add(idOf(item)))
        );
    };

    const pictureOf = tile => tile.querySelector('img');
    /** What the wall shows now, and what it shows after this */
    const readTiles = async (show, options) => {
        await newPosters(show);
        show.tiles.forEach(one => (one.image = pictureOf(options.tiles[one.index])));
        show.tiles = show.tiles.filter(one => one.image?.naturalWidth);
    };
    const nextWall = show => show.tiles.map(one => ({ ...one, image: one.nextImage || one.image }));
    const wallPart = ({ left, top, width, height }, { w, h }) => [
        left / w,
        top / h,
        width / w,
        height / h,
    ];
    const giveWall = (show, options) =>
        show.tiles.forEach(one => one.next && options.put(one.index, one.item, one.next));

    const smaller = ({ left, top, width, height }, by) => ({
        left: left + (width * (1 - by)) / 2,
        top: top + (height * (1 - by)) / 2,
        width: width * by,
        height: height * by,
    });
    /** A place of this width somewhere on a poster of the wall, for one that comes out of it */
    const inside = ({ left, top, width, height }, wide) => {
        const by = Math.min(0.5, wide / width);
        return {
            left: left + Math.random() * width * (1 - by),
            top: top + Math.random() * height * (1 - by),
            width: width * by,
            height: height * by,
        };
    };
    const ease = x => x * x * (3 - 2 * x);

    /** Over the wall, on which nothing changes: the canvas shows the same */
    const comeUp = async (show, stage) => {
        await stage.measure();
        await stage.play(0.05);
        if (show.stopped) return;
        show.layer.style.opacity = '1';
        await wait(60);
    };
    const leave = async show => {
        if (show.stopped) return;
        move(show.layer, { opacity: [1, 0] }, 350, 0, 'ease');
        await wait(380);
        end(show);
    };
    /** Without the pictures or the graphics chip for this, the wall gets its new posters in a wave */
    const instead = options => shows.wave(options);

    // ----- The shows -----

    let recent = []; // Films that were the large poster not long ago

    /** All posters together are one large poster */
    shows.mosaic = async function mosaic(options) {
        const { hold = 9000, idOf } = options;
        const show = begin(options);
        await readTiles(show, options);
        if (show.stopped) return;
        const list = await loadPosters(show, others(options, []).slice(0, MOST_POSTERS));
        if (show.stopped) return;
        const stage = list.length >= 8 && show.tiles.length ? createStage(show) : null;
        if (!stage) return instead(options);
        const { w, h } = stage;
        await readColors(show, list);
        if (show.stopped) return;

        // A film that people know, with a poster that can be recognised from its colours
        const films = list
            .map(one => ({
                ...one,
                score:
                    one.contrast * 3 +
                    Math.min(one.vivid, 0.6) * 1.6 +
                    (Number(one.item.rating) || 0) * 0.07 +
                    Math.random() * 0.45,
            }))
            .filter(one => !recent.includes(idOf(one.item)))
            .sort((a, b) => b.score - a.score);
        const width = Math.min(w, (h * 2) / 3);
        const frame = { left: (w - width) / 2, top: (h - width * 1.5) / 2, width };
        frame.height = width * 1.5;
        let film = null;
        let url = '';
        for (const one of films.slice(0, 4)) {
            url = sized(one.item.posterUrl, width);
            if (await loadImage(url)) {
                film = one;
                break;
            }
        }
        if (show.stopped) return;
        if (!film) return instead(options);
        recent = [idOf(film.item), ...recent].slice(0, Math.min(30, Math.floor(list.length / 2)));

        // As many posters over the width as over the height: they have the shape of the large one
        const across = 24;
        const [cw, ch] = [width / across, frame.height / across];
        const more = [Math.ceil(frame.left / cw - 0.01), Math.ceil(frame.top / ch - 0.01)];
        const [columns, rows] = more.map(n => across + n * 2);
        const cells = [];
        for (let r = 0; r < rows; r++)
            for (let c = 0; c < columns; c++)
                cells.push({
                    c,
                    r,
                    left: frame.left + (c - more[0]) * cw,
                    top: frame.top + (r - more[1]) * ch,
                    width: cw,
                    height: ch,
                });
        const spots = paintTarget(stage, film.image, frame, cells, across);
        await nextFrame();
        choosePosters(cells, spots, list, columns);
        await stage.posters(list, 2 / 3);
        await stage.wall(show.tiles);
        if (show.stopped) return;

        // Every poster of the wall falls apart into many small ones
        const [mx, my] = [w / 2, h / 2];
        const from = show.tiles.map(one => ({ one, at: middle(one), taken: 0 }));
        const flights = cells.map(cell => {
            const [x, y] = middle(cell);
            // From the poster behind it, or from one a little further away
            const near = from
                .map(start => [
                    Math.hypot(start.at[0] - x, start.at[1] - y) * (0.5 + Math.random()),
                    start,
                ])
                .reduce((a, b) => (a[0] < b[0] ? a : b))[1];
            const isFirst = !near.taken++;
            const delay = (Math.hypot(near.at[0] - mx, near.at[1] - my) / Math.hypot(mx, my)) * 0.9;
            return {
                from: isFirst ? near.one : inside(near.one, cw * 2.4),
                to: cell,
                sprite: cell.poster.sprite,
                wall: isFirst ? wallPart(near.one, stage) : null,
                time: isFirst
                    ? [delay, 1.7, 1, 0]
                    : [delay + 0.05 + Math.random() ** 1.5 * 1.3, 1.5 + Math.random() * 0.5, 1, 1],
                tone: [...cell.poster.mean, 1],
            };
        });
        // A poster of the wall that no small one starts from still has to go
        from.filter(start => !start.taken).forEach(({ one }) =>
            flights.push({
                from: one,
                to: smaller(one, 0.2),
                wall: wallPart(one, stage),
                time: [0.2, 1.2, 1, 2],
            })
        );
        // The ones of the wall lie on top
        flights.sort((a, b) => !!a.wall - !!b.wall);
        stage.put(flights);
        stage.set('uMosaic', 1);
        stage.set('uWay', LEAVE);
        stage.set('uLift', 0.55);
        stage.set('uFrame', mx, my, mx, my);
        const sharp = document.createElement('img');
        sharp.className = 'wall-sharp';
        sharp.alt = '';
        sharp.src = url;
        sharp.style.cssText = `left: ${frame.left}px; top: ${frame.top}px; width: ${width}px; height: ${frame.height}px;`;
        await sharp.decode?.().catch(() => {});
        await comeUp(show, stage);
        await stage.play(5.4, time =>
            stage.set('uReveal', ease(Math.min(1, Math.max(0, time - 2.9) / 2.2)))
        );
        if (show.stopped) return;

        // From afar it is that film already. Then it is the poster itself.
        await wait(1500);
        if (show.stopped) return;
        show.layer.appendChild(sharp);
        move(sharp, { opacity: [0, 1] }, 1800, 0, 'ease-in-out');
        await wait(1850);
        if (show.stopped) return;
        giveWall(show, options);
        await stage.wall(nextWall(show));
        if (show.stopped) return;
        const still = cells.map(cell => {
            const [x, y] = middle(cell);
            return {
                from: cell,
                to: cell,
                sprite: cell.poster.sprite,
                wall: wallPart(cell, stage),
                time: [((x / w) * 0.45 + (y / h) * 0.55) * 1.9, 0.75, 0, 0],
                tone: [...cell.poster.mean, 1],
            };
        });
        stage.put(still);
        stage.set('uWay', TURN);
        await wait(hold);
        if (show.stopped) return;
        await stage.play(0.05);
        if (show.stopped) return;
        move(sharp, { opacity: [1, 0] }, 900, 0, 'ease-in-out');
        await wait(1300);
        if (show.stopped) return;
        sharp.remove();
        // Each turns over, and has a piece of the new wall on its back
        await stage.play(2.7);
        await leave(show);
    };

    /** The large poster in a few pixels for each small one, with its own colours around it */
    function paintTarget(stage, image, frame, cells, across) {
        const { w, h } = stage;
        const DETAIL = 12; // Pixels over the width of a small poster
        const zoom = (across * DETAIL) / frame.width;
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(w * zoom);
        canvas.height = Math.round(h * zoom);
        const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
        context.imageSmoothingQuality = 'high';
        // First only a few pixels, which become soft clouds
        const tiny = document.createElement('canvas');
        tiny.width = 4;
        tiny.height = 6;
        const few = tiny.getContext('2d', { alpha: false });
        few.imageSmoothingQuality = 'high';
        cover(few, image, 0, 0, 4, 6);
        cover(context, tiny, 0, 0, canvas.width, canvas.height);
        context.fillStyle = 'rgba(0, 0, 0, 0.62)';
        context.fillRect(0, 0, canvas.width, canvas.height);
        const box = [frame.left, frame.top, frame.width, frame.height].map(v => v * zoom);
        cover(context, image, ...box);
        const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
        const spots = cells.map(({ left, top, width: cw, height: ch }) => {
            const sum = [0, 0, 0, 0];
            const to = (v, most) => Math.min(most, Math.max(0, Math.round(v * zoom)));
            for (let y = to(top, height); y < to(top + ch, height); y++)
                for (let x = to(left, width); x < to(left + cw, width); x++) {
                    const at = (y * width + x) * 4;
                    for (let n = 0; n < 3; n++) sum[n] += data[at + n] / 255;
                    sum[3]++;
                }
            return sum.slice(0, 3).map(v => v / (sum[3] || 1));
        });
        stage.picture(canvas);
        return spots;
    }

    /** For every place the poster that looks like it most, without the same one side by side */
    function choosePosters(cells, spots, list, columns) {
        const used = new Map(list.map(one => [one, 0]));
        const share = cells.length / list.length;
        shuffle(cells.map((_, i) => i)).forEach(i => {
            const spot = spots[i];
            const near = new Set();
            for (let y = -2; y <= 2; y++)
                for (let x = -2; x <= 2; x++) near.add(cells[i + y * columns + x]?.poster);
            let best = Infinity;
            list.forEach(one => {
                const [r, g, b] = one.mean.map((v, n) => v - spot[n]);
                const cost =
                    2 * r * r +
                    4 * g * g +
                    3 * b * b +
                    0.12 * (used.get(one) / share) ** 2 +
                    (near.has(one) ? 3 : 0);
                if (cost >= best) return;
                best = cost;
                cells[i].poster = one;
            });
            used.set(cells[i].poster, used.get(cells[i].poster) + 1);
        });
    }

    /** All posters lie in the order of the rainbow */
    shows.rainbow = async function rainbow(options) {
        const { hold = 9000 } = options;
        const show = begin(options);
        await readTiles(show, options);
        if (show.stopped) return;
        const { tiles } = show;
        const nextId = one => options.idOf(one.item);
        const list = tiles.map(one => ({ id: one.id, image: one.image, now: one }));
        const byId = new Map(list.map(one => [one.id, one]));
        tiles.forEach(one => {
            if (!one.next) return byId.get(one.id) && (byId.get(one.id).later = one);
            const known = byId.get(nextId(one));
            if (known) return (known.later = one);
            const added = { id: nextId(one), image: one.nextImage, later: one };
            byId.set(added.id, added);
            list.push(added);
        });
        const room = Math.max(0, Math.round(MOST_POSTERS * 1.4) - list.length);
        list.push(...(await loadPosters(show, others(options, [...byId.keys()]).slice(0, room))));
        if (show.stopped) return;
        const stage = list.length >= 8 ? createStage(show) : null;
        if (!stage) return instead(options);
        const { w, h } = stage;
        await readColors(show, list);
        if (show.stopped) return;

        const { columns, rows } = gridFor(w, h, list.length);
        const count = columns * rows;
        const chosen = chooseColors(list, count);
        const [cw, ch] = [w / columns, h / rows];
        await stage.posters([...new Set(chosen)], cw / ch);
        await stage.wall(tiles);
        if (show.stopped) return;

        // The colours go along the long side, and a little across
        const along = w > h ? [0.74, 0.26] : [0.26, 0.74];
        const places = [];
        for (let r = 0; r < rows; r++)
            for (let c = 0; c < columns; c++) {
                const [x, y] = [(c + 0.5) / columns, (r + 0.5) / rows];
                const at = x * along[0] + y * along[1] + 0.035 * Math.sin(x * 5 - y * 3);
                places.push({ left: c * cw, top: r * ch, width: cw, height: ch, at });
            }
        places.sort((a, b) => a.at - b.at);
        const inOrder = inRainbow(chosen);
        const lying = places.map((place, i) => {
            const { one, hue, own } = inOrder[i];
            const even = i / count;
            // Halfway to where the rainbow would be if every colour had as many posters
            const color = colorOf(((hue * 0.6 + even * 0.4 * TOP + 1) % 1) - START);
            return { place, one, tone: [...color, own ? 0.3 : 0.8] };
        });

        const taken = new Set();
        const flights = lying.map(({ place, one, tone }) => {
            const [x, y] = middle(place);
            const mine = one.now && !taken.has(one) ? one.now : null;
            if (mine) taken.add(one);
            // The others were under the wall all the time
            const start =
                mine ||
                tiles
                    .map(tile => {
                        const [tx, ty] = middle(tile);
                        return [Math.hypot(tx - x, ty - y) * (0.5 + Math.random()), tile];
                    })
                    .reduce((a, b) => (a[0] < b[0] ? a : b))[1];
            return {
                from: mine || inside(start, cw * 1.1),
                to: place,
                sprite: one.sprite,
                wall: mine && wallPart(mine, stage),
                time: mine
                    ? [place.at * 1.1, 2, 1, 0]
                    : [0.1 + place.at * 1.1 + Math.random() * 0.4, 1.9, 1, 1],
                tone,
            };
        });
        tiles
            .filter(one => ![...taken].some(({ now }) => now === one))
            .forEach(one =>
                flights.push({
                    from: one,
                    to: smaller(one, 0.2),
                    wall: wallPart(one, stage),
                    time: [0.3, 1.3, 1, 2],
                })
            );
        flights.sort((a, b) => !!a.wall - !!b.wall);
        stage.put(flights);
        stage.set('uMosaic', 0);
        stage.set('uWay', LEAVE);
        stage.set('uLift', 0.6);
        stage.set('uAlong', ...along);
        await comeUp(show, stage);
        const [arrive, stay] = [3.7, hold / 1000];
        // It stays alive: a swell goes through it, and light
        await stage.play(arrive + stay, time => {
            const on = ease(Math.min(1, Math.max(0, time - 2.6) / 1.8));
            const off = ease(Math.min(1, Math.max(0, arrive + stay - time) / 1.2));
            stage.set('uSwell', on * off);
            stage.set('uSweep', ((time - 2.9) % 4.2) / 2.6 - 0.2);
        });
        if (show.stopped) return;

        // The ones that come after this glide to their places, the others go under them
        giveWall(show, options);
        await stage.wall(nextWall(show));
        if (show.stopped) return;
        const landed = new Set();
        const back = lying.map(({ place, one, tone }) => {
            const goal = one.later && !landed.has(one.later) ? one.later : null;
            if (goal) landed.add(goal);
            const order = 1 - place.at;
            return {
                from: place,
                to: goal || smaller(place, 0.5),
                sprite: one.sprite,
                wall: goal && wallPart(goal, stage),
                time: goal ? [0.1 + order * 0.9, 1.9, -1, 0] : [0.35 + order * 0.9, 1.5, 0, 2],
                tone,
            };
        });
        tiles
            .filter(one => !landed.has(one))
            .forEach(one =>
                back.push({
                    from: smaller(one, 0.5),
                    to: one,
                    wall: wallPart(one, stage),
                    time: [1 + Math.random() * 0.6, 1.4, 0, 1],
                })
            );
        back.sort((a, b) => !!a.wall - !!b.wall);
        stage.put(back);
        stage.set('uWay', RETURN);
        stage.set('uSwell', 0);
        stage.set('uSweep', -9);
        await stage.play(3.1);
        await leave(show);
    };

    /** As many places as there are posters, in the shape of a poster */
    function gridFor(w, h, posters) {
        const most = Math.min(MOST_POSTERS, posters < 40 ? posters * 2 : posters);
        let best = null;
        for (let columns = 3; columns <= 24; columns++) {
            const rows = Math.max(2, Math.round((columns * h * 2) / (w * 3)));
            const shape = Math.abs(Math.log((w / columns / (h / rows)) * 1.5));
            const count = columns * rows;
            if (count > most && best) break;
            const score = count * (1 - shape * 6);
            if (!best || score > best.score) best = { columns, rows, score };
        }
        return best;
    }

    // The rainbow starts at a cool red, and ends at pink
    const START = 0.04;
    const TOP = 0.93;
    const fromStart = hue => (hue + START) % 1;

    /** All of the wall, and then what the rainbow has too little of */
    function chooseColors(list, count) {
        const chosen = list.filter(one => one.now || one.later).slice(0, count);
        const rest = list.filter(one => !chosen.includes(one)).sort((a, b) => b.vivid - a.vivid);
        const bins = new Array(12).fill(0);
        const bin = one => Math.floor(fromStart(one.hue) * 12) % 12;
        chosen.forEach(one => one.vivid > 0.05 && bins[bin(one)]++);
        while (chosen.length < count && rest.length) {
            let best = 0;
            let low = Infinity;
            rest.forEach((one, i) => {
                const full = bins[bin(one)] + (one.vivid > 0.05 ? 0 : 99);
                if (full >= low) return;
                low = full;
                best = i;
            });
            const [one] = rest.splice(best, 1);
            bins[bin(one)]++;
            chosen.push(one);
        }
        // A small library: some twice
        const own = shuffle(chosen);
        for (let i = 0; chosen.length < count; i++) chosen.push(own[i % own.length]);
        return chosen;
    }

    /** By colour. One without a colour goes where the step between two colours is the largest. */
    function inRainbow(chosen) {
        const order = chosen
            .filter(one => one.vivid > 0.05)
            .map(one => ({ one, hue: fromStart(one.hue), own: true }))
            .sort((a, b) => a.hue - b.hue);
        chosen
            .filter(one => one.vivid <= 0.05)
            .forEach(one => {
                let at = 0;
                let largest = -1;
                for (let i = 0; i <= order.length; i++) {
                    const step = (order[i]?.hue ?? TOP) - (order[i - 1]?.hue ?? 0);
                    if (step > largest) [largest, at] = [step, i];
                }
                const hue = (order[at - 1]?.hue ?? 0) + largest / 2;
                order.splice(at, 0, { one, hue, own: false });
            });
        return order;
    }
})();
