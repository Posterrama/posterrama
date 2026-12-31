/**
 * The walk: a hallway with screens that ends in a cinema, and scrolling is walking through it.
 *
 * One picture-wide triangle in plain WebGL2. For every pixel a ray looks what it hits: a screen, a wall
 * or the floor. The screens are the lamps, so what plays on them colours the walls.
 */
const W = 1.75; // Half the width of the hallway
const H = 3.1;
const DOOR = -31; // Where the hallway ends and the cinema begins
const ROOM = { w: 7.4, h: 6.9, end: -52 };
const END = { w: 5.6, h: 3.15, y: 3.5 };
const FAST = 20;

// side (-1 is left), place along the hallway, height, half the width and height, file
const SCREENS = [
    [-1, -3.9, 1.58, 0.71, 1.262, 'look-neon'],
    [1, -5.1, 1.58, 0.71, 1.262, 'look-alive'],
    [-1, -6.6, 1.58, 0.71, 1.262, 'look-smoke'],
    [1, -7.9, 1.58, 0.71, 1.262, 'look-rain'],
    [1, -10.1, 1.58, 0.71, 1.262, 'look-water'],
    [-1, -9.6, 1.58, 0.71, 1.262, 'look-velvet'],
    [-1, -15.4, 1.58, 0.84, 1.26, 'board'],
    [-1, -17.6, 1.58, 0.84, 1.26, 'spectrum'],
    [1, -21.5, 1.6, 1.9, 1.069, 'vote'],
    [-1, -25.6, 1.58, 0.71, 1.262, 'look-lightbox'],
    [1, -27, 1.58, 0.71, 1.262, 'look-halloween'],
    [0, ROOM.end, END.y, END.w, END.h, 'curtain'],
];
const N = SCREENS.length;
const LAST = N - 1;

// Where the walker is while the page scrolls: at, x, y, z, looks to the right, looks up, and where the
// middle of the picture goes so that there is room for the words
const PATH = [
    [0, 0, 1.62, 0.2, 0, 0.03, 0.36, 0.16],
    [0.09, 0.1, 1.62, -2.2, 0.06, 0.02, 0.2, 0.1],
    [0.17, -1.2, 1.55, -5.3, 0.9, 0, 0.3, 0.2],
    [0.25, -1.25, 1.55, -7, 0.98, 0, 0.3, 0.2],
    [0.36, 1.45, 1.58, -14.6, -1.14, 0, -0.42, 0.2],
    [0.44, 1.5, 1.58, -15.1, -1.22, 0, -0.42, 0.2],
    [0.53, -1.5, 1.6, -20.1, 1.1, 0, 0.27, 0.2],
    [0.61, -1.5, 1.6, -20.6, 1.2, 0, 0.27, 0.2],
    [0.68, 0, 1.6, -23.2, 0, 0.02, 0, 0],
    [0.76, 0, 1.6, -24.4, 0, 0.02, 0, 0],
    [0.86, 0, 1.75, -30.5, 0, 0.08, 0, 0],
    [0.95, 0, 3.2, -38, 0, 0.02, 0, 0],
    [0.985, 0, END.y, -46, 0, 0, 0, 0],
    [1, 0, END.y, -46, 0, 0, 0, 0],
];

// On a screen that is higher than wide you stand elsewhere for the board and the vote
const TALL = PATH.map(([at, ...place]) => {
    if (at === 0.36 || at === 0.44)
        return [at, 1.45, 1.58, at < 0.4 ? -14.8 : -15, -1.4, 0, 0, 0.2];
    if (at === 0.53 || at === 0.61)
        return [at, -1.5, 1.6, at < 0.6 ? -18 : -18.5, at < 0.6 ? 0.77 : 0.84, 0, 0, 0.2];
    return [at, ...place];
});

