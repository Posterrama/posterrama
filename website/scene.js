/**
 * The room: 96 posters that rearrange themselves while the page scrolls.
 *
 * Plain WebGL2, no libraries. Every poster is one instanced quad. A stage is a function that says
 * where each quad belongs; scrolling blends from one stage to the next, poster by poster.
 */

const TILE_COUNT = 96;
const MAX_PIXELS = 9e6;
const POSTER_H = 1.5;
const FLOOR = -2.6;
const FLOATS = 17;

// Special values for the "layer" attribute, next to 0..15 for poster artwork
const BEZEL = -1;
const WIDE = 100;
const FIGURES = 200;
const SOFA = 201;

const VERTEX = `#version 300 es
precision highp float;
layout(location=0) in vec2 aCorner;
layout(location=1) in vec3 aCenter;
layout(location=2) in vec3 aRight;
layout(location=3) in vec3 aUp;
layout(location=4) in vec4 aLook;   // layer, light, alpha, glow
layout(location=5) in vec4 aShape;  // width, height, corner radius, u direction
uniform mat4 uView;
uniform float uMirror, uGrow, uFloor;
out vec2 vUv;
out vec3 vWorld;
flat out vec4 vLook;
flat out vec4 vShape;
void main() {
    vec2 c = aCorner * uGrow;
    vec3 w = aCenter + aRight * c.x + aUp * c.y;
    vWorld = w;
    if (uMirror > .5) w.y = 2. * uFloor - w.y;
    vUv = c;
    vLook = aLook;
    vShape = aShape;
    gl_Position = uView * vec4(w, 1.);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2DArray;
uniform sampler2DArray uPosters;
uniform sampler2D uSharp, uWideA, uWideB, uFigures;
uniform float uSharpLayer, uWideMix, uZoom, uMirror, uGlow, uFloor, uTime, uFog, uReflect;
uniform vec3 uEye;
in vec2 vUv;
in vec3 vWorld;
flat in vec4 vLook;
flat in vec4 vShape;
out vec4 color;

float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float corner(vec2 p, vec2 half_, float r) {
    vec2 d = abs(p) - half_ + r;
    return length(max(d, 0.)) + min(max(d.x, d.y), 0.) - r;
}
vec3 wide(vec2 uv, float lod) {
    vec2 p = (uv - .5) / (1.04 + uZoom * .12) + .5 + vec2(uZoom * .02, 0.);
    return mix(textureLod(uWideA, p, lod).rgb, textureLod(uWideB, p, lod).rgb, uWideMix);
}
void main() {
    float layer = vLook.x;
    vec2 uv = vec2(vUv.x * vShape.w + .5, .5 - vUv.y);

    if (uGlow > .5) {
        // Ambilight: the artwork itself, blurred to a few texels, spilling onto the wall
        if (vLook.w <= .001 || layer >= 200. || layer < 0.) discard;
        vec2 g = clamp((uv - .5) * .8 + .5, .02, .98);
        vec3 c = layer < 99. ? textureLod(uPosters, vec3(g, layer), 6.).rgb : wide(g, 7.);
        vec2 p = max(abs(vUv) - .32, 0.);
        float f = exp(-dot(p, p) * 11.) * smoothstep(1.25, .55, max(abs(vUv.x), abs(vUv.y)));
        float n = (hash(gl_FragCoord.xy + uTime) - .5) / 160.;
        color = vec4(c * c * f * vLook.w * vLook.z + n * f, 0.);
        return;
    }

    vec2 size = vShape.xy;
    float edge = corner(vUv * size, size * .5, vShape.z);
    float aa = fwidth(edge);
    float a = 1. - smoothstep(-aa, aa * .3, edge);
    vec3 c;
    float blur = 0.;
    if (uMirror > .5) blur = 1.6 + (vWorld.y - uFloor) * .9;

    if (layer < -.5) {
        c = vec3(.018) + smoothstep(-.05, 0., edge) * vec3(.05, .048, .045);
    } else if (layer < 99.) {
        vec2 w = uv;
        if (uMirror > .5) w.x += sin(vWorld.y * 23. + vWorld.x * 3.) * .006 * (1. + vWorld.y - uFloor);
        c = uMirror > .5
            ? textureLod(uPosters, vec3(w, layer), blur).rgb
            : texture(uPosters, vec3(w, layer), -.35).rgb;
        if (abs(layer - uSharpLayer) < .5 && uMirror < .5) c = texture(uSharp, w, -.3).rgb;
        // A soft light from above, and a sliver of light on the top edge
        c *= .93 + .13 * vUv.y;
        c += smoothstep(-.022, 0., edge) * max(vUv.y, 0.) * .16;
    } else if (layer < 199.) {
        c = wide(uv, blur);
    } else {
        vec2 s = vec2(uv.x, (uv.y + (layer - 200.)) * .5);
        vec4 t = textureLod(uFigures, s, uMirror > .5 ? 2.5 : 0.);
        a = t.a;
        c = vec3(.006, .006, .008) + t.rgb * .16;
    }
    float light = vLook.y;
    float dist = length(vWorld - uEye);
    if (layer < 199.) light *= exp(-max(dist - 9., 0.) * uFog);
    if (uMirror > .5) light *= .42 * uReflect * exp(-(vWorld.y - uFloor) * .55);
    a *= vLook.z;
    if (a < .004) discard;
    c *= light;
    c += (hash(gl_FragCoord.xy + uTime) - .5) / 220.;
    color = vec4(c * a, a);
}`;

