// The styles. Each draws four layers, from far away to close by, so that the poster can move:
// back (the world), title, subject (who was cut out), front (small letters, and light over everything).
import {
    H,
    W,
    billing,
    clamp,
    contrast,
    down,
    fade,
    fill,
    fit,
    glow,
    grain,
    halftone,
    layer,
    line,
    mist,
    place,
    ramp,
    random,
    rays,
    regrade,
    rgba,
    rim,
    round,
    shape,
    soften,
    spaced,
    sparks,
    stand,
    stars,
    write,
} from './draw.js';

const GOTHIC = px => `400 ${px}px 'League Gothic', Impact, sans-serif`;
const upper = text => text.toUpperCase();

/** Behind somebody: a soft shine in the shape of who it is */
function halo(g, picture, at, colour, { size = 24, alpha = 0.8, grow = 1.02 } = {}) {
    const soft = soften(shape(picture, colour), size);
    g.save();
    g.globalCompositeOperation = 'screen';
    g.globalAlpha = alpha;
    const [w, h] = [picture.width * at.s, picture.height * at.s];
    g.drawImage(soft, at.x - (w * (grow - 1)) / 2, at.y - (h * (grow - 1)) / 2, w * grow, h * grow);
    g.restore();
}

function blockbuster(d, k) {
    const [back, title, subject, front] = [0, 0, 0, 0].map(() => layer(k));
    const at = place(d, { wide: 0.96, top: 0.27, until: 0.84 });
    const head = { x: at.left + at.wide / 2, y: at.top + 190 };
    fill(
        back,
        down(back, [
            [0, '#04141c'],
            [0.45, '#0d3a47'],
            [0.8, '#061a22'],
            [1, '#020709'],
        ])
    );
    glow(back, head.x, head.y, 900, '#ff8a2e', 0.95);
    glow(back, head.x, head.y, 420, '#ffd9a0', 0.9);
    rays(back, head.x, head.y, '#ffcf94', { alpha: 0.2, count: 34, seed: 4 });
    mist(back, 8, ['#1c6a7c', '#ff7a26'], { top: 700, bottom: 1500, count: 22, alpha: 0.18 });

    const words = fit(title, upper(d.title), GOTHIC, {
        width: 930,
        height: 470,
        most: 2,
        size: 560,
        line: 0.86,
    });
    title.textAlign = 'center';
    title.textBaseline = 'alphabetic';
    const base = 70 + words.step * 0.98;
    title.save();
    title.shadowColor = rgba('#ff9a3d', 0.75);
    title.shadowBlur = 60 * k;
    title.fillStyle = down(
        title,
        [
            [0, '#fffaf0'],
            [0.6, '#ffe0ae'],
            [1, '#ff9b45'],
        ],
        70,
        70 + words.high
    );
    write(title, words, W / 2, base);
    title.restore();
    spaced(title, 0);

    const warm = ramp(['#020a10', '#0b3542', '#3f6a6c', '#d99a62', '#ffe6c2']);
    const graded = regrade(d.cut, (light, r, g, b) => {
        const [x, y, z] = warm(contrast(light, 1.35, d.middle));
        return [r * 0.42 + x * 0.62, g * 0.38 + y * 0.62, b * 0.34 + z * 0.62];
    });
    const edge = graded.width / 60;
    stand(
        subject,
        rim(
            rim(graded, '#ffb25e', edge, edge * 0.7, 10, 0.9),
            '#ffb25e',
            -edge,
            edge * 0.7,
            10,
            0.9
        ),
        at
    );
    fade(subject, 1010, 1330);

    fill(
        front,
        down(
            front,
            [
                [0, 'rgba(2,8,11,0)'],
                [1, 'rgba(2,8,11,0.95)'],
            ],
            1020,
            1420
        ),
        0,
        1020,
        W,
        480
    );
    sparks(front, 11, '#ff8a2e', { count: 85, top: 240, bottom: 1400 });
    line(front, upper(d.tagline), 1212, GOTHIC(50), { space: 7, colour: '#ffe7c4' });
    billing(front, d, 1290, { colour: '#cfe3e6' });
    line(front, upper(d.date), 1456, GOTHIC(48), { space: 10, colour: '#ffb468' });
    return { back, title, subject, front };
}