const VERTEX = `#version 300 es
precision highp float;
uniform sampler2D uTex[${N}];
uniform float uLit[${N}];
flat out vec3 vLamp[${N}];
void main() {
${SCREENS.map((_, i) => `    vLamp[${i}] = pow(textureLod(uTex[${i}], vec2(.5), 12.).rgb, vec3(1.35)) * 8. * uLit[${i}];`).join('\n')}
    gl_Position = vec4(vec2(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1.), 0., 1.);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D uTex[${N}];
uniform float uLit[${N}];
uniform vec4 uAt[${N}];    // side, z, y
uniform vec2 uHalf[${N}];
uniform vec3 uEye, uRight, uUp, uAhead;
uniform vec4 uTrail[${FAST}];
uniform vec2 uSize, uShift;
uniform float uLens, uCove, uTime, uSpark, uFade;
flat in vec3 vLamp[${N}];
out vec4 color;

const float W = ${W.toFixed(2)}, H = ${H.toFixed(2)}, DOOR = ${DOOR.toFixed(2)};
const vec3 ROOM = vec3(${ROOM.w.toFixed(2)}, ${ROOM.h.toFixed(2)}, ${ROOM.end.toFixed(2)});
const int FAST = ${FAST};
const vec3 GOLD = vec3(1., .7, .36);

float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3. - 2. * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x), f.y);
}
vec3 see(int i, vec2 uv, vec2 dx, vec2 dy) {
    switch (i) {
${SCREENS.map((_, i) => `        case ${i}: return textureGrad(uTex[${i}], uv, dx, dy).rgb;`).join('\n')}
    }
    return vec3(0.);
}
vec3 blurred(int i, vec2 uv, float lod) {
    switch (i) {
${SCREENS.map((_, i) => `        case ${i}: return textureLod(uTex[${i}], uv, lod).rgb;`).join('\n')}
    }
    return vec3(0.);
}
vec2 uvOf(int i, vec3 p) {
    vec2 q = uAt[i].x == 0. ? vec2(p.x, p.y - uAt[i].z) : vec2((p.z - uAt[i].y) * uAt[i].x, p.y - uAt[i].z);
    return vec2(q.x / uHalf[i].x, -q.y / uHalf[i].y) * .5 + .5;
}
/** What the lamps in the hallway give to a point */
vec3 lightAt(vec3 p, vec3 n) {
    vec3 sum = vec3(0.);
    for (int i = 0; i < ${LAST}; i++) {
        if (uLit[i] < .003) continue;
        float along = abs(p.z - uAt[i].y);
        if (along > 7.) continue;
        vec2 h = uHalf[i];
        if (n.x * uAt[i].x < -.5) {
            // Its own wall: the light comes from behind the screen
            vec2 uv = uvOf(i, p);
            vec2 far = max(abs(vec2(p.z - uAt[i].y, p.y - uAt[i].z)) - h, 0.);
            float d = length(far);
            if (d < 2.) sum += pow(blurred(i, clamp(uv, .08, .92), 6.2), vec3(1.35)) * uLit[i] * (4.2 * exp(-d * 5.) + 1.1 * exp(-d * 1.4));
            continue;
        }
        vec3 q = vec3(uAt[i].x * W, uAt[i].z + clamp(p.y - uAt[i].z, -h.y, h.y) * .6, uAt[i].y + clamp(p.z - uAt[i].y, -h.x, h.x) * .6);
        vec3 v = q - p;
        float d2 = dot(v, v), d = sqrt(d2), area = 4. * h.x * h.y;
        sum += vLamp[i] * area * max(dot(n, v) / d, 0.) * abs(v.x) / d / (3.14 * d2 + area) * smoothstep(7., 4., along);
    }
    // From the cinema at the end, through the door
    vec3 v = vec3(0., 2., DOOR) - p;
    float d2 = dot(v, v);
    sum += vLamp[${LAST}] * 7. * max(dot(n, v) / sqrt(d2), 0.) / (d2 + 6.);
    return sum;
}
vec3 sparkAt(vec3 p, vec3 n) {
    vec3 v = uTrail[0].xyz - p;
    float d2 = dot(v, v);
    return GOLD * uSpark * uSpark * 3. * (.25 + .75 * max(dot(n, v) / sqrt(d2), 0.)) / (d2 + .5);
}
/** The warm line of light along the ceiling: the house lights */
float cove(float y) { return exp(-(H - y) * 2.3) * .36 + smoothstep(.016, .0, abs(H - .05 - y)) * 1.7; }

vec3 wallOf(vec3 p, vec3 n, float px) {
    // Tall panels with a dark joint between them
    float part = 1.05, z = mod(p.z, part), joint = min(z, part - z);
    float line = smoothstep(.004, .012 + px, joint);
    float skirt = smoothstep(.12, .125 + px, p.y) * .4 + .6;
    float cloth = .93 + .07 * noise(p.zy * vec2(190., 26.)) * smoothstep(.02, .0, px);
    vec3 light = lightAt(p, n) + sparkAt(p, n) + GOLD * uCove * cove(p.y);
    light = light / (1. + max(light.r, max(light.g, light.b)) * .22);
    return vec3(.30, .285, .275) * (.25 + .75 * line) * skirt * cloth * light + vec3(.0022, .0022, .0028);
}
/** The hallway from inside. Gives the colour, and says how far it is */
vec3 hallway(vec3 o, vec3 d, vec3 dx, vec3 dy, out float t, out bool isOut);

vec3 screenAt(int i, vec3 p, float t, vec3 d, vec3 n, vec3 dx, vec3 dy, inout vec3 under, float px) {
    vec2 uv = uvOf(i, p);
    vec2 far = (abs(uv - .5) - .5) * 2. * uHalf[i];
    float edge = max(far.x, far.y);
    float rim = i == ${LAST} ? .05 : .022;
    if (edge > rim + px * 2.) return under;
    // How much of the picture falls in one pixel, also when you look along the wall
    vec3 px1 = t * (dx - d * dot(dx, n) / dot(d, n)), px2 = t * (dy - d * dot(dy, n) / dot(d, n));
    vec2 g1 = uvOf(i, p + px1) - uv, g2 = uvOf(i, p + px2) - uv;
    vec3 film = see(i, clamp(uv, .001, .999), g1, g2) * uLit[i];
    vec3 frame = vec3(.012) + smoothstep(rim * .5, rim, edge) * .035 * (vec3(.4) + vLamp[i] * 2.);
    film = mix(film, frame, smoothstep(-px * .5, px * .5, edge));
    under = mix(film, under, smoothstep(rim - px * .5, rim + px * .5, edge));
    return under;
}

vec3 room(vec3 o, vec3 d, vec3 dx, vec3 dy, float t0) {
    // The cinema behind the door: dark walls, rows of seats and one large screen
    vec3 inv = 1. / d;
    vec3 far = vec3(((d.x > 0. ? ROOM.x : -ROOM.x) - o.x) * inv.x, ((d.y > 0. ? ROOM.y : -.6) - o.y) * inv.y, (ROOM.z - o.z) * inv.z);
    if (far.z < 0.) far.z = 1e5;
    float t = min(far.x, min(far.y, far.z));
    vec3 lamp = vLamp[${LAST}];
    vec3 p = o + d * t, c;
    float px = t * uLens / uSize.y * 2.;
    if (t == far.z) {
        vec2 uv = uvOf(${LAST}, p);
        vec2 q = max((abs(uv - .5) - .5) * 2. * uHalf[${LAST}], 0.);
        c = pow(blurred(${LAST}, clamp(uv, .05, .95), 6.), vec3(1.4)) * uLit[${LAST}] * .16 * exp(-length(q) * 1.4);
        c = screenAt(${LAST}, p, t, d, vec3(0, 0, 1), dx, dy, c, px);
    } else {
        vec3 n = t == far.x ? vec3(-sign(d.x), 0., 0.) : vec3(0., -sign(d.y), 0.);
        vec3 q = vec3(clamp(p.x, -4., 4.), clamp(p.y, 1.5, 5.5), ROOM.z);
        vec3 v = q - p;
        float d2 = dot(v, v), l = sqrt(d2);
        vec2 side = vec2(p.x > 0. ? .85 : .15, clamp(1. - (p.y - .35) / 6.3, .1, .9));
        vec3 near = t == far.x ? pow(blurred(${LAST}, side, 7.), vec3(1.4)) * 2.2 * uLit[${LAST}] : lamp;
        float pleat = t == far.x ? .55 + .45 * pow(abs(sin(p.z * 4.2 + sin(p.z * 1.3) * .8)), .7) : 1.;
        c = mix(vec3(dot(near, vec3(.3, .5, .2))), near, .75) * pleat * .085 * 63. * max(dot(n, v) / l, 0.) * (-v.z / l) / (3.14 * d2 + 40.);
        c += sparkAt(p, n) * .05 * pleat;
    }
    // Rows of seats, from the back to the front
    for (int i = 4; i >= 0; i--) {
        float z = -46.4 + float(i) * 2.5, s = (z - o.z) * inv.z;
        if (s < 0. || s > t) continue;
        vec3 k = o + d * s;
        if (abs(k.x) > 6.2) continue;
        float at = k.x / .74 + (i % 2 == 0 ? .5 : 0.), in_ = fract(at) - .5;
        float top = .86 + .36 * float(i) * .55 + .13 * sqrt(max(0., 1. - pow(abs(in_) * 2.1, 4.))) - smoothstep(.42, .5, abs(in_)) * .2;
        float w = s * uLens / uSize.y * 2.;
        float a = smoothstep(w, -w, k.y - top);
        float rim = smoothstep(.075, .0, top - k.y) * .16 + .006;
        c = mix(c, lamp * rim * smoothstep(-31., -36., z), a);
        c += sparkAt(k, vec3(0, 0, 1)) * .02 * a;
    }
    // Light hangs in the air
    float air = max(t - t0, 0.);
    c += lamp * (1. - exp(-air * .0022));
    return c;
}

vec3 mirror(vec3 o, vec3 d, float rough) {
    // What the floor shows: the screens and the line of light, softer the further they are
    float tx = ((d.x > 0. ? W : -W) - o.x) / d.x, ty = (H - o.y) / d.y, tz = d.z < 0. ? (DOOR - o.z) / d.z : 1e5;
    float t = min(tx, min(ty, tz));
    vec3 p = o + d * t, c = vec3(0.);
    if (t == tz) {
        float s = (ROOM.z - o.z) / d.z;
        vec2 uv = uvOf(${LAST}, o + d * s);
        vec2 q = (abs(uv - .5) - .5) * 2. * uHalf[${LAST}];
        return blurred(${LAST}, clamp(uv, .02, .98), 5.) * uLit[${LAST}] * smoothstep(.7, -.5, max(q.x, q.y));
    }
    if (t == ty) return GOLD * uCove * (.05 + .16 * smoothstep(.5, 0., W - abs(p.x)));
    float side = sign(d.x), soft = .05 + rough * t * .5;
    for (int i = 0; i < ${LAST}; i++) {
        if (uAt[i].x != side || uLit[i] < .003 || abs(p.z - uAt[i].y) > 3.2) continue;
        vec2 uv = uvOf(i, p);
        vec2 far = (abs(uv - .5) - .5) * 2. * uHalf[i];
        float edge = length(max(far, 0.)) + min(max(far.x, far.y), 0.);
        vec3 film = blurred(i, clamp(uv, .02, .98), 2.6 + rough * t * 9.);
        c += film * uLit[i] * (smoothstep(soft, -soft, edge) + .13 * exp(-max(edge, 0.) * 2.2));
    }
    return c + GOLD * uCove * (.05 + smoothstep(.5, 0., abs(H - .05 - p.y)) * .16);
}

vec3 hallway(vec3 o, vec3 d, vec3 dx, vec3 dy, out float t, out bool isOut) {
    float tx = ((d.x > 0. ? W : -W) - o.x) / d.x;
    float ty = ((d.y > 0. ? H : 0.) - o.y) / d.y;
    float tz = d.z < 0. ? (DOOR - o.z) / d.z : (6. - o.z) / d.z;
    t = min(tx, min(ty, tz));
    vec3 p = o + d * t;
    float px = t * uLens / uSize.y * 2.;
    isOut = false;
    if (t == tz) {
        if (d.z > 0.) return vec3(.002);
        // The door: a frame, and the cinema behind it
        float in_ = max(abs(p.x) - (W - .28), p.y - (H - .32));
        isOut = in_ < 0.;
        vec3 n = vec3(0, 0, 1);
        return (lightAt(p, n) + sparkAt(p, n) + GOLD * uCove * cove(p.y)) * .2 * smoothstep(0., .02 + px, in_) + vec3(.002);
    }
    if (t == tx) {
        vec3 n = vec3(-sign(d.x), 0., 0.);
        vec3 c = wallOf(p, n, px);
        for (int i = 0; i < ${LAST}; i++)
            if (uAt[i].x * d.x > 0. && abs(p.z - uAt[i].y) < uHalf[i].x + .1) c = screenAt(i, p, t, d, n, dx, dy, c, px);
        return c;
    }
    if (d.y > 0.) {
        vec3 n = vec3(0, -1, 0);
        float edge = W - abs(p.x);
        return (lightAt(p, n) + sparkAt(p, n) * .6 + GOLD * uCove * exp(-edge * 2.) * .3) * vec3(.22, .21, .2) + vec3(.0025);
    }
    // The floor: dark wood, polished
    vec3 n = vec3(0, 1, 0);
    float plank = floor(p.x / .19), along = p.z / 1.9 + hash(vec2(plank, 3.)) * 7.;
    float tone = .75 + .5 * hash(vec2(plank, floor(along)));
    float grain = noise(vec2(p.x * 70., p.z * 3.5 + plank * 9.));
    float keep = smoothstep(.03, .004, px);
    float gap = mix(.85, smoothstep(.0, .035 + px * 4., min(fract(p.x / .19), 1. - fract(p.x / .19))) * smoothstep(0., .006 + px, min(fract(along), 1. - fract(along))), keep);
    vec3 wood = vec3(.2, .155, .12) * mix(1., tone * (.75 + .5 * grain), keep) * gap;
    vec3 c = wood * (lightAt(p, n) + sparkAt(p, n) + GOLD * uCove * .05);
    vec3 m = normalize(n + vec3((grain - .5) * .012 * keep + (hash(vec2(plank, floor(along) + 9.)) - .5) * .018, 0., (noise(p.xz * 5.) - .5) * .012));
    vec3 r = reflect(d, m);
    r.y = abs(r.y);
    float shine = .2 + .8 * pow(1. - max(dot(-d, n), 0.), 4.);
    return c + mirror(p, r, .1) * shine * (.55 + .45 * gap);
}

void main() {
    vec2 q = (gl_FragCoord.xy / uSize * 2. - 1. - uShift) * vec2(uSize.x / uSize.y, 1.) * uLens;
    vec3 d = normalize(uAhead + uRight * q.x + uUp * q.y);
    float px = uLens * 2. / uSize.y;
    vec3 dx = uRight * px, dy = uUp * px, c;
    float t = 1e5;
    if (uEye.z > DOOR + .02) {
        bool isOut;
        c = hallway(uEye, d, dx, dy, t, isOut);
        if (isOut) { c = room(uEye, d, dx, dy, t); t = 60.; }
    } else c = room(uEye, d, dx, dy, 0.);

    // The light that shows the way, and what it leaves behind
    if (uSpark > .002) {
        vec3 v = uTrail[0].xyz - uEye;
        float s = dot(v, d), r2 = dot(v, v) - s * s;
        if (s > .05) c += GOLD * uSpark * smoothstep(t + .3, t - .1, s) * (.006 / (r2 + .0012) + .035 / (r2 + .09));
        // Its tail is one line, from the first point to the last
        float tail = 0.;
        for (int i = 0; i < FAST - 1; i++) {
            vec3 a = uTrail[i].xyz - uEye, e = uTrail[i + 1].xyz - uTrail[i].xyz;
            vec3 pa = a - d * dot(a, d), pe = e - d * dot(e, d);
            float u = clamp(-dot(pa, pe) / max(dot(pe, pe), 1e-6), 0., 1.);
            vec3 near = pa + pe * u;
            float k = mix(uTrail[i].w, uTrail[i + 1].w, u), deep = dot(a + e * u, d);
            if (deep > .05) tail = max(tail, k * smoothstep(t + .3, t - .1, deep) * .0042 / (dot(near, near) + .0004 + .003 * k));
        }
        c += GOLD * uSpark * tail;
    }
    c *= uFade;
    c = min(c, 1.) + max(c - 1., 0.) * .12;
    vec2 e = gl_FragCoord.xy / uSize - .5;
    c *= 1. - dot(e, e) * .35 * step(uEye.z, 100.) * smoothstep(-47., -40., uEye.z);
    c += (hash(gl_FragCoord.xy * .37 + fract(uTime) * 61.) - .5) / 170.;
    color = vec4(c, 1.);
}`;