const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const mix = (a, b, t) => a + (b - a) * t;
const ease = t => t * t * t * (t * (t * 6 - 15) + 10);

function random(seed) {
    let s = seed;
    return () => {
        s = (s * 16807) % 2147483647;
        return s / 2147483647;
    };
}

function lookAt(eye, target) {
    const z = [eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]];
    const zl = Math.hypot(...z);
    z.forEach((v, i) => (z[i] = v / zl));
    const xl = Math.hypot(z[2], z[0]);
    const x = [z[2] / xl, 0, -z[0] / xl];
    const y = [z[1] * x[2], z[2] * x[0] - z[0] * x[2], -z[1] * x[0]];
    const d = v => -(v[0] * eye[0] + v[1] * eye[1] + v[2] * eye[2]);
    return [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, d(x), d(y), d(z), 1];
}

function multiply(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++)
        for (let r = 0; r < 4; r++)
            o[c * 4 + r] =
                a[r] * b[c * 4] +
                a[4 + r] * b[c * 4 + 1] +
                a[8 + r] * b[c * 4 + 2] +
                a[12 + r] * b[c * 4 + 3];
    return o;
}

/** Two silhouettes on one canvas: a parent and child from behind, and people on a sofa. */
function drawFigures() {
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 2048;
    const g = canvas.getContext('2d');
    g.fillStyle = '#000';
    const person = (x, base, h, reach) => {
        const u = h / 100;
        g.save();
        g.translate(x, base);
        g.scale(u, u);
        g.beginPath();
        g.ellipse(0, -92, 6.1, 7.6, 0, 0, 7);
        g.fill();
        g.beginPath();
        // Neck, shoulders, coat, legs
        g.moveTo(-3, -87);
        g.bezierCurveTo(-3, -82, -13, -82, -14.5, -76);
        g.bezierCurveTo(-17, -66, -18, -54, -17, -45);
        g.lineTo(-13.6, -45);
        g.bezierCurveTo(-13.4, -54, -12, -61, -11, -66);
        g.bezierCurveTo(-11, -56, -12.5, -46, -12.5, -38);
        g.lineTo(-9.6, -37);
        g.lineTo(-8.6, -3);
        g.bezierCurveTo(-10.5, -1.5, -10.5, 0, -9, 0);
        g.lineTo(-2.2, 0);
        g.lineTo(-0.7, -36);
        g.lineTo(0.7, -36);
        g.lineTo(2.2, 0);
        g.lineTo(9, 0);
        g.bezierCurveTo(10.5, 0, 10.5, -1.5, 8.6, -3);
        g.lineTo(9.6, -37);
        g.lineTo(12.5, -38);
        g.bezierCurveTo(12.5, -46, 11, -56, 11, -66);
        if (reach) {
            g.lineTo(reach[0], reach[1]);
            g.lineTo(reach[0] + 3, reach[1] - 2);
            g.bezierCurveTo(19, -58, 17, -72, 14.5, -76);
        } else {
            g.bezierCurveTo(12, -61, 13.4, -54, 13.6, -45);
            g.lineTo(17, -45);
            g.bezierCurveTo(18, -54, 17, -66, 14.5, -76);
        }
        g.bezierCurveTo(13, -82, 3, -82, 3, -87);
        g.fill();
        g.restore();
    };
    person(400, 1016, 960, [21, -44]);
    person(690, 1016, 560, null);
    // The child reaches up to the parent's hand
    g.lineCap = 'round';
    g.lineWidth = 27;
    g.strokeStyle = '#000';
    g.beginPath();
    g.moveTo(622, 606);
    g.quadraticCurveTo(596, 640, 612, 596);
    g.stroke();

    g.save();
    g.translate(0, 1024);
    const rr = (x, y, w, h, r) => {
        g.beginPath();
        g.roundRect(x, y, w, h, r);
        g.fill();
    };
    rr(60, 610, 904, 414, 60);
    rr(20, 700, 130, 324, 50);
    rr(874, 700, 130, 324, 50);
    const head = (x, y, s) => {
        g.beginPath();
        g.ellipse(x, y, 52 * s, 64 * s, 0, 0, 7);
        g.fill();
        g.beginPath();
        g.moveTo(x - 20 * s, y + 30);
        g.lineTo(x + 20 * s, y + 30);
        g.bezierCurveTo(x + 24 * s, y + 100, x + 120 * s, y + 90, x + 130 * s, y + 200);
        g.lineTo(x - 130 * s, y + 200);
        g.bezierCurveTo(x - 120 * s, y + 90, x - 24 * s, y + 100, x - 20 * s, y + 30);
        g.fill();
    };
    head(400, 500, 1);
    head(590, 530, 0.9);
    // The cat got the good spot
    g.beginPath();
    g.ellipse(800, 590, 46, 62, 0, 0, 7);
    g.ellipse(800, 520, 34, 30, 0, 0, 7);
    g.fill();
    g.beginPath();
    g.moveTo(770, 512);
    g.lineTo(772, 468);
    g.lineTo(796, 494);
    g.lineTo(806, 494);
    g.lineTo(829, 468);
    g.lineTo(831, 512);
    g.fill();
    g.restore();
    return canvas;
}