function midnight(d, k) {
    const [back, title, subject, front] = [0, 0, 0, 0].map(() => layer(k));
    const at = place(d, { wide: 1.12, top: 0.1, until: 0.8 });
    fill(back, '#030405');
    glow(back, 760, 330, 760, '#2c4a4c', 0.75);
    mist(back, 21, ['#27474a', '#0e2022'], {
        count: 34,
        top: 100,
        bottom: 1300,
        alpha: 0.24,
        size: 460,
    });
    // Only one side is lit, the rest you have to imagine
    const cold = ramp(['#000000', '#08110f', '#37504c', '#a9c2b6', '#f3f7e8']);
    const { box } = d;
    const graded = regrade(d.cut, (light, r, g, b, x, y) => {
        const across = (x * d.cut.width - box.x) / box.w;
        const side = clamp(((d.looks < 0 ? 1 - across : across) - 0.3) * 1.9);
        const low = clamp(1.25 - ((y * d.cut.height - box.y) / box.h) * 1.15);
        return cold(contrast(light, 1.55, d.middle - 0.04) * (0.09 + side * 0.91) * low);
    });
    stand(
        subject,
        rim(
            graded,
            '#b8d8cd',
            (d.looks < 0 ? 1 : -1) * (graded.width / 90),
            graded.width / 120,
            9,
            0.75
        ),
        at
    );
    fade(subject, 860, 1190);

    // Letters that somebody tried to scratch away
    const words = fit(front, upper(d.title), px => `400 ${px}px 'Bodoni Moda', Didot, serif`, {
        width: 860,
        height: 330,
        most: 3,
        size: 190,
        line: 0.98,
        space: 0.04,
    });
    front.textAlign = 'center';
    front.textBaseline = 'alphabetic';
    const top = 1150 - words.high;
    front.fillStyle = '#e9e4d3';
    front.shadowColor = 'rgba(0,0,0,0.9)';
    front.shadowBlur = 30 * k;
    write(front, words, W / 2 + words.px * 0.02, top + words.step * 0.86);
    front.shadowBlur = 0;
    const next = random(77);
    front.save();
    front.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < 150; i++) {
        const [x, y] = [next() * W, top + next() * words.high];
        front.globalAlpha = 0.35 + next() * 0.65;
        front.lineWidth = 0.5 + next() ** 3 * 4;
        front.beginPath();
        front.moveTo(x, y);
        front.lineTo(x + (next() - 0.5) * 50, y + (next() - 0.35) * 190);
        front.stroke();
    }
    front.restore();
    spaced(front, 0);

    mist(front, 3, ['#8fb0a8'], { count: 14, top: 900, bottom: 1500, alpha: 0.12, size: 560 });
    line(front, d.tagline, 1222, "italic 400 38px 'Bodoni Moda', Didot, serif", {
        colour: '#d3482f',
    });
    billing(front, d, 1306, { colour: '#a9b8b2', soft: 0.5 });
    line(front, upper(d.date), 1462, "400 28px 'Bodoni Moda', Didot, serif", {
        space: 9,
        colour: '#e9e4d3',
    });
    return { back, title, subject, front };
}