const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const between = (v, from, to) => clamp((v - from) / (to - from));
const soft = x => x * x * (3 - 2 * x);

/** Where the walker is: calm at every place to look at, and without a jerk in between */
function placeAt(at, PATH) {
    let i = 0;
    while (i < PATH.length - 2 && PATH[i + 1][0] <= at) i++;
    const [a, b, c, d] = [PATH[i - 1] || PATH[i], PATH[i], PATH[i + 1], PATH[i + 2] || PATH[i + 1]];
    const long = c[0] - b[0];
    const t = clamp((at - b[0]) / long);
    return b.slice(1).map((from, k) => {
        const [before, to, after] = [a[k + 1], c[k + 1], d[k + 1]];
        // Never past the next point
        const slope = (x, y, z, dx, dy) => {
            const [l, r] = [(y - x) / (dx || 1), (z - y) / (dy || 1)];
            return l * r <= 0 ? 0 : (2 * l * r) / (l + r);
        };
        const m0 = slope(before, from, to, b[0] - a[0], long) * long;
        const m1 = slope(from, to, after, long, d[0] - c[0]) * long;
        return (
            from * (2 * t ** 3 - 3 * t ** 2 + 1) +
            m0 * (t ** 3 - 2 * t ** 2 + t) +
            to * (3 * t ** 2 - 2 * t ** 3) +
            m1 * (t ** 3 - t ** 2)
        );
    });
}

