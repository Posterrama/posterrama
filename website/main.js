import { POSTERS } from './posters.js';
import { Room } from './scene.js';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const still = window.matchMedia('(prefers-reduced-motion: reduce)');
const root = document.documentElement;
// The text of the page only waits for its turn when this runs, see .scripted in style.css
root.classList.add('scripted');

const glow = color => root.style.setProperty('--glow', color);
const clock = () =>
    new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

/* The room behind the page */

const canvas = $('#room');
const acts = $$('.act');
const house = $('.house');
let room = null;
try {
    room = new Room(canvas, POSTERS, { still: still.matches });
} catch (_) {
    const wall = document.createElement('div');
    wall.className = 'plain-wall';
    wall.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 48; i++) {
        const img = new Image();
        img.src = `posters/${POSTERS[(i * 5) % POSTERS.length].slug}.webp`;
        img.alt = '';
        wall.append(img);
    }
    canvas.replaceWith(wall);
}

let spans = [];
function measure() {
    const vh = window.innerHeight;
    spans = acts.map(act => {
        const top = act.getBoundingClientRect().top + window.scrollY;
        return { act, copy: $('.copy', act), from: top, to: top + act.offsetHeight - vh };
    });
}

/** Scroll position to stage number: each act holds its picture, the change happens in between */
function stageAt(y) {
    const vh = window.innerHeight;
    if (y <= spans[0].to) {
        // The hero holds for a moment, then starts to leave
        return 0;
    }
    for (let i = 0; i < spans.length - 1; i++) {
        const leave = spans[i].to;
        const arrive = Math.min(spans[i + 1].from + vh * 0.12, spans[i + 1].to);
        if (y < arrive) return i + clamp((y - leave) / (arrive - leave));
        if (y <= spans[i + 1].to) return i + 1;
    }
    return spans.length - 1;
}

const onCinema = $('#on-cinema');
const onSleep = $('#on-sleep');
let stage = 0;
let shown = null;

// Where the words sit on a screen (0 to 1), and which point of the text goes there. Each line only
// gets a new transform: anything that needs layout is rounded to whole pixels and would shake.
const words = [
    ['.marquee', 0.5, 0, '-50%, -125%'],
    ['.credits-line', 0.5, 1, '-50%, 50%'],
    ['#on-sleep time', 0.96, 0.05, '-100%, 0'],
    ['#on-sleep p', 0.045, 0.92, '0, -100%'],
].map(([selector, ...place]) => [$(selector), ...place]);

function overlay(el, strength, x, y, z, w, h) {
    el.style.opacity = strength;
    if (strength <= 0) return;
    const a = room.project(x - w / 2, y + h / 2, z);
    const b = room.project(x + w / 2, y - h / 2, z);
    words.forEach(([line, u, v, anchor]) => {
        if (line.parentElement !== el) return;
        const left = a[0] + (b[0] - a[0]) * u;
        const top = a[1] + (b[1] - a[1]) * v;
        line.style.transform = `translate(${left}px, ${top}px) translate(${anchor})`;
    });
}

function caption(poster) {
    if (shown === poster) return;
    shown = poster;
    glow(poster.color);
    $('.credits-line b').textContent = poster.title;
    $('.credits-line span').textContent = `${poster.year}  ${poster.runtime}  ${poster.genre}`;
}

if (room) {
    room.onWide = poster => {
        $('b', onSleep).textContent = poster.title;
        $('span', onSleep).textContent = `${poster.year}, ${poster.genre.toLowerCase()}`;
        if (Math.round(stage) === 3) glow(poster.color);
    };
}

// Scrolling only switches the text on and off; CSS does the fading. Moving it along from here
// competes with the scrolling of the browser itself, and then the text shakes.
function copyVisibility(y) {
    const vh = window.innerHeight;
    // A link stops below the bar: in a low window that is more than a tenth of it
    const ahead = Math.max(vh * 0.1, 96);
    spans.forEach(({ copy, from, to }, i) => {
        const entered = i === 0 || y > from - ahead;
        const left = i < spans.length - 1 && y > to + vh * 0.1;
        const lit = entered && !left;
        // Both: at the start nothing is inert, and nothing is lit
        if (copy.inert === !lit && copy.classList.contains('lit') === lit) return;
        copy.classList.toggle('lit', lit);
        copy.inert = !lit;
    });
}