function orbit(d, k) {
    const [back, title, subject, front] = [0, 0, 0, 0].map(() => layer(k));
    const at = place(d, { wide: 0.78, top: 0.3, until: 0.8 });
    fill(
        back,
        down(back, [
            [0, '#050414'],
            [0.5, '#150a36'],
            [1, '#04030f'],
        ])
    );
    mist(back, 14, ['#5b2bd1', '#c33c9b', '#1c5ad8'], {
        count: 28,
        alpha: 0.26,
        size: 480,
        top: -100,
        bottom: 1200,
    });
    stars(back, 6, 620, 1300);
    // A world that comes up behind the head
    const [x, y, r] = [W / 2, 780, 470];
    glow(back, x, y - 40, 940, '#ff7a55', 0.5);
    back.save();
    back.beginPath();
    back.arc(x, y, r, 0, 7);
    back.clip();
    fill(
        back,
        round(back, x - 170, y - 300, 980, [
            [0, '#ffd9a8'],
            [0.22, '#ff9466'],
            [0.5, '#c2417f'],
            [0.8, '#43206f'],
            [1, '#110a2e'],
        ])
    );
    const next = random(9);
    for (let i = 0; i < 46; i++) {
        back.globalAlpha = 0.05 + next() * 0.1;
        back.fillStyle = next() > 0.5 ? '#fff0d8' : '#3a0f4d';
        back.beginPath();
        back.ellipse(
            x + (next() - 0.5) * 200,
            y - r + next() * r * 2,
            r * 1.3,
            3 + next() * 22,
            -0.16,
            0,
            7
        );
        back.fill();
    }
    back.restore();
    back.save();
    back.globalCompositeOperation = 'screen';
    back.lineWidth = 5;
    back.strokeStyle = down(
        back,
        [
            [0, 'rgba(255,238,214,0.95)'],
            [1, 'rgba(255,150,120,0)'],
        ],
        y - r,
        y + 100
    );
    back.beginPath();
    back.arc(x, y, r + 1, Math.PI * 1.02, Math.PI * 1.98);
    back.stroke();
    // Its rings go round behind
    for (let i = 0; i < 13; i++) {
        back.lineWidth = i % 4 ? 1.6 : 6;
        back.strokeStyle = rgba('#ffd7a6', 0.75 - i * 0.045);
        back.beginPath();
        back.ellipse(
            x,
            y - 30,
            r * (1.24 + i * 0.045),
            r * (0.2 + i * 0.012),
            -0.34,
            Math.PI * 0.86,
            Math.PI * 2.14
        );
        back.stroke();
    }
    back.restore();

    // The world sinks into the dark, so that it does not shine through who stands in front of it
    fill(
        back,
        down(
            back,
            [
                [0, 'rgba(8,5,26,0)'],
                [0.55, 'rgba(8,5,26,0.92)'],
                [1, 'rgba(8,5,26,1)'],
            ],
            800,
            1240
        ),
        0,
        800,
        W,
        H - 800
    );

    const lit = ramp(['#07041a', '#2b1457', '#a3407f', '#ffab85', '#fff4e2']);
    const graded = regrade(d.cut, (light, red, g, b) => {
        const [p, q, s] = lit(contrast(light, 1.25, d.middle));
        return [red * 0.4 + p * 0.62, g * 0.36 + q * 0.62, b * 0.42 + s * 0.62];
    });
    const edge = graded.width / 70;
    stand(
        subject,
        rim(rim(graded, '#ff9d7a', edge, edge, 10, 0.95), '#7e8bff', -edge, edge * 0.3, 10, 0.8),
        at
    );
    fade(subject, 900, 1180);

    const words = fit(front, upper(d.title), px => `500 ${px}px Jost, Futura, sans-serif`, {
        width: 880,
        height: 250,
        most: 2,
        size: 150,
        line: 1.12,
        space: 0.24,
    });
    front.textAlign = 'center';
    front.textBaseline = 'alphabetic';
    front.save();
    front.shadowColor = rgba('#ff9d7a', 0.9);
    front.shadowBlur = 40 * k;
    front.fillStyle = '#fffaf2';
    write(
        front,
        words,
        W / 2 + words.px * 0.12,
        1150 - (words.lines.length - 1) * words.step + words.px * 0.3
    );
    front.restore();
    line(front, d.tagline, 1256, '500 34px Jost, Futura, sans-serif', {
        space: 2,
        colour: '#d9c8ff',
    });
    billing(front, d, 1326, { colour: '#c9bdf0', soft: 0.52 });
    line(front, upper(d.date), 1466, '500 26px Jost, Futura, sans-serif', {
        space: 11,
        colour: '#ffc4a6',
    });
    return { back, title, subject, front };
}