function build(gl) {
    const program = gl.createProgram();
    for (const [type, source] of [
        [gl.VERTEX_SHADER, VERTEX],
        [gl.FRAGMENT_SHADER, FRAGMENT],
    ]) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
        throw new Error(
            gl
                .getAttachedShaders(program)
                .map(one => gl.getShaderInfoLog(one))
                .join('\n') || gl.getProgramInfoLog(program)
        );
    return program;
}

/** A walk by itself, for the landing page: after so many seconds you are there. It goes on without a jolt */
export const TOUR = 24;
const STEPS = [
    [0, 0],
    [2.6, 0.02],
    [5, 0.2],
    [6.6, 0.235],
    [8.2, 0.4],
    [9.2, 0.42],
    [10.8, 0.57],
    [11.8, 0.6],
    [13, 0.73],
    [15.2, 0.86],
    [17, 0.95],
    [18.6, 0.985],
    [TOUR, 1],
];
export function tourAt(seconds) {
    const t = clamp(seconds, 0, TOUR);
    let i = 0;
    while (i < STEPS.length - 2 && STEPS[i + 1][0] <= t) i++;
    const pace = nr => (STEPS[nr + 1][1] - STEPS[nr][1]) / (STEPS[nr + 1][0] - STEPS[nr][0]);
    // The speed at a step lies between that of the part before and the part after it
    const speed = nr => {
        if (nr === 0 || nr === STEPS.length - 1) return 0;
        const [a, b] = [pace(nr - 1), pace(nr)];
        return a * b > 0 ? (2 * a * b) / (a + b) : 0;
    };
    const [[from, a], [to, b]] = [STEPS[i], STEPS[i + 1]];
    const u = (t - from) / (to - from);
    const bend = (to - from) * u * (1 - u) * (speed(i) * (1 - u) - speed(i + 1) * u);
    return a + (b - a) * u * u * (3 - 2 * u) + bend;
}