export class Room {
    constructor(canvas, posters, { still = false } = {}) {
        this.canvas = canvas;
        this.posters = posters;
        this.still = still;
        const gl = canvas.getContext('webgl2', {
            alpha: false,
            antialias: true,
            powerPreference: 'high-performance',
        });
        if (!gl) throw new Error('WebGL2 is not available');
        this.gl = gl;
        this.stage = 0;
        this.pointer = { x: 0, y: 0, sx: 0, sy: 0, active: false };
        this.hover = -1;
        this.start = performance.now();
        this.ready = new Float32Array(posters.length);
        this.loaded = new Uint8Array(posters.length);
        this.quality = 1;
        this.slow = 0;
        this.fast = 0;
        this.drops = 0;
        this.sharpLayer = -9;
        this.wideMix = 0;
        this.wideAt = 0;
        this.wideIndex = 0;
        this.small = Math.min(window.innerWidth, window.innerHeight) < 600;

        const r = random(4242);
        this.tiles = Array.from({ length: TILE_COUNT }, (_, i) => ({
            i,
            art: 0,
            next: 0,
            flip: 0,
            flipping: false,
            flipDelay: 0,
            seed: r(),
            seed2: r(),
            lift: 0,
            boot: 0,
        }));
        // Deal the artwork so that neighbours on the 16-column wall never match
        const n = posters.length;
        this.tiles.forEach((t, i) => {
            const row = Math.floor(i / 16);
            t.art = t.next = ((i % 16) * 5 + row * 7) % n;
        });
        this.hero = 24; // The poster that takes the lead in Cinema and Screensaver
        this.tiles[this.hero].art = this.tiles[this.hero].next = 0;

        this.setup();
        this.resize();
        this.load();
    }