let lastY = window.scrollY;
function tick(now) {
    requestAnimationFrame(tick);
    const y = window.scrollY;
    copyVisibility(y);
    if (!room) return;
    const box = house.getBoundingClientRect();
    const covered = box.top <= 0 && box.bottom >= window.innerHeight;
    if (covered || document.hidden) {
        room.last = undefined;
        stage = stageAt(y);
        return;
    }
    const wanted = stageAt(y);
    stage = still.matches ? Math.round(wanted) : stage + (wanted - stage) * 0.16;
    if (Math.abs(wanted - stage) < 0.0005) stage = wanted;
    room.stage = stage;
    room.frame(now);

    const lead = room.tiles[room.hero];
    const poster = POSTERS[lead.flip > 0.5 ? lead.next : lead.art];
    if (stage > 0.5 && stage < 2.4) caption(poster);
    const at = room.stages[1].at[room.hero];
    overlay(onCinema, clamp(1 - Math.abs(stage - 1) * 5), at.x, at.y, at.z, at.k, at.k * 1.5);
    overlay(onSleep, clamp(1 - Math.abs(stage - 3) * 5), 0, room.tv.y, 0, room.tv.w, room.tv.h);
}

let width = window.innerWidth;
window.addEventListener('resize', () => {
    measure();
    // Mobile browsers resize while their toolbar slides away; only react to real changes
    if (window.innerWidth !== width || window.matchMedia('(pointer: fine)').matches) {
        width = window.innerWidth;
        room?.resize();
    }
});
window.addEventListener('load', measure);
document.fonts?.ready.then(measure);
// Whatever else moves the acts, such as text in the demo that takes another line
new ResizeObserver(measure).observe($('main'));
measure();

window.addEventListener(
    'scroll',
    () => {
        const y = window.scrollY;
        if (Math.abs(y - lastY) > 6) {
            $('.bar').classList.toggle('away', y > lastY && y > window.innerHeight * 0.6);
            lastY = y;
        }
    },
    { passive: true }
);

if (room && window.matchMedia('(pointer: fine)').matches) {
    window.addEventListener('pointermove', e => {
        const p = room.pointer;
        p.x = (e.clientX / window.innerWidth) * 2 - 1;
        p.y = (e.clientY / window.innerHeight) * 2 - 1;
        p.px = e.clientX;
        p.py = e.clientY;
        p.active = !e.target.closest?.('.house, .bar, footer');
    });
    window.addEventListener('click', e => {
        if (e.target.closest('a, button, .house, footer')) return;
        const tile = room.tiles[room.hover];
        if (tile) room.flip(tile);
    });
}
canvas.addEventListener?.('webglcontextlost', e => {
    e.preventDefault();
    location.reload();
});
requestAnimationFrame(tick);

/* See it on your wall */

const wall = $('#preview');
const screen = $('.screen', wall);
const picture = $('.picture', screen);
const lookPicker = $('#wall-look');
const chosenIn = id => $('input:checked', $(id)).value;
let turn = 0;
let timer = 0;

const image = (src, className = '') => {
    const img = new Image();
    img.src = `${src}.webp`;
    img.alt = '';
    img.className = className;
    return img;
};

/** Put a new picture over the old one, as soon as it has loaded */
function layer(className, ...content) {
    const el = document.createElement('div');
    el.className = `layer ${className}`;
    el.append(...content);
    picture.append(el);
    const loading = $$('img', el).map(img => img.decode().catch(() => {}));
    Promise.all(loading).then(() => {
        const layers = $$('.layer', picture);
        if (!layers.includes(el)) return;
        void el.offsetWidth;
        el.classList.add('on');
        const old = layers.slice(0, layers.indexOf(el));
        setTimeout(() => old.forEach(one => one.remove()), 1500);
    });
    return el;
}