function highNoon(d, k) {
    const [back, title, subject, front] = [0, 0, 0, 0].map(() => layer(k));
    const at = place(d, { wide: 0.86, top: 0.2, until: 0.72 });
    const [paper, ink, sun] = ['#f0d9a6', '#2a120b', '#e2582a'];
    fill(back, paper);
    back.save();
    back.translate(W / 2, 560);
    for (let i = 0; i < 40; i++) {
        back.fillStyle = i % 2 ? '#eebf6c' : '#f3dfb2';
        back.beginPath();
        back.moveTo(0, 0);
        back.arc(0, 0, 1500, (i / 40) * Math.PI * 2, ((i + 1) / 40) * Math.PI * 2);
        back.fill();
    }
    back.fillStyle = sun;
    back.beginPath();
    back.arc(0, 0, 385, 0, 7);
    back.fill();
    back.restore();
    // The desert, in three strips
    const next = random(31);
    for (const [colour, base, wild] of [
        ['#d98a3d', 960, 60],
        ['#a94c22', 1010, 46],
        [ink, 1062, 20],
    ]) {
        back.fillStyle = colour;
        back.beginPath();
        back.moveTo(0, H);
        let high = base - next() * wild;
        for (let x = 0; x <= W; x += 50) {
            if (next() > 0.6) high = base - next() * wild * 2;
            back.lineTo(x, high);
            back.lineTo(x + 40, high + (next() - 0.5) * 10);
        }
        back.lineTo(W, H);
        back.fill();
    }
    // Printed in one colour over the paper, a little beside it
    stand(subject, shape(d.cut, '#f7e6be'), at);
    halftone(subject, d.cut, at, ink, { step: 8.5, much: 2.1, middle: d.middle + 0.06, most: 0.8 });
    fill(subject, ink, 0, 1080, W, 420);
    subject.save();
    subject.globalCompositeOperation = 'destination-out';
    subject.fillRect(0, 1080, W, 420);
    subject.restore();

    fill(front, ink, 0, 1078, W, 422);
    const words = fit(front, upper(d.title), px => `800 ${px}px Rokkitt, Rockwell, serif`, {
        width: 880,
        height: 220,
        most: 2,
        size: 250,
        line: 0.92,
    });
    front.textAlign = 'center';
    front.textBaseline = 'alphabetic';
    const base = 1096 + words.step * 0.86;
    front.fillStyle = sun;
    write(front, words, W / 2 + 6, base + 6);
    front.fillStyle = paper;
    write(front, words, W / 2, base);
    line(front, upper(d.tagline), 1350, '800 34px Rokkitt, Rockwell, serif', {
        space: 4,
        colour: '#eebf6c',
    });
    line(front, d.names.map(upper).join('  ★  '), 1398, GOTHIC(38), { space: 4, colour: paper });
    line(front, upper(d.date), 1440, GOTHIC(30), { space: 9, colour: '#d98a3d' });
    front.strokeStyle = paper;
    front.lineWidth = 3;
    front.strokeRect(24, 24, W - 48, H - 48);
    front.lineWidth = 1.2;
    front.strokeRect(34, 34, W - 68, H - 68);
    return { back, title, subject, front, paper: true };
}