    setup() {
        const gl = this.gl;
        const compile = (type, src) => {
            const s = gl.createShader(type);
            gl.shaderSource(s, src);
            gl.compileShader(s);
            if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
                throw new Error(gl.getShaderInfoLog(s));
            }
            return s;
        };
        const p = (this.program = gl.createProgram());
        gl.attachShader(p, compile(gl.VERTEX_SHADER, VERTEX));
        gl.attachShader(p, compile(gl.FRAGMENT_SHADER, FRAGMENT));
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
        gl.useProgram(p);
        this.u = {};
        for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) {
            const { name } = gl.getActiveUniform(p, i);
            this.u[name] = gl.getUniformLocation(p, name);
        }

        const corners = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, corners);
        gl.bufferData(
            gl.ARRAY_BUFFER,
            new Float32Array([-0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5]),
            gl.STATIC_DRAW
        );
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

        this.data = new Float32Array(FLOATS * (TILE_COUNT + 40));
        this.buffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
        gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW);
        let offset = 0;
        [3, 3, 3, 4, 4].forEach((size, i) => {
            gl.enableVertexAttribArray(i + 1);
            gl.vertexAttribPointer(i + 1, size, gl.FLOAT, false, FLOATS * 4, offset);
            gl.vertexAttribDivisor(i + 1, 1);
            offset += size * 4;
        });

        const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
        const texture = (unit, target) => {
            const t = gl.createTexture();
            gl.activeTexture(gl.TEXTURE0 + unit);
            gl.bindTexture(target, t);
            gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
            gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            if (aniso) gl.texParameterf(target, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8);
            return t;
        };
        const w = (this.layerW = this.small ? 768 : 1024);
        const h = (this.layerH = w * 1.5);
        texture(0, gl.TEXTURE_2D_ARRAY);
        gl.texStorage3D(
            gl.TEXTURE_2D_ARRAY,
            Math.floor(Math.log2(Math.max(w, h))) + 1,
            gl.RGBA8,
            w,
            h,
            this.posters.length
        );
        const blank = new Uint8Array([0, 0, 0, 255]);
        for (let i = 1; i <= 4; i++) {
            texture(i, gl.TEXTURE_2D);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, blank);
        }
        this.upload(4, drawFigures());
        gl.uniform1i(this.u.uPosters, 0);
        gl.uniform1i(this.u.uSharp, 1);
        gl.uniform1i(this.u.uWideA, 2);
        gl.uniform1i(this.u.uWideB, 3);
        gl.uniform1i(this.u.uFigures, 4);
        gl.uniform1f(this.u.uFloor, FLOOR);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.clearColor(0.024, 0.022, 0.026, 1);
    }

    upload(unit, source) {
        const gl = this.gl;
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
        gl.generateMipmap(gl.TEXTURE_2D);
    }

    async image(src) {
        const img = new Image();
        img.src = src;
        await img.decode();
        return img;
    }

    load() {
        const gl = this.gl;
        this.posters.forEach(async (poster, i) => {
            try {
                const img = await this.image(`posters/${poster.slug}.webp`);
                let source = img;
                if (this.small) {
                    source = document.createElement('canvas');
                    source.width = this.layerW;
                    source.height = this.layerH;
                    source.getContext('2d').drawImage(img, 0, 0, this.layerW, this.layerH);
                }
                gl.activeTexture(gl.TEXTURE0);
                gl.texSubImage3D(
                    gl.TEXTURE_2D_ARRAY,
                    0,
                    0,
                    0,
                    i,
                    this.layerW,
                    this.layerH,
                    1,
                    gl.RGBA,
                    gl.UNSIGNED_BYTE,
                    source
                );
                this.loaded[i] = 1;
                this.mipsDirty = true;
            } catch (_) {
                /* A missing poster simply stays dark */
            }
        });
    }

    async sharpen(index) {
        if (this.sharpFor === index) return;
        this.sharpFor = index;
        try {
            const img = await this.image(`posters/${this.posters[index].slug}-l.webp`);
            if (this.sharpFor !== index) return;
            this.upload(1, img);
            this.sharpLayer = index;
        } catch (_) {
            /* The normal size stays in place */
        }
    }

    async loadWide(now) {
        if (this.wideBusy) return;
        const wides = this.posters.filter(p => p.wide);
        if (!this.wideStarted) {
            this.wideStarted = this.wideBusy = true;
            try {
                this.upload(2, await this.image(`posters/${wides[0].slug}-wide.webp`));
                this.wide = wides[0];
                this.onWide?.(wides[0]);
            } finally {
                this.wideBusy = false;
                this.wideAt = now;
            }
            return;
        }
        if (this.still || now - this.wideAt < 6500) return;
        this.wideBusy = true;
        const next = (this.wideIndex + 1) % wides.length;
        try {
            const img = await this.image(`posters/${wides[next].slug}-wide.webp`);
            this.upload(3, img);
            this.onWide?.(wides[next]);
            const from = performance.now();
            const fade = () => {
                this.wideMix = clamp((performance.now() - from) / 1600);
                if (this.wideMix < 1) return requestAnimationFrame(fade);
                this.upload(2, img);
                this.wideMix = 0;
                this.wideIndex = next;
                this.wide = wides[next];
                this.wideAt = performance.now();
                this.wideBusy = false;
            };
            fade();
        } catch (_) {
            this.wideBusy = false;
            this.wideAt = now;
        }
    }

    resize() {
        const w = this.canvas.clientWidth;
        const h = this.canvas.clientHeight;
        // Every pixel of the screen, up to what a normal graphics card draws at 60 frames a second
        const full = Math.min(window.devicePixelRatio || 1, Math.sqrt(MAX_PIXELS / (w * h)));
        const scale = Math.max(Math.min(full, 0.75), full * this.quality);
        this.canvas.width = Math.round(w * scale);
        this.canvas.height = Math.round(h * scale);
        this.aspect = w / h;
        this.width = w;
        this.height = h;
        this.portrait = this.aspect < 0.85;
        this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
        this.buildStages();
    }

    /** Where every poster belongs, per stage. `k` = size, `l` = light, `g` = glow on the wall. */
    buildStages() {
        const tiles = this.tiles;
        const hero = this.hero;
        const others = tiles.filter(t => t.i !== hero).map(t => t.i);
        const order = new Map(others.map((id, n) => [id, n]));
        const P = this.portrait;
        const put = (x, y, z, o = {}) => ({
            x,
            y,
            z,
            ry: 0,
            rz: 0,
            k: 1,
            l: 1,
            g: 0,
            a: 1,
            ...o,
        });

        // 0. The wall: a curved gallery, six posters high
        const R = 13;
        const wall = i => {
            const col = i % 16;
            const row = Math.floor(i / 16);
            const a = ((col - 7.5) * 1.09) / R;
            return put(Math.sin(a) * R, FLOOR + 0.86 + row * 1.6, 4 - Math.cos(a) * R, {
                ry: -a,
                g: row === 0 ? 0.12 : 0,
            });
        };

        // 1. Cinema: one lightbox at the end of a corridor of dimmed posters
        const cinemaK = 2.45;
        const cinemaY = FLOOR + 0.72 + (POSTER_H * cinemaK) / 2;
        const foyer = i => {
            if (i === hero) return put(0, cinemaY, 0, { k: cinemaK, l: 1.12, g: 0.75 });
            const n = order.get(i);
            const side = n % 2 ? 1 : -1;
            const slot = Math.floor(n / 4);
            const row = Math.floor(n / 2) % 2;
            return put(side * 4.6, FLOOR + 1.35 + row * 2.05, 5 - slot * 1.75, {
                ry: (-side * Math.PI) / 2,
                k: 1.2,
                l: 0.42,
                g: 0,
            });
        };

        // 2. Wallart: 16 by 6 portrait posters are exactly one 16:9 television
        const cell = 0.42;
        const tvY = 0.35;
        const mosaic = i => {
            const col = i % 16;
            const row = Math.floor(i / 16);
            return put((col - 7.5) * cell, tvY + (row - 2.5) * cell * POSTER_H, 0.02, {
                k: cell * 0.985,
                l: 1.05,
                g: 0.3,
            });
        };
        this.tv = { w: 16 * cell, h: 6 * cell * POSTER_H, y: tvY };

        // 3. Screensaver: the television shows one scene, the poster floats in its corner
        const sleep = i => {
            if (i === hero)
                return put(-this.tv.w * 0.37, tvY - this.tv.h * 0.13, 0.06, { k: 1.02, l: 1.05 });
            const n = order.get(i);
            const a = (n / others.length) * Math.PI * 2;
            return put(Math.cos(a) * 13, tvY + Math.sin(a) * 9, -7 - (n % 5), {
                k: 0.8,
                l: 0.0,
                ry: n,
                a: 0,
            });
        };

        // 4. The whole house: several screens, each with its own programme
        const screens = [
            { cols: 8, rows: 3, k: 0.47, x: -1.15, y: 0.95, z: 0, ry: 0.14 },
            { cols: 1, rows: 1, k: 1.62, x: 1.95, y: -0.3, z: 0.9, ry: -0.22 },
            { cols: 8, rows: 3, k: 0.23, x: 3.35, y: 1.75, z: -1, ry: -0.32 },
            { cols: 4, rows: 2, k: 0.36, x: -2.2, y: -1.15, z: 0.9, ry: 0.28 },
            { cols: 3, rows: 4, k: 0.25, x: -0.15, y: -1.3, z: 1.1, ry: 0.06 },
            { cols: 1, rows: 1, k: 0.86, x: 3.75, y: -0.75, z: 0.1, ry: -0.45 },
        ];
        if (P) {
            screens[0] = { ...screens[0], x: 0, y: 1.75, k: 0.42, ry: 0 };
            screens[1] = { ...screens[1], x: 0.95, y: -0.35, k: 1.35 };
            screens[3] = { ...screens[3], x: -0.95, y: -0.1, k: 0.3 };
            screens[4] = { ...screens[4], x: -0.9, y: -1.3, k: 0.22 };
            screens[2] = { ...screens[2], x: -0.7, y: 3.15, k: 0.2, z: 0, ry: 0 };
            screens[5] = { ...screens[5], x: 1.15, y: 3.15, k: 0.55, z: 0, ry: 0 };
        }
        const slots = [];
        screens.forEach((s, si) => {
            for (let r = 0; r < s.rows; r++)
                for (let c = 0; c < s.cols; c++) {
                    const lx = (c - (s.cols - 1) / 2) * s.k;
                    const ly = (r - (s.rows - 1) / 2) * s.k * POSTER_H;
                    slots.push(
                        put(s.x + Math.cos(s.ry) * lx, s.y + ly, s.z - Math.sin(s.ry) * lx + 0.03, {
                            ry: s.ry,
                            k: s.k * (s.cols > 1 ? 0.985 : 1),
                            g: s.cols > 1 ? 0.18 : 0.55,
                            screen: si,
                        })
                    );
                }
        });
        this.screens = screens;
        // The lead poster keeps the portrait screen, the rest fill the others in order
        const lead = slots.findIndex(s => s.screen === 1);
        const leadSlot = slots.splice(lead, 1)[0];
        const house = i => {
            if (i === hero) return leadSlot;
            const n = order.get(i);
            if (n < slots.length) return slots[n];
            return put((n % 7) - 3, 8, -6, { k: 0.5, a: 0, l: 0 });
        };

        // 5. Flying through the collection
        const tunnel = i => {
            const ring = Math.floor(i / 8);
            const angle = ((i % 8) + (ring % 2) * 0.5) * (Math.PI / 4) + tiles[i].seed * 0.35;
            return put(0, 0, 0, { ring, angle, k: 1.25 + tiles[i].seed2 * 0.5, l: 0.95 });
        };

        const build = fn => tiles.map(t => fn(t.i));
        const shiftX = P ? 0 : 0.42;
        const shiftY = P ? 0.36 : 0;
        const back = P ? clamp(0.62 / this.aspect, 1, 2) : clamp(1.6 / this.aspect, 1, 1.5);
        this.stages = [
            {
                at: build(wall),
                eye: [0, -1.35, P ? 6.4 : 4.1],
                to: [0, P ? 0.1 : -0.62, -9],
                shift: [0, P ? 0.12 : 0.06],
                fog: 0.05,
            },
            {
                at: build(foyer),
                eye: [P ? 0 : -0.9, -0.55, 9.2 * (P ? 1.32 : 1) * back],
                to: [0, -0.35, 0],
                shift: [shiftX, shiftY * 0.8],
                fog: 0.1,
            },
            {
                at: build(mosaic),
                eye: [P ? 0 : 0.9, 0.1, 10 * back * (P ? 1.45 : 1)],
                to: [0, 0.05, 0],
                shift: [shiftX, shiftY],
                fog: 0.05,
            },
            {
                at: build(sleep),
                eye: [0, -0.25, 9.8 * back * (P ? 1.45 : 1)],
                to: [0, -0.12, 0],
                shift: [shiftX, shiftY],
                fog: 0.02,
            },
            {
                at: build(house),
                eye: [P ? 0 : 0.2, 0, 11.4 * back * (P ? 1.1 : 1)],
                to: [P ? 0 : 0.62, 0.05, 0],
                shift: [shiftX, shiftY * 0.9],
                fog: 0.04,
            },
            { at: build(tunnel), eye: [0, 0, 6], to: [0, 0, -10], shift: [0, 0], fog: 0.085 },
        ];
        // How late each poster leaves for the next stage, 0..1
        // Portrait cameras stand further back, so the haze has to be thinner there
        if (P) this.stages.forEach(s => (s.fog *= 0.3));
        this.delays = tiles.map(t => {
            const col = t.i % 16;
            const row = Math.floor(t.i / 16);
            return [
                clamp(Math.abs(col - 7.5) / 9 + t.seed * 0.2),
                clamp(t.seed * 0.9),
                clamp(Math.hypot(col - 7.5, (row - 2.5) * 1.5) / 10 + t.seed * 0.1),
                clamp(t.seed),
                clamp(t.seed2),
            ];
        });
    }

    flip(tile, delay = 0, art = null) {
        if (tile.flipping) return;
        let next = art;
        if (next === null) {
            next = Math.floor(Math.random() * this.posters.length);
            const around = [-1, 1, -16, 16].map(d => this.tiles[tile.i + d]?.art);
            for (let n = 0; n < 6 && (next === tile.art || around.includes(next)); n++)
                next = (next + 1) % this.posters.length;
        }
        tile.next = next;
        tile.flipping = true;
        tile.flip = 0;
        tile.flipDelay = delay;
    }

    /** All posters turn over, rippling out from one spot */
    wave() {
        const cx = Math.random() * 16;
        const cy = Math.random() * 6;
        this.tiles.forEach(t => {
            if (t.i === this.hero) return;
            const d = Math.hypot((t.i % 16) - cx, (Math.floor(t.i / 16) - cy) * 1.4);
            this.flip(t, d * 0.085);
        });
    }

    direct(now, dt) {
        const near = Math.round(this.stage);
        if (!this.still) {
            if (now > (this.nextFlip || 0) && near !== 3) {
                this.nextFlip = now + (near === 1 ? 900 : 230);
                const t = this.tiles[Math.floor(Math.random() * TILE_COUNT)];
                if (t.i !== this.hero) this.flip(t);
            }
            if (near === 2 && now > (this.nextWave || 0)) {
                if (this.nextWave) this.wave();
                this.nextWave = now + 5200;
            }
            if (near !== 2) this.nextWave = now + 900;
            const lead = this.tiles[this.hero];
            if ((near === 1 || near === 4) && !lead.flipping) {
                this.leadAt ??= now + 5200;
                if (now > this.leadAt) {
                    this.leadAt = now + 5600;
                    this.flip(lead, 0, (lead.art + 1) % this.posters.length);
                }
            } else if (near !== 1 && near !== 4) this.leadAt = undefined;
        }
        if (near === 3) {
            this.loadWide(now);
            const lead = this.tiles[this.hero];
            const wanted = this.wide && this.posters.indexOf(this.wide);
            if (this.wide && this.wideMix === 0 && lead.art !== wanted) this.flip(lead, 0, wanted);
        }
        if (Math.abs(this.stage - 2.4) < 0.8) this.loadWide(now);
        if (near === 1 || near === 4) this.sharpen(this.tiles[this.hero].next);

        for (const t of this.tiles) {
            if (t.flipping) {
                if (t.flipDelay > 0) t.flipDelay -= dt;
                else {
                    t.flip += dt / (t.i === this.hero ? 1.25 : 0.95);
                    if (t.flip >= 1) {
                        t.art = t.next;
                        t.flip = 0;
                        t.flipping = false;
                    }
                }
            }
            t.lift += ((t.i === this.hover ? 1 : 0) - t.lift) * (1 - Math.exp(-dt * 9));
        }
    }

    view(now) {
        const s = clamp(this.stage, 0, this.stages.length - 1);
        const a = Math.floor(s);
        const b = Math.min(a + 1, this.stages.length - 1);
        const t = ease(s - a);
        const A = this.stages[a];
        const B = this.stages[b];
        const p = this.pointer;
        const drift = this.still ? 0 : now / 1000;
        const m = i => mix(A.eye[i], B.eye[i], t);
        const eye = [
            m(0) + p.sx * 0.55 + Math.sin(drift * 0.13) * 0.18,
            m(1) - p.sy * 0.22 + Math.sin(drift * 0.17) * 0.05,
            m(2),
        ];
        // Walk in from the back of the room
        eye[2] += (1 - ease(clamp(this.boot || 0))) * 3.2 * (1 - clamp(s));
        const to = [0, 1, 2].map(i => mix(A.to[i], B.to[i], t));
        const f = 1 / Math.tan((40 * Math.PI) / 360);
        const n = 0.1;
        const r = 80;
        const sx = mix(A.shift[0], B.shift[0], t);
        const sy = mix(A.shift[1], B.shift[1], t);
        const proj = [
            f / this.aspect,
            0,
            0,
            0,
            0,
            f,
            0,
            0,
            -sx,
            -sy,
            (r + n) / (n - r),
            -1,
            0,
            0,
            (2 * r * n) / (n - r),
            0,
        ];
        this.eye = eye;
        this.matrix = multiply(proj, lookAt(eye, to));
        this.fog = mix(A.fog, B.fog, t);
        return { a, b, t: s - a, s };
    }

    /** World position to CSS pixels */
    project(x, y, z) {
        const m = this.matrix;
        const w = m[3] * x + m[7] * y + m[11] * z + m[15];
        return [
            (((m[0] * x + m[4] * y + m[8] * z + m[12]) / w) * 0.5 + 0.5) * this.width,
            (0.5 - ((m[1] * x + m[5] * y + m[9] * z + m[13]) / w) * 0.5) * this.height,
        ];
    }

    place(tile, blend, now) {
        const { a, b, t } = blend;
        const spread = 0.55;
        const delay = a < 5 ? this.delays[tile.i][a] : 0;
        const e = ease(clamp(t * (1 + spread) - delay * spread));
        const from = this.resolve(this.stages[a].at[tile.i], now, tile);
        const to = e > 0 && b !== a ? this.resolve(this.stages[b].at[tile.i], now, tile) : from;
        const o = {};
        for (const key of ['x', 'y', 'z', 'ry', 'rz', 'k', 'l', 'g', 'a'])
            o[key] = mix(from[key], to[key], e);
        // Travelling posters swing through the room
        const arc = Math.sin(e * Math.PI);
        if (arc > 0.001 && !this.still) {
            o.z += arc * (1.2 + tile.seed * 2.2) * (tile.i === this.hero ? 0.3 : 1);
            o.y += arc * (tile.seed2 - 0.4) * 1.4;
            o.rz += arc * (tile.seed - 0.5) * 0.9;
            o.ry += arc * (tile.seed2 - 0.5) * 1.8;
        }
        return o;
    }

    resolve(p, now, tile) {
        if (p.ring === undefined) return p;
        const speed = this.still ? 0 : now / 1000;
        const gap = 2.3;
        const depth = 12 * gap;
        const z = (((p.ring * gap + tile.seed * 1.4 + speed * 0.9) % depth) + depth) % depth;
        const a = p.angle + speed * 0.02;
        const x = Math.cos(a) * (this.portrait ? 3 : 5.2 + tile.seed2 * 1.4);
        return {
            ...p,
            x,
            y: Math.sin(a) * (this.portrait ? 4.2 : 3.3 + tile.seed * 0.9),
            z: 5.5 - depth + z,
            ry: -Math.sign(x) * Math.min(0.75, Math.abs(x) * 0.14),
            rz: (tile.seed - 0.5) * 0.16,
            l: p.l * clamp((depth - z) / 2.2) * clamp(z / 5),
        };
    }

    collect(blend, now) {
        const items = [];
        const { s } = blend;
        const weight = (k, width = 0.5) => clamp(1 - Math.abs(s - k) / width);
        const add = (group, x, y, z, w, h, ry, layer, light, alpha, glow, radius) => {
            const c = Math.cos(ry);
            const n = Math.sin(ry);
            items.push({
                group,
                d: Math.hypot(x - this.eye[0], y - this.eye[1], z - this.eye[2]),
                v: [x, y, z, w * c, 0, -w * n, 0, h, 0, layer, light, alpha, glow, w, h, radius, 1],
            });
        };

        for (const t of this.tiles) {
            const o = this.place(t, blend, now);
            if (o.a < 0.01) continue;
            const intro = ease(clamp(((this.boot || 0) * 2.6 - 0.35 - t.seed * 1.25) / 0.55));
            const turn = t.flipping && t.flipDelay <= 0 ? ease(clamp(t.flip)) * Math.PI : 0;
            const ry = o.ry + turn;
            const w = o.k * (1 + t.lift * 0.07);
            const h = w * POSTER_H;
            const cy = Math.cos(ry);
            const sy = Math.sin(ry);
            const cz = Math.cos(o.rz);
            const sz = Math.sin(o.rz);
            const right = [cz * cy, sz, -cz * sy];
            const up = [-sz * cy, cz, sz * sy];
            let z = o.z + (turn ? Math.sin(turn) * w * 0.35 : 0);
            if (t.lift > 0.01) z += t.lift * 0.35;
            const n = [
                right[1] * up[2] - right[2] * up[1],
                right[2] * up[0] - right[0] * up[2],
                right[0] * up[1] - right[1] * up[0],
            ];
            const view = [this.eye[0] - o.x, this.eye[1] - o.y, this.eye[2] - z];
            const facing = n[0] * view[0] + n[1] * view[1] + n[2] * view[2] >= 0;
            const art = turn > Math.PI / 2 ? t.next : t.art;
            const shade = turn ? 1 - Math.sin(turn) * 0.45 : 1;
            const light = o.l * intro * this.ready[art] * shade * (1 + t.lift * 0.35);
            items.push({
                group: 2,
                d: Math.hypot(...view),
                tile: t,
                box: [o.x, o.y, z, right, up, w, h],
                v: [
                    o.x,
                    o.y,
                    z,
                    right[0] * w,
                    right[1] * w,
                    right[2] * w,
                    up[0] * h,
                    up[1] * h,
                    up[2] * h,
                    art,
                    light,
                    o.a,
                    o.g * intro * this.ready[art],
                    w,
                    h,
                    0.022 * w,
                    facing ? 1 : -1,
                ],
            });
        }

        // Frames and televisions
        const cinema = weight(1);
        if (cinema > 0) {
            const lead = this.stages[1].at[this.hero];
            const w = lead.k + 0.16;
            const h = lead.k * POSTER_H + 0.16;
            add(0, 0, lead.y, -0.05, w, h, 0, BEZEL, 1, cinema, 0, 0.05);
        }
        const tv = clamp(1 - Math.max(0, Math.abs(s - 2.5) - 0.5) / 0.4);
        if (tv > 0) {
            add(
                0,
                0,
                this.tv.y,
                -0.05,
                this.tv.w + 0.14,
                this.tv.h + 0.14,
                0,
                BEZEL,
                1,
                tv,
                0,
                0.06
            );
        }
        const wide = clamp((s - 2.45) / 0.4) * clamp((3.55 - s) / 0.4);
        if (wide > 0 && this.wide) {
            add(1, 0, this.tv.y, 0.0, this.tv.w, this.tv.h, 0, WIDE, 0.92, wide, 1.15, 0.03);
        }
        const house = weight(4, 0.6);
        if (house > 0) {
            for (const sc of this.screens) {
                const w = sc.cols * sc.k + 0.1;
                const h = sc.rows * sc.k * POSTER_H + 0.1;
                add(0, sc.x, sc.y, sc.z - 0.03, w, h, sc.ry, BEZEL, 1, house, 0, 0.05);
            }
        }
        // People, for scale
        const people = clamp(1 - s / 0.35) * ease(clamp((this.boot || 0) * 1.6 - 0.2));
        if (people > 0) {
            const x = this.portrait ? 0.5 : clamp(this.aspect * 1.85, 1.2, 4.2);
            add(3, x, FLOOR + 1.1, -3.2, 2.2, 2.2, 0, FIGURES, 1, people, 0, 0);
        }
        const sofa = clamp(1 - Math.abs(s - 3) / 0.4);
        if (sofa > 0) {
            const size = 5.0;
            add(3, 1.2, -1.28 + (1 - ease(sofa)) * -2, 2.4, size, size, 0, SOFA, 1, sofa, 0, 0);
        }
        items.sort((p, q) => p.group - q.group || q.d - p.d);
        return items;
    }

    pick(items) {
        const p = this.pointer;
        this.hover = -1;
        if (!p.active || this.still) return;
        const near = Math.round(this.stage);
        if (near === 3 || near === 5) return;
        for (let i = items.length - 1; i >= 0; i--) {
            const it = items[i];
            if (!it.tile || it.v[11] < 0.5) continue;
            const [x, y, z, r, u, w, h] = it.box;
            const c = this.project(x, y, z);
            const e = this.project(x + (r[0] * w) / 2, y + (r[1] * w) / 2, z + (r[2] * w) / 2);
            const f = this.project(x + (u[0] * h) / 2, y + (u[1] * h) / 2, z + (u[2] * h) / 2);
            const ax = e[0] - c[0];
            const ay = e[1] - c[1];
            const bx = f[0] - c[0];
            const by = f[1] - c[1];
            const det = ax * by - ay * bx;
            if (Math.abs(det) < 1) continue;
            const dx = p.px - c[0];
            const dy = p.py - c[1];
            const s = (dx * by - dy * bx) / det;
            const t = (ax * dy - ay * dx) / det;
            if (Math.abs(s) <= 1 && Math.abs(t) <= 1) {
                this.hover = it.tile.i;
                return;
            }
        }
    }

    frame(now) {
        const gl = this.gl;
        const dt = Math.min(0.05, (now - (this.last || now)) / 1000);
        // Give up some sharpness on slow machines rather than stutter,
        // and take it back when there is room. Loading and hidden tabs say nothing about speed.
        const gap = now - (this.last || now);
        if (now - this.start > 5000 && gap < 250) {
            if (gap > 34) {
                this.slow++;
                this.fast = 0;
            } else {
                this.slow = Math.max(0, this.slow - 0.5);
                this.fast++;
            }
            if (this.slow > 45 && this.quality > 0.4) {
                this.quality *= 0.8;
                this.drops++;
                this.slow = 0;
                this.resize();
            } else if (this.fast > 1200 && this.quality < 1 && this.drops < 3) {
                this.quality = Math.min(1, this.quality / 0.8);
                this.fast = 0;
                this.resize();
            }
        }
        this.last = now;

        if (this.mipsDirty) {
            gl.activeTexture(gl.TEXTURE0);
            gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
            this.mipsDirty = false;
        }
        const enough = this.loaded.reduce((n, v) => n + v, 0) > this.posters.length * 0.6;
        if (enough || now - this.start > 2500) {
            this.boot = this.still ? 1 : Math.min(1, (this.boot || 0) + dt / 3.4);
        }
        for (let i = 0; i < this.ready.length; i++)
            if (this.loaded[i]) this.ready[i] = Math.min(1, this.ready[i] + dt * 2.5);

        const p = this.pointer;
        const k = 1 - Math.exp(-dt * 3.5);
        p.sx += ((this.still ? 0 : p.x) - p.sx) * k;
        p.sy += ((this.still ? 0 : p.y) - p.sy) * k;

        this.direct(now, dt);
        const blend = this.view(now);
        const items = this.collect(blend, now);
        this.pick(items);
        items.forEach((it, i) => this.data.set(it.v, i * FLOATS));
        gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data, 0, items.length * FLOATS);

        const u = this.u;
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.uniformMatrix4fv(u.uView, false, this.matrix);
        gl.uniform3fv(u.uEye, this.eye);
        gl.uniform1f(u.uTime, (now / 1000) % 60);
        gl.uniform1f(u.uFog, this.fog);
        gl.uniform1f(u.uReflect, clamp((4.7 - blend.s) / 0.5));
        gl.uniform1f(u.uSharpLayer, this.sharpLayer);
        gl.uniform1f(u.uWideMix, this.wideMix);
        gl.uniform1f(u.uZoom, this.still ? 0.5 : 0.5 + 0.5 * Math.sin(now / 5200));
        const pass = (mirror, glow, grow) => {
            gl.uniform1f(u.uMirror, mirror);
            gl.uniform1f(u.uGlow, glow);
            gl.uniform1f(u.uGrow, grow);
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, items.length);
        };
        if (blend.s < 4.7) pass(1, 0, 1);
        pass(0, 1, 2.5);
        pass(0, 0, 1);
        return blend;
    }
}
