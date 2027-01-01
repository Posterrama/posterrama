/**
 * Posters in space, drawn by the graphics chip: one picture for the whole screen, instead of a
 * layer for every poster. A TV moves hundreds of them this way without a hitch, and they stay sharp
 * from every side.
 *
 * All posters are of one size and lie in one stack (a texture array). designs.js says where they
 * stand, in the pixels of the page.
 */
(function () {
    'use strict';

    const VERTEX = `#version 300 es
        in vec2 aCorner;
        in vec4 aBox; // Width, top and height, and how far from the axis it turns around
        in vec4 aPlace; // The point that everything runs to, the angle, and its place in the stack
        in vec2 aLight; // How much there is, and where a mirror image ends
        uniform vec2 uScreen;
        uniform vec2 uDepth; // Of the eye, and of the axis
        out vec3 vSkin;
        out vec3 vLight;
        void main() {
            float x = (aCorner.x - 0.5) * aBox.x;
            float y = aBox.y + aCorner.y * aBox.z;
            float s = sin(aPlace.z);
            float c = cos(aPlace.z);
            float side = x * c - aBox.w * s;
            float near = -x * s - aBox.w * c + uDepth.y;
            float w = (uDepth.x - near) / uDepth.x;
            vec2 at = aPlace.xy * w + vec2(side, y);
            gl_Position = vec4(at.x / uScreen.x * 2.0 - w, w - at.y / uScreen.y * 2.0, 0.0, w);
            bool isMirror = aLight.y > 0.0;
            vSkin = vec3(aCorner.x, isMirror ? 1.0 - aCorner.y : aCorner.y, aPlace.w);
            vLight = vec3(aLight, aCorner.y * aBox.z);
        }`;
    const FRAGMENT = `#version 300 es
        precision mediump float;
        precision mediump sampler2DArray;
        in vec3 vSkin;
        in vec3 vLight;
        uniform sampler2DArray uPosters;
        uniform vec4 uSides; // Width of the screen, how dark its edges are and how far that goes
        out vec4 color;
        void main() {
            float light = vLight.x;
            if (vLight.y > 0.0) {
                float gone = clamp(vLight.z / vLight.y, 0.0, 1.0);
                light *= (1.0 - gone) * (1.0 - gone);
            }
            float edge = min(gl_FragCoord.x, uSides.x - gl_FragCoord.x) / uSides.x;
            light *= 1.0 - uSides.y * (1.0 - smoothstep(0.0, uSides.z, edge));
            color = vec4(texture(uPosters, vSkin).rgb * light, 1.0);
        }`;
    const ATTRIBUTES = { aBox: 4, aPlace: 4, aLight: 2 };
    const FLOATS = 10;
    const LONGEST = 2560;

    const contextOf = canvas =>
        canvas.getContext('webgl2', {
            alpha: false,
            antialias: true,
            depth: false,
            // Without a graphics chip it would stutter
            failIfMajorPerformanceCaveat: true,
        });
    let isAble = null;

    /**
     * A poster, fetched and read beside the page, or null when it is not there.
     * @param {string} url
     */
    const read = async url => {
        try {
            const res = await fetch(url);
            // The server sends a replacement for a poster that it cannot find
            if (!res.ok || /fallback-poster/.test(res.url)) return null;
            return await window.createImageBitmap(await res.blob());
        } catch (_) {
            return null;
        }
    };

    /** The middle of a poster in this size */
    const cut = async (poster, width, height) => {
        const by = Math.min(poster.width / width, poster.height / height);
        const [sw, sh] = [width * by, height * by];
        const part = [(poster.width - sw) / 2, (poster.height - sh) / 2, sw, sh].map(Math.round);
        try {
            return await window.createImageBitmap(poster, ...part, {
                resizeWidth: width,
                resizeHeight: height,
                resizeQuality: 'high',
            });
        } catch (_) {
            // Safari cannot make them smaller this way
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const pen = canvas.getContext('2d');
            pen.imageSmoothingQuality = 'high';
            pen.drawImage(poster, ...part, 0, 0, width, height);
            return canvas;
        }
    };

    function create({ layers, width, height, levels = 1, eye, axis = 0, sides = [0, 0.22] }) {
        const [w, h] = [window.innerWidth, window.innerHeight];
        const canvas = document.createElement('canvas');
        const gl = contextOf(canvas);
        if (!gl) return null;
        const program = gl.createProgram();
        for (const [type, text] of [
            [gl.VERTEX_SHADER, VERTEX],
            [gl.FRAGMENT_SHADER, FRAGMENT],
        ]) {
            const shader = gl.createShader(type);
            gl.shaderSource(shader, text);
            gl.compileShader(shader);
            gl.attachShader(program, shader);
        }
        gl.linkProgram(program);
        const free = () => gl.getExtension('WEBGL_lose_context')?.loseContext();
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            console.warn('[Wallart] The graphics chip says:', gl.getProgramInfoLog(program));
            free();
            return null;
        }
        gl.useProgram(program);
        const set = (name, ...values) =>
            gl[`uniform${values.length}f`](gl.getUniformLocation(program, name), ...values);

        const resize = scale => {
            canvas.width = Math.round(w * scale);
            canvas.height = Math.round(h * scale);
            gl.viewport(0, 0, canvas.width, canvas.height);
            set('uSides', canvas.width, sides[0], sides[1], 0);
        };
        let scale = Math.min(window.devicePixelRatio || 1, LONGEST / Math.max(w, h));
        resize(scale);
        set('uScreen', w, h);
        set('uDepth', eye, axis);
        gl.clearColor(0.0196, 0.0196, 0.0235, 1);

        // A corner of one poster, and then for each poster its place
        const buffer = (name, size, each, offset) => {
            const at = gl.getAttribLocation(program, name);
            gl.enableVertexAttribArray(at);
            gl.vertexAttribPointer(at, size, gl.FLOAT, false, each ? FLOATS * 4 : 0, offset);
            gl.vertexAttribDivisor(at, each ? 1 : 0);
        };
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
        buffer('aCorner', 2, false, 0);
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
        let offset = 0;
        for (const [name, size] of Object.entries(ATTRIBUTES)) {
            buffer(name, size, true, offset);
            offset += size * 4;
        }

        gl.bindTexture(gl.TEXTURE_2D_ARRAY, gl.createTexture());
        gl.texStorage3D(gl.TEXTURE_2D_ARRAY, levels, gl.RGBA8, width, height, layers);
        const rule = (name, value) => gl.texParameteri(gl.TEXTURE_2D_ARRAY, name, value);
        rule(gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        rule(gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        rule(gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        rule(gl.TEXTURE_MIN_FILTER, levels > 1 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
        const slanted = gl.getExtension('EXT_texture_filter_anisotropic');
        if (slanted && levels > 1) rule(slanted.TEXTURE_MAX_ANISOTROPY_EXT, 4);

        const waiting = []; // Pictures on their way to the chip: one for every frame
        let values = new Float32Array(0);
        let [slow, last] = [0, 0];
        let count = 0;
        const paint = () => {
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
        };
        // For the page Screens: a wall that stands still is not drawn, and a browser forgets it
        canvas.asItStands = () => {
            if (!surface.isLost) paint();
            return canvas;
        };
        const surface = {
            canvas,
            isLost: false,
            /** Puts a poster in the stack. Resolves when the chip has it. */
            async load(layer, poster) {
                const parts = await Promise.all(
                    Array.from({ length: levels }, (_, i) =>
                        cut(poster, Math.max(1, width >> i), Math.max(1, height >> i))
                    )
                );
                poster.close();
                await new Promise(resolve => waiting.push({ layer, parts, resolve }));
            },
            /** @param {number} most - Posters that may go to the chip now */
            take(most = 1) {
                for (const { layer, parts, resolve } of waiting.splice(0, most)) {
                    parts.forEach((part, level) => {
                        const size = [part.width, part.height, 1];
                        const kind = [gl.RGBA, gl.UNSIGNED_BYTE, part];
                        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, level, 0, 0, layer, ...size, ...kind);
                        part.close?.();
                    });
                    resolve();
                }
            },
            /**
             * @param {{width: number, top: number, height: number, reach?: number, x: number,
             *   y: number, angle: number, layer: number, light?: number, mirror?: number}[]} posters
             */
            draw(posters) {
                if (surface.isLost) return;
                const size = posters.length * FLOATS;
                if (values.length < size) values = new Float32Array(size);
                posters.forEach((one, i) =>
                    values.set(
                        [
                            one.width,
                            one.top,
                            one.height,
                            one.reach || 0,
                            one.x,
                            one.y,
                            one.angle,
                            one.layer,
                            one.light ?? 1,
                            one.mirror || 0,
                        ],
                        i * FLOATS
                    )
                );
                gl.bufferData(gl.ARRAY_BUFFER, values, gl.DYNAMIC_DRAW, 0, size);
                count = posters.length;
                paint();
            },
            /** Fewer pixels for a screen that cannot keep up: moving smoothly matters more */
            keepUp(now) {
                const took = now - last;
                last = now;
                if (took > 200) return; // It stood still
                slow = Math.max(0, slow + (took > 28 ? 1 : -0.2));
                if (slow < 30 || scale < 0.6) return;
                slow = 0;
                scale *= 0.8;
                resize(scale);
            },
            free,
        };
        canvas.addEventListener('webglcontextlost', () => {
            surface.isLost = true;
            waiting.splice(0).forEach(one => one.resolve());
        });
        return surface;
    }

    window.WallSurface = {
        create,
        read,
        /** Whether this screen has a graphics chip that can do it */
        isAble() {
            if (isAble === null)
                try {
                    const gl = contextOf(document.createElement('canvas'));
                    isAble = !!gl && !!window.createImageBitmap;
                    gl?.getExtension('WEBGL_lose_context')?.loseContext();
                } catch (_) {
                    isAble = false;
                }
            return isAble;
        },
    };
})();