function seventySeven(d, k) {
    const [back, title, subject, front] = [0, 0, 0, 0].map(() => layer(k));
    const at = place(d, { wide: 0.8, top: 0.3, until: 0.86 });
    fill(back, '#f4e7cb');
    const [x, y] = [W / 2, 800];
    for (const [r, colour] of [
        [640, '#1f5e5b'],
        [560, '#2f8f8a'],
        [480, '#ffc95c'],
        [400, '#f08a35'],
        [320, '#e8432a'],
        [240, '#5e1d2c'],
    ]) {
        back.fillStyle = colour;
        back.beginPath();
        back.moveTo(x - r, H);
        back.lineTo(x - r, y);
        back.arc(x, y, r, Math.PI, 0);
        back.lineTo(x + r, H);
        back.fill();
    }
    const faded = ramp(['#2c1420', '#7a3a34', '#d98a55', '#f7d79c', '#fff5dc']);
    const graded = regrade(d.cut, (light, r, g, b) => {
        const [p, q, s] = faded(contrast(light, 1.2));
        return [r * 0.62 + p * 0.42, g * 0.55 + q * 0.42, b * 0.42 + s * 0.42];
    });
    // A white edge, as if somebody was cut out with scissors
    subject.save();
    const white = shape(d.cut, '#fff8e6');
    for (let i = 0; i < 20; i++) {
        const a = (i / 20) * Math.PI * 2;
        stand(subject, white, { ...at, x: at.x + Math.cos(a) * 9, y: at.y + Math.sin(a) * 9 });
    }
    subject.restore();
    stand(subject, graded, at);

    const words = fit(title, d.title.toLowerCase(), px => `700 ${px}px Jost, Futura, sans-serif`, {
        width: 900,
        height: 330,
        most: 2,
        size: 260,
        line: 0.88,
        space: -0.045,
    });
    title.textAlign = 'center';
    title.textBaseline = 'alphabetic';
    title.lineJoin = 'round';
    const base = 60 + words.step * 0.92;
    const offsets = [
        ['#2f8f8a', 24],
        ['#ffc95c', 16],
        ['#f08a35', 8],
    ];
    for (const [colour, away] of offsets) {
        title.fillStyle = colour;
        write(title, words, W / 2 + away, base + away);
    }
    title.fillStyle = '#5e1d2c';
    write(title, words, W / 2, base);
    spaced(title, 0);

    fill(front, '#5e1d2c', 0, 1290, W, 210);
    fill(front, '#e8432a', 0, 1278, W, 12);
    fill(front, '#ffc95c', 0, 1266, W, 12);
    line(front, d.tagline, 1350, '700 40px Jost, Futura, sans-serif', { colour: '#ffc95c' });
    line(front, d.names.join(', '), 1402, '500 32px Jost, Futura, sans-serif', {
        colour: '#f4e7cb',
    });
    line(front, d.date, 1452, '500 26px Jost, Futura, sans-serif', { colour: '#f08a35', space: 2 });
    return { back, title, subject, front, paper: true };
}

