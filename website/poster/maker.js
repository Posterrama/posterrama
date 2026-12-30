import { W, canvas, clamp } from './draw.js';
import { readPhoto, readStar, smaller } from './photo.js';
import { FONTS, STYLES, draw, flat } from './styles.js';

const $ = what => document.querySelector(what);
const STARS = [
    {
        id: 'eagle',
        who: 'An eagle',
        title: 'You Blinked',
        tagline: 'He did not',
        names: 'Robin, Noor, Sam',
    },
    {
        id: 'astronaut',
        who: 'An astronaut',
        title: 'Out of Office',
        tagline: 'Back in nine years',
        names: 'Noor, Sam, Robin',
    },
    {
        id: 'lion',
        close: 0.76,
        who: 'A lion',
        title: 'Monday',
        tagline: 'It started without him',
        names: 'Sam, Robin, Noor',
    },
    {
        id: 'robot',
        close: 0.9,
        who: 'A robot',
        title: 'I Am Not a Robot',
        tagline: 'She clicked the box',
        names: 'Robin, Sam, Noor',
    },
    {
        id: 'pearl',
        who: 'The girl with the pearl',
        title: 'She Heard That',
        tagline: 'Never whisper behind a painting',
        names: 'Johanna, Pieter, Griet',
    },
    {
        id: 'vincent',
        who: 'Vincent van Gogh',
        title: 'Say That Again',
        tagline: 'He is only listening to one side',
        names: 'Vincent, Theo, Paul',
    },
];
const TITLES = [
    ['Bedtime Is a Lie', 'Five more minutes became a legend'],
    ['The Last Cookie', 'Somebody in this house knows more'],
    ['Home Before Dark', 'Nobody said which day'],
    ['Good Boy', 'He was told to stay. He did not.'],
    ['Whose Turn Is It?', 'The dishes will not wait forever'],
    ['No Signal', 'One weekend. One router. No mercy.'],
    ['The Quiet One', 'Always watch the quiet one'],
    ['Return of the Sock', 'It went in with a brother'],
];
const DATE = 'In the living room, Friday night';

const state = { photo: null, style: STYLES[0].id, layers: null, turn: 0, dice: 0 };
const poster = $('#poster');
const still = window.matchMedia('(prefers-reduced-motion: reduce)');

const words = () => ({
    title: $('#title').value.trim() || 'Untitled',
    tagline: $('#tagline').value.trim(),
    names: $('#names')
        .value.split(',')
        .map(one => one.trim())
        .filter(Boolean),
    date: $('#date').value.trim(),
});
const data = most => ({ ...smaller(state.photo, most), ...words() });

/* ---- The poster, that moves a little: what is close by moves more than what is far away ---- */

const DEPTH = { back: [1.05, -15], title: [1.012, -5], subject: [1.035, 11], front: [1, 0] };
function compose(g, layers, x, y, light = 1) {
    const { width, height } = g.canvas;
    const k = width / W;
    g.setTransform(1, 0, 0, 1, 0, 0);
    for (const [name, [scale, move]] of Object.entries(DEPTH)) {
        const [w, h] = [width * scale, height * scale];
        // Who stands there grows from the bottom, so that nobody comes loose from the ground
        const top = name === 'subject' ? height * 0.9 - h * 0.9 : (height - h) / 2;
        g.drawImage(layers[name], (width - w) / 2 + x * move * k, top + y * move * 0.6 * k, w, h);
    }
    const shine = g.createRadialGradient(
        width * (0.5 - x * 0.45),
        height * (0.3 - y * 0.25),
        0,
        width * (0.5 - x * 0.45),
        height * (0.3 - y * 0.25),
        width * 0.95
    );
    shine.addColorStop(0, `rgba(255,255,255,${0.16 * light})`);
    shine.addColorStop(1, 'rgba(255,255,255,0)');
    g.save();
    g.globalCompositeOperation = 'soft-light';
    g.fillStyle = shine;
    g.fillRect(0, 0, width, height);
    g.restore();
}

const at = { x: 0, y: 0, toX: 0, toY: 0, hand: 0 };
let dirty = true;
window.addEventListener('pointermove', event => {
    if (event.pointerType === 'touch') return;
    const box = $('.stage').getBoundingClientRect();
    at.toX = clamp(((event.clientX - box.left) / box.width) * 2 - 1, -1, 1);
    at.toY = clamp(((event.clientY - box.top) / box.height) * 2 - 1, -1, 1);
    at.hand = performance.now();
});
function frame(now) {
    requestAnimationFrame(frame);
    if (!state.layers || (still.matches && !dirty)) return;
    if (still.matches) at.x = at.y = 0;
    else {
        const own = now - at.hand > 2500 || !at.hand;
        const [x, y] = own
            ? [Math.sin(now / 2600) * 0.75, Math.cos(now / 3300) * 0.55]
            : [at.toX, at.toY];
        at.x += (x - at.x) * 0.05;
        at.y += (y - at.y) * 0.05;
    }
    dirty = false;
    compose(poster.getContext('2d'), state.layers, at.x, at.y);
    $('.frame').style.transform = `rotateY(${at.x * 7}deg) rotateX(${-at.y * 5}deg)`;
}