// The pictures in img/looks come out of the real app, on a portrait and on a landscape screen. In
// Cinema each look has two titles that are showing now, and two that are coming.
const LOOKS = {
    cinema: {
        lightbox: ['Lit poster case', 'paper-tigers', 'orbit-nine', 'fathom', 'red-kites'],
        premiere: ['Premiere', 'salt', 'two-minutes-to-dawn', 'the-last-lighthouse', 'fathom'],
        scene: ['Scene', 'orbit-nine', 'the-last-lighthouse', 'salt', 'fathom'],
        museum: ['Museum', 'moth', 'the-cartographer', 'glasshouse', 'cold-harvest'],
        classic: ['Classic cinema', 'the-last-lighthouse', 'cold-harvest', 'fathom', 'glasshouse'],
        noir: ['Noir', 'moth', 'the-understudy', 'night-bus', 'static'],
        minimal: ['Minimal', 'glasshouse', 'red-kites', 'paper-tigers', 'the-cartographer'],
        projector: ['Projector', 'static', 'two-minutes-to-dawn', 'cold-harvest', 'moth'],
        blockbuster: [
            'Blockbuster',
            'avalanche',
            'paper-tigers',
            'orbit-nine',
            'two-minutes-to-dawn',
        ],
        artdeco: ['Art deco', 'the-understudy', 'moth', 'salt', 'the-last-lighthouse'],
        drivein: ['Drive-in', 'night-bus', 'orbit-nine', 'paper-tigers', 'down-the-well'],
        premium: ['Premium', 'orbit-nine', 'fathom', 'the-last-lighthouse', 'glasshouse'],
        indie: ['Indie', 'the-cartographer', 'glasshouse', 'red-kites', 'cold-harvest'],
        home: ['Home cinema', 'red-kites', 'the-last-lighthouse', 'down-the-well', 'fathom'],
    },
    wallart: {
        reveal: ['One big picture'],
        round: ['The round room'],
        hero: ['Hero'],
        gallery: ['Gallery'], // This one moves on the page itself
    },
    screensaver: {
        title: ['Title and time', 'orbit-nine', 'the-last-lighthouse'],
        wide: ['Widescreen', 'salt', 'fathom'],
        time: ['The time', 'red-kites', 'moth'],
        calm: ['Calm', 'the-last-lighthouse', 'salt'],
    },
};
const lookOf = mode => LOOKS[mode][lookPicker.value];
const bySlug = slug => POSTERS.find(poster => poster.slug === slug);
const hang = (...name) => layer('s-real', image(`img/looks/${name.filter(Boolean).join('-')}`));

// Each returns how long it stays, and the title when there is one
const show = {
    cinema({ soon, tall }) {
        const second = turn % 2;
        const poster = bySlug(lookOf('cinema')[1 + (soon ? 2 : 0) + second]);
        hang(lookPicker.value, !tall && 'wide', soon && 'soon', second && '2');
        glow(poster.color);
        return [5200, poster];
    },
    wallart({ tall }) {
        const look = lookPicker.value;
        if (look !== 'gallery') {
            // Three moments of the same wall
            const moment = turn % 3;
            hang('wallart', look, !tall && 'wide', moment && String(moment + 1));
            glow('#ffb27a');
            return [4200];
        }
        const [columns, rows] = tall ? [4, 5] : [8, 3];
        const count = columns * rows;
        // The newest layer: an older one can still be fading out
        const grid = $('.layer:last-child', picture);
        if (!grid?.matches('.s-wallart') || grid.childElementCount !== count) {
            const cells = Array.from({ length: count }, (_, i) => {
                const cell = document.createElement('div');
                const at = (i % columns) * 5 + Math.floor(i / columns) * 9;
                cell.append(image(`posters/${POSTERS[at % POSTERS.length].slug}`));
                return cell;
            });
            layer(`s-wallart ${tall ? 'tall' : ''}`, ...cells);
            glow('#ffb27a');
            return [1600];
        }
        const at = Math.floor(Math.random() * count);
        const cell = grid.children[at];
        const front = cell.lastElementChild;
        // Never the same film twice in a row, a column or on a corner
        const near = [-1, 0, 1].flatMap(row => [-2, -1, 0, 1, 2].map(d => at + row * columns + d));
        const taken = near.map(one => grid.children[one]?.lastElementChild.src);
        const free = POSTERS.filter(p => !taken.some(src => src?.endsWith(`/${p.slug}.webp`)));
        const poster = free[Math.floor(Math.random() * free.length)];
        const back = image(`posters/${poster.slug}`, 'back');
        cell.append(back);
        back.decode()
            .catch(() => {})
            .then(() => {
                void back.offsetWidth;
                back.classList.remove('back');
                front.classList.add('gone');
                setTimeout(() => front.remove(), 1100);
            });
        if (turn % 4 === 0) glow(poster.color);
        return [520];
    },
    screensaver({ tall }) {
        const second = turn % 2;
        const poster = bySlug(lookOf('screensaver')[1 + second]);
        hang('screensaver', lookPicker.value, !tall && 'wide', second && '2');
        glow(poster.color);
        return [6500, poster];
    },
};