function riviera(d, k) {
    const [back, title, subject, front] = [0, 0, 0, 0].map(() => layer(k));
    const at = place(d, { wide: 0.84, top: 0.33, until: 0.9 });
    fill(
        back,
        down(back, [
            [0, '#58b7d4'],
            [0.38, '#a5dbe0'],
            [0.62, '#ffe3c2'],
            [0.8, '#ffb79c'],
            [1, '#f58a7d'],
        ])
    );
    glow(back, 770, 330, 560, '#fffbe8', 1);
    glow(back, 770, 330, 170, '#ffffff', 1);
    mist(back, 40, ['#ffffff'], { count: 20, top: 330, bottom: 800, alpha: 0.22, size: 330 });
    // The sea, with the sun on it
    const next = random(12);
    fill(
        back,
        down(
            back,
            [
                [0, '#4aa7bd'],
                [1, '#1d6f95'],
            ],
            900,
            1500
        ),
        0,
        900,
        W,
        600
    );
    for (let i = 0; i < 420; i++) {
        const y = 902 + next() ** 1.6 * 560;
        const near = (y - 900) / 560;
        const wide = (12 + next() * 90) * (0.3 + near);
        const x = 770 + (next() - 0.5) * (260 + near * 900);
        back.fillStyle = rgba(
            next() > 0.4 ? '#fff6d8' : '#9fe0e6',
            (1 - near * 0.6) * next() * 0.75
        );
        back.fillRect(x - wide / 2, y, wide, 1.4 + near * 4);
    }
    const graded = regrade(d.cut, (light, r, g, b) => {
        const lift = 12 + (1 - light) * 16;
        return [r * 1.02 + lift + 6, g * 0.99 + lift, b * 0.93 + lift + 4];
    });
    const shine = layer(k);
    halo(shine, d.cut, at, '#fff3d6', { size: 30, alpha: 0.4, grow: 1.04 });
    fade(shine, 1000, 1240);
    back.save();
    back.globalCompositeOperation = 'screen';
    back.drawImage(shine.canvas, 0, 0, W, H);
    back.restore();
    stand(subject, rim(graded, '#fff4d8', -graded.width / 80, graded.width / 90, 12, 0.85), at);
    fade(subject, 1200, 1345);

    const words = fit(title, d.title, px => `400 ${px}px Yellowtail, cursive`, {
        width: 900,
        height: 400,
        most: 2,
        size: 300,
        line: 0.78,
    });
    title.textAlign = 'center';
    title.textBaseline = 'alphabetic';
    title.save();
    title.translate(W / 2, 80 + words.step * 0.86);
    title.rotate(-0.07);
    title.shadowColor = rgba('#1b5f7d', 0.45);
    title.shadowBlur = 24 * k;
    title.shadowOffsetY = 5 * k;
    title.fillStyle = '#ffffff';
    write(title, words, 0, 0);
    title.restore();

    fill(
        front,
        down(
            front,
            [
                [0, 'rgba(18,72,98,0)'],
                [1, 'rgba(14,58,82,0.9)'],
            ],
            1140,
            1400
        ),
        0,
        1140,
        W,
        360
    );
    line(front, d.tagline, 1300, "italic 400 44px 'Bodoni Moda', Didot, serif", {
        colour: '#fff6dd',
    });
    line(front, d.names.join('   ·   '), 1368, '500 34px Jost, Futura, sans-serif', {
        colour: '#ffffff',
        space: 1.5,
    });
    line(front, upper(d.date), 1436, '700 25px Jost, Futura, sans-serif', {
        colour: '#ffd9a8',
        space: 8,
    });
    return { back, title, subject, front };
}

function alibi(d, k) {
    const [back, title, subject, front] = [0, 0, 0, 0].map(() => layer(k));
    const at = place(d, { wide: 1.02, top: 0.13, until: 0.88 });
    fill(back, '#0b0b0c');
    fill(
        back,
        round(back, 300, 480, 1000, [
            [0, '#a5a29b'],
            [0.5, '#4b4a48'],
            [1, '#0c0c0d'],
        ])
    );
    /** Light through the blinds, that bends over whoever stands in it */
    const blinds = (g, shift, alpha) => {
        g.save();
        g.globalCompositeOperation = 'source-atop';
        g.translate(W / 2, 600);
        g.rotate(-0.2);
        g.fillStyle = `rgba(4,4,6,${alpha})`;
        for (let i = -16; i < 18; i++) g.fillRect(-1100, i * 74 + shift, 2200, 37);
        g.restore();
    };
    blinds(back, 0, 0.78);
    const silver = ramp(['#020203', '#1c1c1e', '#77756f', '#d8d4ca', '#ffffff']);
    stand(
        subject,
        regrade(d.cut, light => silver(contrast(light, 1.5, d.middle + 0.04))),
        at
    );
    blinds(subject, 26, 0.5);
    fade(subject, 1020, 1340);

    const words = fit(front, upper(d.title), px => `italic 800 ${px}px Jost, Futura, sans-serif`, {
        width: 820,
        height: 330,
        most: 3,
        size: 230,
        line: 0.84,
        space: -0.02,
    });
    front.save();
    front.translate(70, 1190 - words.high);
    front.transform(1, -0.1, 0, 1, 0, 60);
    front.textAlign = 'left';
    front.textBaseline = 'alphabetic';
    // Letters on strips, as torn from a newspaper
    front.fillStyle = '#ffd21f';
    words.lines.forEach((one, i) => {
        const wide = front.measureText(one).width;
        front.fillStyle = '#ffd21f';
        front.fillRect(-18 + i * 26, i * words.step * 1.06, wide + 36, words.step * 0.98);
        front.fillStyle = '#0b0b0c';
        front.fillText(one, i * 26, i * words.step * 1.06 + words.step * 0.84);
    });
    front.restore();
    spaced(front, 0);
    fill(
        front,
        down(
            front,
            [
                [0, 'rgba(8,8,9,0)'],
                [1, 'rgba(8,8,9,1)'],
            ],
            1200,
            1330
        ),
        0,
        1200,
        W,
        300
    );
    line(front, d.tagline, 1300, '500 38px Jost, Futura, sans-serif', {
        colour: '#ffffff',
        align: 'left',
        x: 70,
        width: 860,
    });
    line(front, d.names.map(upper).join('   '), 1370, '700 32px Jost, Futura, sans-serif', {
        colour: '#ffd21f',
        space: 4,
        align: 'left',
        x: 70,
        width: 860,
    });
    line(front, upper(d.date), 1424, '500 26px Jost, Futura, sans-serif', {
        colour: '#bdb9b0',
        space: 6,
        align: 'left',
        x: 70,
        width: 860,
    });
    return { back, title, subject, front };
}