/* ---- Drawing it again ---- */

/** The colour of the wall is that of the poster */
function wall() {
    const small = canvas(1, 1);
    const g = small.getContext('2d', { willReadFrequently: true });
    const mid = canvas(20, 30);
    mid.getContext('2d').drawImage(state.layers.back, 0, 0, 20, 30);
    g.drawImage(mid, 0, 0, 20, 20, 0, 0, 1, 1);
    const [r, gr, b] = g.getImageData(0, 0, 1, 1).data;
    const lift = 170 / Math.max(60, r, gr, b);
    document.documentElement.style.setProperty(
        '--glow',
        [r, gr, b].map(one => Math.min(255, Math.round(one * lift))).join(' ')
    );
}
const pause = () => new Promise(done => setTimeout(done));
async function show({ all = true } = {}) {
    if (!state.photo) return;
    const turn = ++state.turn;
    const width = Math.min(
        1100,
        Math.round($('.frame').clientWidth * Math.min(2, window.devicePixelRatio))
    );
    state.layers = draw(state.style, data(1100), width);
    [poster.width, poster.height] = [width, Math.round(width * 1.5)];
    poster.setAttribute(
        'aria-label',
        `${words().title}, in the style ${STYLES.find(one => one.id === state.style).name}`
    );
    dirty = true;
    wall();
    if (!all) return;
    for (const label of document.querySelectorAll('.styles label')) {
        await pause();
        if (turn !== state.turn) return;
        const picture = flat(label.dataset.id, data(420), 260);
        const own = label.querySelector('canvas');
        [own.width, own.height] = [picture.width, picture.height];
        own.getContext('2d').drawImage(picture, 0, 0);
    }
}
let later;
const soon = () => {
    clearTimeout(later);
    later = setTimeout(show, 160);
};

function wrong(text = '') {
    $('.wrong').textContent = text;
    $('.wrong').hidden = !text;
}
function another() {
    [$('#title').value, $('#tagline').value] = TITLES[state.dice++ % TITLES.length];
}
let asked = 0;
/** @param {Blob | string} photo - A photo of the visitor, or the star of an example */
async function use(photo, say) {
    const mine = ++asked;
    wrong();
    const tell = text => mine === asked && ($('.busy').textContent = text);
    tell('Cutting out your star');
    $('.busy').hidden = typeof photo === 'string';
    try {
        const made =
            typeof photo === 'string'
                ? await readStar(photo)
                : await readPhoto(photo, part =>
                      tell(
                          part < 1
                              ? `Fetching the scissors, ${Math.floor(part * 100)}%`
                              : 'Cutting out your star'
                      )
                  );
        if (mine !== asked) return;
        state.photo = { ...made, close: say?.close };
        if (say) for (const name of ['title', 'tagline', 'names']) $(`#${name}`).value = say[name];
        // Somebody else gets a title of their own, unless the visitor wrote one
        else if (STARS.some(one => one.title === $('#title').value)) {
            another();
            $('#names').value = 'You, Your Best Friend, The Dog';
        }
        if (!made.found)
            wrong(
                'We found nobody to cut out, so this is your whole photo. A photo with one person or animal, close by, works best.'
            );
        for (const one of document.querySelectorAll('.examples button'))
            one.setAttribute('aria-pressed', String(one.dataset.id === say?.id));
        await show();
    } catch (error) {
        if (mine === asked) wrong(`${error.message}.`);
    } finally {
        if (mine === asked) $('.busy').hidden = true;
    }
}

/* ---- Saving ---- */