export class Walk {
    /** @param {HTMLCanvasElement} canvas - @param {string} folder where the clips are */
    constructor(canvas, folder = '') {
        const gl = canvas.getContext('webgl2', {
            alpha: false,
            antialias: false,
            powerPreference: 'high-performance',
        });
        if (!gl) throw new Error('No WebGL2');
        Object.assign(this, {
            canvas,
            gl,
            folder,
            most: 6.5e6,
            sharp: 1,
            slow: 0,
            quick: 0,
            wakes: null,
            last: 0,
            pointer: [0, 0],
        });
        this.program = build(gl);
        gl.useProgram(this.program);
        const where = name => gl.getUniformLocation(this.program, name);
        this.at = Object.fromEntries(
            [
                'uLit',
                'uAt',
                'uHalf',
                'uEye',
                'uRight',
                'uUp',
                'uAhead',
                'uTrail',
                'uSize',
                'uShift',
                'uLens',
                'uCove',
                'uTime',
                'uSpark',
                'uFade',
            ].map(name => [name, where(name)])
        );
        gl.uniform1iv(
            where('uTex'),
            SCREENS.map((_, i) => i)
        );
        gl.uniform4fv(
            this.at.uAt,
            SCREENS.flatMap(([side, z, y]) => [side, z, y, 0])
        );
        gl.uniform2fv(
            this.at.uHalf,
            SCREENS.flatMap(([, , , w, h]) => [w, h])
        );
        gl.bindVertexArray(gl.createVertexArray());
        const more = gl.getExtension('EXT_texture_filter_anisotropic');
        this.screens = SCREENS.map(([, z, , , , name], i) => {
            const texture = gl.createTexture();
            gl.activeTexture(gl.TEXTURE0 + i);
            gl.bindTexture(gl.TEXTURE_2D, texture);
            gl.texImage2D(
                gl.TEXTURE_2D,
                0,
                gl.RGBA,
                1,
                1,
                0,
                gl.RGBA,
                gl.UNSIGNED_BYTE,
                new Uint8Array([0, 0, 0, 255])
            );
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            if (more) gl.texParameterf(gl.TEXTURE_2D, more.TEXTURE_MAX_ANISOTROPY_EXT, 8);
            return { name, z, texture, film: null, shown: -1, lit: 0, hasPicture: false };
        });
        this.lit = new Float32Array(N);
        this.trail = new Float32Array(FAST * 4);
        this.onEnd = null;
    }