function electric(d, k) {
    const [back, title, subject, front] = [0, 0, 0, 0].map(() => layer(k));
    const at = place(d, { wide: 0.88, top: 0.2, until: 0.82 });
    const [pink, blue] = ['#ff2e93', '#19d3ff'];
    fill(
        back,
        down(back, [
            [0, '#0a0518'],
            [0.6, '#170a33'],
            [1, '#05030d'],
        ])
    );
    glow(back, 120, 520, 760, pink, 0.55);
    glow(back, 900, 640, 760, blue, 0.5);
    // Rain on the window, with the city out of focus behind it
    const next = random(64);
    for (let i = 0; i < 46; i++) {
        const colour = [pink, blue, '#ffb03a', '#8a5bff'][Math.floor(next() * 4)];
        const [x, y, r] = [next() * W, 150 + next() * 900, 16 + next() * 52];
        back.save();
        back.globalCompositeOperation = 'screen';
        back.globalAlpha = 0.12 + next() * 0.3;
        back.fillStyle = round(back, x, y, r, [
            [0, rgba(colour, 0.5)],
            [0.86, rgba(colour, 0.75)],
            [0.94, rgba(colour, 1)],
            [1, rgba(colour, 0)],
        ]);
        back.beginPath();
        back.arc(x, y, r, 0, 7);
        back.fill();
        back.restore();
    }
    // A tube around the head
    const [cx, cy, r] = [W / 2, 590, 400];
    const tube = (g, draw, colour, wide) => {
        for (const [w, alpha, blur] of [
            [wide * 3, 0.25, 90],
            [wide * 1.6, 0.6, 40],
            [wide, 1, 18],
        ]) {
            g.save();
            g.lineWidth = w;
            g.lineCap = g.lineJoin = 'round';
            g.globalAlpha = alpha;
            g.strokeStyle = colour;
            g.shadowColor = colour;
            g.shadowBlur = blur * k;
            draw(g);
            g.restore();
        }
        g.save();
        g.lineWidth = wide * 0.42;
        g.lineCap = g.lineJoin = 'round';
        g.strokeStyle = '#ffffff';
        draw(g);
        g.restore();
    };
    tube(
        back,
        g => {
            g.beginPath();
            g.arc(cx, cy, r, 0.62, Math.PI * 2 + 0.28);
            g.stroke();
        },
        pink,
        13
    );

    const night = ramp(['#04020c', '#1c0f45', '#5a3a9a', '#c9a8f0', '#ffffff']);
    const { box } = d;
    const graded = regrade(d.cut, (light, red, g, b, x) => {
        const at = clamp((x * d.cut.width - box.x) / box.w);
        const [p, q, s] = night(contrast(light, 1.4, d.middle + 0.03));
        const left = (1 - at) ** 1.4 * light * 170;
        const right = at ** 1.4 * light * 170;
        return [
            p * 0.78 + left + red * 0.12,
            q * 0.74 + right * 0.72 + g * 0.1,
            s * 0.78 + left * 0.45 + right + b * 0.1,
        ];
    });
    const edge = graded.width / 62;
    stand(
        subject,
        rim(rim(graded, pink, edge, edge * 0.2, 9, 1), blue, -edge, edge * 0.2, 9, 1),
        at
    );
    fade(subject, 960, 1270);

    const words = fit(
        front,
        upper(d.title),
        px => `400 ${px}px 'League Gothic', Impact, sans-serif`,
        {
            width: 860,
            height: 300,
            most: 2,
            size: 300,
            line: 0.95,
            space: 0.04,
        }
    );
    fill(
        front,
        down(
            front,
            [
                [0, 'rgba(8,4,20,0)'],
                [0.35, 'rgba(8,4,20,0.72)'],
                [1, 'rgba(8,4,20,0.9)'],
            ],
            1090 - words.high,
            1300
        ),
        0,
        1090 - words.high,
        W,
        H
    );
    front.textAlign = 'center';
    front.textBaseline = 'alphabetic';
    const base = 1190 - (words.lines.length - 1) * words.step;
    tube(
        front,
        g => {
            g.font = `400 ${words.px}px 'League Gothic', Impact, sans-serif`;
            spaced(g, words.px * 0.04);
            write(g, words, W / 2 + words.px * 0.02, base, (one, x, y) => g.strokeText(one, x, y));
        },
        blue,
        6
    );
    spaced(front, 0);
    line(front, d.tagline, 1272, '500 36px Jost, Futura, sans-serif', {
        colour: '#ffc4e0',
        space: 1,
    });
    billing(front, d, 1340, { colour: '#bfb2e8', soft: 0.5 });
    line(front, upper(d.date), 1470, GOTHIC(36), { space: 10, colour: pink });
    return { back, title, subject, front };
}