const isFull = () => (document.fullscreenElement || document.webkitFullscreenElement) === screen;

function play() {
    clearTimeout(timer);
    const mode = chosenIn('#pick-mode');
    const soon = mode === 'cinema' && chosenIn('#pick-programme') === 'soon';
    // In full screen, this display is the screen on the wall
    const tall = isFull()
        ? window.innerHeight > window.innerWidth
        : chosenIn('#pick-screen') === 'portrait';
    picture.classList.toggle('tall', tall);
    const [wait, poster] = show[mode]({ soon, tall });
    turn++;
    const look = `, look ${lookPicker.selectedOptions[0].text}`;
    const title = poster ? `. ${soon ? 'Coming soon' : 'Now showing'}: ${poster.title}` : '';
    picture.setAttribute(
        'aria-label',
        `A ${tall ? 'portrait' : 'landscape'} screen on a wall. Mode ${mode}${look}${title}`
    );
    if (!still.matches) timer = setTimeout(play, wait);
}

/** Only offer what does something in this mode */
function offer() {
    const mode = chosenIn('#pick-mode');
    $('#pick-programme').hidden = mode !== 'cinema';
    const looks = Object.entries(LOOKS[mode]);
    if (lookPicker.options[0]?.value === looks[0][0] && lookPicker.length === looks.length) return;
    lookPicker.replaceChildren(...looks.map(([value, [label]]) => new window.Option(label, value)));
}

function choose() {
    offer();
    turn = 0;
    play();
}

for (const id of ['#pick-mode', '#pick-programme', '#pick-look', '#pick-screen'])
    $(id).addEventListener('change', choose);
for (const step of $$('.step'))
    step.addEventListener('click', () => {
        const count = lookPicker.length;
        lookPicker.selectedIndex = (lookPicker.selectedIndex + Number(step.value) + count) % count;
        choose();
    });
$('#pick-wall').addEventListener('change', e => wall.style.setProperty('--wall', e.target.value));
$('#lights').addEventListener('click', e => {
    const dark = wall.classList.toggle('dark');
    e.currentTarget.textContent = dark ? 'Lights on' : 'Lights off';
});

const askFull = screen.requestFullscreen || screen.webkitRequestFullscreen;
const full = $('#full');
let idle = 0;
/** Hide the pointer and the button while nobody touches anything */
function wake() {
    clearTimeout(idle);
    screen.classList.remove('idle');
    if (isFull()) idle = setTimeout(() => screen.classList.add('idle'), 2500);
}
// An iPhone cannot do this
full.hidden = !askFull || !(document.fullscreenEnabled || document.webkitFullscreenEnabled);
full.addEventListener('click', async () => {
    try {
        await askFull.call(screen);
    } catch (_) {
        full.hidden = true;
    }
});
const leaveFull = () => (document.exitFullscreen || document.webkitExitFullscreen).call(document);
$('.leave', screen).addEventListener('click', leaveFull);
document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && isFull()) leaveFull();
});
screen.addEventListener('pointermove', wake);
screen.addEventListener('pointerdown', wake);
for (const name of ['fullscreenchange', 'webkitfullscreenchange'])
    document.addEventListener(name, () => {
        wake();
        play();
        if (!isFull()) full.focus({ preventScroll: true });
    });