/** On a phone through its own menu, because that can put it with the photos */
async function give(blob, end) {
    const name = `${
        words()
            .title.replace(/[^\p{L}\p{N} -]/gu, '')
            .trim() || 'poster'
    }.${end}`;
    const file = new File([blob], name, { type: blob.type.split(';')[0] });
    if (window.matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
        try {
            await navigator.share({ files: [file] });
            return true;
        } catch (error) {
            if (error.name === 'AbortError') return false;
            // Too long ago that somebody touched the button: then as a download
        }
    }
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    return true;
}
async function busy(button, text, work) {
    const [before, all] = [button.textContent, document.querySelectorAll('.actions button')];
    all.forEach(one => (one.disabled = true));
    button.textContent = text;
    $('.note').textContent = '';
    await new Promise(done => setTimeout(done, 40));
    try {
        await work();
    } catch (error) {
        $('.note').textContent = `That did not work: ${error.message}`;
    } finally {
        button.textContent = before;
        all.forEach(one => (one.disabled = false));
    }
}
/** Large enough for a print of 34 by 51 centimetres */
async function save() {
    const picture = flat(state.style, data(1400), 2000);
    const blob = await new Promise(done => picture.toBlob(done, 'image/jpeg', 0.94));
    if (!blob) throw new Error('the picture is too large for this browser');
    if (await give(blob, 'jpg')) $('.note').textContent = 'Saved. Large enough to print and frame.';
}
const FILM = ['video/mp4;codecs=avc1.640028', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'];
/** One slow swing, that starts again without a jump */
async function film() {
    const type =
        window.MediaRecorder && FILM.find(one => window.MediaRecorder.isTypeSupported(one));
    if (!type) throw new Error('this browser cannot make a film');
    const layers = draw(state.style, data(1100), 720);
    const screen = canvas(720, 1080);
    const g = screen.getContext('2d');
    const parts = [];
    const recorder = new window.MediaRecorder(screen.captureStream(30), {
        mimeType: type,
        videoBitsPerSecond: 9e6,
    });
    recorder.ondataavailable = event => parts.push(event.data);
    const ended = new Promise((done, fail) => {
        recorder.onstop = done;
        recorder.onerror = () => fail(new Error('the film stopped'));
    });
    const long = 6000;
    compose(g, layers, 0, 0.8);
    recorder.start();
    const start = performance.now();
    await new Promise(done => {
        const step = () => {
            const part = (performance.now() - start) / long;
            if (part >= 1) return done();
            compose(
                g,
                layers,
                Math.sin(part * Math.PI * 2),
                Math.cos(part * Math.PI * 2) * 0.8,
                1.6
            );
            setTimeout(step, 1000 / 32);
        };
        step();
    });
    recorder.stop();
    await ended;
    if (await give(new Blob(parts, { type }), type.startsWith('video/mp4') ? 'mp4' : 'webm'))
        $('.note').textContent = 'Saved. Six seconds, and it goes round without a jump.';
}

/* ---- The page ---- */

for (const one of STYLES) {
    const label = document.createElement('label');
    label.dataset.id = one.id;
    const input = Object.assign(document.createElement('input'), {
        type: 'radio',
        name: 'style',
        value: one.id,
        checked: one.id === state.style,
    });
    input.addEventListener('change', () => {
        state.style = one.id;
        show({ all: false });
        label.scrollIntoView({
            block: 'nearest',
            inline: 'center',
            behavior: still.matches ? 'auto' : 'smooth',
        });
    });
    label.append(input, canvas(2, 3), one.name);
    $('.styles').append(label);
}
const star = one => use(`stars/${one.id}.webp`, one);
for (const one of STARS) {
    const button = Object.assign(document.createElement('button'), {
        type: 'button',
        title: one.who,
    });
    button.dataset.id = one.id;
    button.append(
        Object.assign(new Image(), {
            src: `stars/${one.id}-small.webp`,
            alt: one.who,
            width: 52,
            height: 52,
        })
    );
    button.addEventListener('click', () => star(one));
    $('.examples').append(button);
}
$('#file').addEventListener('change', event => {
    const [file] = event.target.files;
    if (file) use(file);
    event.target.value = '';
});
window.addEventListener('dragover', event => event.preventDefault());
window.addEventListener('drop', event => {
    event.preventDefault();
    const file = [...event.dataTransfer.files].find(one => one.type.startsWith('image/'));
    if (file) use(file);
});
$('.words').addEventListener('input', soon);
$('.words').addEventListener('submit', event => event.preventDefault());
$('#dice').addEventListener('click', () => {
    another();
    show();
});
$('#save').addEventListener('click', event => busy(event.currentTarget, 'One moment', save));
$('#move').addEventListener('click', event =>
    busy(event.currentTarget, 'Filming, six seconds', film)
);
let wide = window.innerWidth;
window.addEventListener('resize', () => {
    if (window.innerWidth !== wide) soon();
    wide = window.innerWidth;
});

$('#date').value = DATE;
// Also the letters that come from far away, such as ő
await Promise.allSettled(FONTS.map(one => document.fonts.load(one, 'Aő')));
requestAnimationFrame(frame);
await star(STARS[0]);
document.documentElement.dataset.ready = 'true';