    /** The still pictures. A page can begin as soon as the first of them are there */
    async load(many = 6) {
        const wait = this.screens.map(async (one, i) => {
            const picture = new window.Image();
            picture.src = `${this.folder}${one.name}.${i < 6 || i === 9 || i === 10 ? 'webp' : 'jpg'}`;
            await picture.decode();
            // The film at the end begins in the dark, so that one waits for its own first picture
            if (!one.film) this.put(one, i, picture);
        });
        await Promise.all(wait.slice(0, many));
    }

    put(one, i, from) {
        const { gl } = this;
        gl.activeTexture(gl.TEXTURE0 + i);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, from);
        gl.generateMipmap(gl.TEXTURE_2D);
        one.hasPicture = true;
    }

    /** As if somebody has been here for a while: everything is on, and the light is about to come by */
    awake() {
        this.wakes = -9.2;
        for (const [i, one] of this.screens.entries()) one.lit = i === LAST ? 0.55 : 1;
    }

    /** Once more from the front door, with the lights out */
    again() {
        this.wakes = null;
        for (const one of this.screens) one.lit = 0;
    }

    /** Nobody sees it at the moment */
    rest() {
        for (const { film } of this.screens) if (film && !film.paused) film.pause();
    }

    /** Only what you can see plays, and only so many at the same time */
    films(z, isPlaying, at) {
        const many = window.innerWidth < 800 ? 2 : 4;
        const near = this.screens
            .map((one, i) => ({ one, i, far: z - one.z }))
            .filter(({ i, far }) => (i === LAST ? at > 0.7 : far > -0.6 && far < 11 && at < 0.86))
            .sort((a, b) => (a.i === LAST ? -1 : b.i === LAST ? 1 : a.far - b.far))
            .slice(0, many);
        const chosen = new Set(near.map(({ one }) => one));
        for (const [i, one] of this.screens.entries()) {
            const isWanted = isPlaying && chosen.has(one);
            if (isWanted && !one.film) {
                one.film = Object.assign(document.createElement('video'), {
                    src: `${this.folder}${one.name}.mp4`,
                    muted: true,
                    loop: i !== LAST,
                    playsInline: true,
                    preload: 'auto',
                });
            }
            if (!one.film) continue;
            const mayPlay = isWanted && (i !== LAST || at > 0.86);
            if (mayPlay && one.film.paused && !one.film.ended) one.film.play().catch(() => {});
            if (!mayPlay && !one.film.paused) one.film.pause();
            // Who comes back sees the opening from the beginning
            if (i === LAST && at < 0.8 && one.film.currentTime > 0) one.film.currentTime = 0;
            if (
                one.film.readyState > 1 &&
                one.film.currentTime !== one.shown &&
                (isWanted || i === LAST)
            ) {
                this.put(one, i, one.film);
                one.shown = one.film.currentTime;
            }
        }
    }

    /**
     * One picture.
     * @param {number} at - how far the page has scrolled, 0 to 1
     * @param {number} now - in seconds
     */
    draw(at, now, isPlaying = true) {
        const { gl, canvas } = this;
        const step = Math.min(0.1, now - this.last || 0);
        this.last = now;
        this.wakes ??= now;
        // As sharp as the computer can keep up with
        const wide = canvas.clientWidth;
        const high = canvas.clientHeight;
        const ratio =
            Math.min(window.devicePixelRatio, 2.5, Math.sqrt(this.most / (wide * high))) *
            this.sharp;
        const [w, h] = [Math.round(wide * ratio), Math.round(high * ratio)];
        if (canvas.width !== w || canvas.height !== h)
            Object.assign(canvas, { width: w, height: h });
        gl.viewport(0, 0, w, h);

        const isTall = wide < high * 0.95;
        const [x, y, z, yaw, pitch, shiftX, shiftY] = placeAt(at, isTall ? TALL : PATH);
        this.films(z, isPlaying, at);

        // The light flies: first to wake the screens up, now and then again, and at the end to show the way
        const since = now - this.wakes;
        const isLeading = at > 0.72;
        const round = since < 5 ? since / 4.4 : ((since - 5) % 13) / 4.4 - 1.1;
        const flight = isLeading ? between(at, 0.74, 0.92) : clamp(round);
        const from = isLeading ? -21 : 1.5;
        const to = isLeading ? -51.5 : DOOR - 3;
        const spot = f => {
            const zs = from + (to - from) * f;
            const calm = isLeading ? 1 - between(zs, DOOR + 3, DOOR) * 0.8 : 1;
            return [
                Math.sin(zs * 0.72 + 0.8) * 0.95 * calm,
                1.62 +
                    Math.sin(zs * 0.41) * 0.34 +
                    Math.sin(now * 2.1) * 0.03 +
                    (isLeading ? between(zs, DOOR, -46) * 1.9 : 0),
                zs,
            ];
        };
        const eased = isLeading ? flight : soft(flight) * 0.35 + flight * 0.65;
        for (let i = 0; i < FAST; i++)
            this.trail.set(
                [
                    ...spot(Math.max(0, eased - i * (isLeading ? 0.0045 : 0.005))),
                    (1 - i / FAST) ** 1.4,
                ],
                i * 4
            );
        const spark = isLeading
            ? 1.5 * between(at, 0.735, 0.76) * (1 - between(at, 0.92, 0.945))
            : between(flight, 0, 0.04) *
              (1 - between(flight, 0.93, 1)) *
              (1 - between(at, 0.1, 0.16));

        // A screen wakes up when the light passes, and goes out when it has led you by
        const sparkZ = this.trail[2];
        for (const [i, one] of this.screens.entries()) {
            let want = since > 5 || sparkZ < one.z + 0.3 ? 1 : 0.0;
            let speed = 5;
            if (i !== LAST && isLeading) want = sparkZ < one.z - 0.2 && at > 0.75 ? 0 : 1;
            // Beside the words for the board and the vote it stays quiet
            if ((i === 9 || i === 10) && at > 0.2 && at < 0.635) want = 0;
            if (i === LAST) {
                want = at > 0.2 ? between(at, 0.885, 0.905) : since > 4.6 ? 0.55 : 0;
                speed = 4;
            }
            one.lit += (want - one.lit) * (1 - Math.exp(-step * speed));
            const flash = i === LAST ? 0 : Math.exp(-((sparkZ - one.z) ** 2) * 1.6) * spark * 0.7;
            this.lit[i] = one.hasPicture ? one.lit * (1 + flash) : 0;
        }
        const cove = (0.12 + 0.88 * between(since, 0.2, 3)) * (1 - between(at, 0.72, 0.79)) * 1.5;

        const [px, py] = this.pointer;
        const look = yaw + px * 0.05 * (1 - between(at, 0.93, 1)) + Math.sin(now * 0.31) * 0.006;
        const up = pitch - py * 0.025 * (1 - between(at, 0.93, 1)) + Math.sin(now * 0.43) * 0.004;
        const [sy, cy, sp, cp] = [Math.sin(look), Math.cos(look), Math.sin(up), Math.cos(up)];
        const lens = isTall ? 0.74 : 0.6;
        // At the end the film fills the page. On a phone it is as wide as the page, with the hall around it
        const [byHeight, byWidth] = [END.h / lens, END.w / (lens * (wide / high))];
        const cover = ROOM.end + (isTall ? byWidth * 1.01 : Math.min(byHeight, byWidth) * 0.94);
        const zs = at > 0.95 ? z + (cover - PATH.at(-1)[3]) * soft(between(at, 0.95, 0.985)) : z;
        gl.uniform3f(this.at.uEye, x, y + Math.sin(now * 0.7) * 0.006, zs);
        gl.uniform3f(this.at.uRight, cy, 0, sy);
        gl.uniform3f(this.at.uUp, -sy * sp, cp, cy * sp);
        gl.uniform3f(this.at.uAhead, sy * cp, sp, -cy * cp);
        gl.uniform2f(this.at.uShift, isTall ? 0 : shiftX, isTall ? shiftY * 1.35 : 0);
        gl.uniform2f(this.at.uSize, w, h);
        gl.uniform1f(this.at.uLens, lens);
        gl.uniform1f(this.at.uCove, cove);
        gl.uniform1f(this.at.uTime, now % 1);
        gl.uniform1f(this.at.uSpark, spark);
        gl.uniform1f(this.at.uFade, between(since, 0, 0.6));
        gl.uniform1fv(this.at.uLit, this.lit);
        gl.uniform4fv(this.at.uTrail, this.trail);
        gl.drawArrays(gl.TRIANGLES, 0, 3);

        // Too slow for a while: a little less sharp, never blurred. And sharp again when there is time
        this.slow = step > 0.045 ? this.slow + 1 : Math.max(0, this.slow - 0.5);
        this.quick = step < 0.024 ? this.quick + 1 : 0;
        if (this.slow > 45 && this.sharp > 0.75) [this.sharp, this.slow] = [this.sharp - 0.1, 0];
        else if (this.quick > 240 && this.sharp < 1)
            [this.sharp, this.quick] = [Math.min(1, this.sharp + 0.1), 0];
    }
}