window.addEventListener('resize', () => {
    // The display itself was turned
    if (isFull() && picture.matches('.tall') !== window.innerHeight > window.innerWidth) play();
});

// A browser can remember what was chosen before
offer();
new IntersectionObserver(([entry]) => {
    if (entry.isIntersecting) play();
    else clearTimeout(timer);
}).observe(wall);

/* The desk: a line between day and night, that follows the scroll until someone takes hold of it */

const desk = $('.stage');
const line = $('#day-night');
const setLine = at => {
    desk.style.setProperty('--line', `${at}%`);
    line.value = at;
};
let held = still.matches;
function sweep() {
    if (held) return;
    const { top, height } = desk.getBoundingClientRect();
    const vh = window.innerHeight;
    if (top > vh || top + height < 0) return;
    // From all day, when the window comes up, to mostly night, when it leaves
    const seen = clamp((vh * 0.45 - top) / (height * 0.85));
    setLine(100 - 72 * seen * seen * (3 - 2 * seen));
}
line.addEventListener('input', () => {
    held = true;
    setLine(line.value);
});
// The steps of the slider are tiny, for a line that follows a finger; a key moves it further
line.addEventListener('keydown', e => {
    const way = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
    if (!way || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    held = true;
    setLine(clamp(Number(line.value) + way * 5, 0, 100));
});
window.addEventListener('scroll', sweep, { passive: true });
window.addEventListener('resize', sweep);
sweep();

/* Front Row: the clips play while they are seen */

const clips = $$('.front-row li video');
const watchClip = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries)
        if (isIntersecting && !still.matches) target.play().catch(() => {});
        else target.pause();
});
for (const clip of clips) watchClip.observe(clip);

/* The hallway of Front Row, drawn here: a film that fills the page is never as sharp as the page */

const hall = $('.trailer');
const hallFilm = $('video', hall);
async function openHall() {
    const { Walk, TOUR, tourAt } = await import('./front-row/walk.js');
    const view = document.createElement('canvas');
    view.setAttribute('aria-hidden', 'true');
    const walk = new Walk(view, 'front-row/');
    await walk.load();
    hallFilm.after(view);
    let isSeen = false;
    let isLost = false;
    let frame = 0;
    let clock = 0;
    let before = 0;
    let last = 0;
    const step = now => {
        frame = isSeen && !isLost ? requestAnimationFrame(step) : 0;
        if (!frame) return walk.rest();
        clock += clamp((now - before) / 1000, 0, 0.1);
        before = now;
        const t = clock % TOUR;
        if (t < last) walk.again();
        last = t;
        walk.draw(tourAt(t), clock, true);
        // Dark between the end and the beginning
        view.style.opacity = clamp((TOUR - t) / 0.7);
    };
    new IntersectionObserver(([{ isIntersecting }]) => {
        isSeen = isIntersecting;
        if (!isSeen || frame) return;
        before = performance.now();
        frame = requestAnimationFrame(step);
    }).observe(hall);
    view.addEventListener('webglcontextlost', () => {
        isLost = true;
        view.remove();
        watchClip.observe(hallFilm);
    });
}
// Only for who comes near it. Without 3D the film does it
if (!still.matches)
    new IntersectionObserver(
        ([{ isIntersecting }], observer) => {
            if (!isIntersecting) return;
            observer.disconnect();
            openHall().catch(() => watchClip.observe(hallFilm));
        },
        { rootMargin: '100% 0px' }
    ).observe(hall);

/* Clock on the screensaver, and the copy buttons */

const time = $('time', onSleep);
const setTime = () => (time.textContent = clock());
setTime();
setInterval(setTime, 5000);

for (const command of $$('.command')) {
    $('button', command).addEventListener('click', async ({ currentTarget: button }) => {
        const code = $('code', command);
        try {
            await navigator.clipboard.writeText(code.textContent);
            button.textContent = 'Copied';
        } catch (_) {
            window.getSelection().selectAllChildren(code);
            button.textContent = 'Selected';
        }
        setTimeout(() => (button.textContent = 'Copy'), 2200);
    });
}