/** The letters of all styles, as the browser asks for them */
export const FONTS = [
    "400 40px 'League Gothic'",
    '500 40px Jost',
    '700 40px Jost',
    'italic 800 40px Jost',
    "400 40px 'Bodoni Moda'",
    "italic 400 40px 'Bodoni Moda'",
    '800 40px Rokkitt',
    '400 40px Yellowtail',
];

export const STYLES = [
    { id: 'blockbuster', name: 'Blockbuster', draw: blockbuster },
    { id: 'orbit', name: 'Deep Space', draw: orbit },
    { id: 'midnight', name: 'Midnight', draw: midnight },
    { id: 'riviera', name: 'Riviera', draw: riviera },
    { id: 'seventy-seven', name: '1977', draw: seventySeven },
    { id: 'electric', name: 'Electric', draw: electric },
    { id: 'high-noon', name: 'High Noon', draw: highNoon },
    { id: 'alibi', name: 'The Alibi', draw: alibi },
];

/** The four layers of one poster, `width` pixels wide */
export function draw(id, data, width) {
    const style = STYLES.find(one => one.id === id) || STYLES[0];
    const made = style.draw(data, width / W);
    line(made.front, 'posterrama.app/poster', 1491, '500 15px Jost, sans-serif', {
        space: 1.5,
        alpha: 0.5,
        colour: made.paper ? '#f4e7cb' : '#ffffff',
    });
    grain(made.back, made.paper ? 0.16 : 0.1);
    return Object.fromEntries(
        ['back', 'title', 'subject', 'front'].map(name => [name, made[name].canvas])
    );
}
/** All of it in one picture */
export function flat(id, data, width) {
    const layers = draw(id, data, width);
    const g = layers.back.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    for (const name of ['title', 'subject', 'front']) g.drawImage(layers[name], 0, 0);
    grain(g, 0.06);
    return layers.back;
}
