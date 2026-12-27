import { POSTERS } from './posters.js';
import { Room } from './scene.js';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const still = window.matchMedia('(prefers-reduced-motion: reduce)');
const root = document.documentElement;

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
    ['#on-sleep p', 0.245, 0.91, '0, -100%'],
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
    spans.forEach(({ copy, from, to }, i) => {
        const entered = i === 0 || y > from - vh * 0.1;
        const left = i < spans.length - 1 && y > to + vh * 0.1;
        const lit = entered && !left;
        if (copy.inert === !lit) return;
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
let mode = 'cinema';
let turn = 0;
let timer = 0;

const image = (slug, className = '') => {
    const img = new Image();
    img.src = `posters/${slug}.webp`;
    img.alt = '';
    img.className = className;
    return img;
};

function layer(className) {
    const el = document.createElement('div');
    el.className = `layer ${className}`;
    screen.append(el);
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('on')));
    const old = $$('.layer', screen).slice(0, -1);
    setTimeout(() => old.forEach(o => o.remove()), 1500);
    return el;
}

const text = (tag, value) => {
    const el = document.createElement(tag);
    el.textContent = value;
    return el;
};

const HEADERS = ['Now showing', 'Coming soon', 'Late night feature', 'Certified classic'];
const show = {
    cinema() {
        const poster = POSTERS[turn % POSTERS.length];
        const el = layer('s-cinema');
        el.style.setProperty('--c', poster.color);
        el.append(
            text('strong', HEADERS[turn % HEADERS.length]),
            image(poster.slug),
            text('span', `${poster.year}  ${poster.runtime}  ${poster.genre}`)
        );
        glow(poster.color);
        return 4800;
    },
    wallart() {
        let grid = $('.s-wallart', screen);
        if (!grid) {
            grid = layer('s-wallart');
            for (let i = 0; i < 24; i++) {
                const cell = document.createElement('div');
                cell.append(image(POSTERS[(i * 5 + (i >> 3) * 3) % POSTERS.length].slug));
                grid.append(cell);
            }
            glow('#ffb27a');
            return 900;
        }
        const at = Math.floor(Math.random() * 24);
        const cell = grid.children[at];
        const front = cell.lastElementChild;
        // Never the same film twice in a row, a column or on a corner
        const near = [-9, -8, -7, -2, -1, 0, 1, 2, 7, 8, 9].map(
            d => grid.children[at + d]?.lastElementChild.src
        );
        const free = POSTERS.filter(p => !near.some(src => src?.endsWith(`/${p.slug}.webp`)));
        const poster = free[Math.floor(Math.random() * free.length)];
        const back = image(poster.slug, 'back');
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
        return 520;
    },
    screensaver() {
        const wides = POSTERS.filter(p => p.wide);
        const poster = wides[turn % wides.length];
        const el = layer('s-sleep');
        const title = document.createElement('p');
        title.append(text('b', poster.title), `${poster.year}, ${poster.genre.toLowerCase()}`);
        el.append(
            image(`${poster.slug}-wide`, 'art'),
            image(poster.slug, 'poster'),
            title,
            text('time', clock())
        );
        glow(poster.color);
        return 6500;
    },
};

function play() {
    clearTimeout(timer);
    const wait = show[mode]();
    turn++;
    if (!still.matches) timer = setTimeout(play, wait);
}

$('#pick-mode').addEventListener('change', e => {
    mode = e.target.value;
    wall.classList.toggle('wide-screen', mode !== 'cinema');
    play();
});
$('#pick-wall').addEventListener('change', e => wall.style.setProperty('--wall', e.target.value));
$('#lights').addEventListener('click', e => {
    const dark = wall.classList.toggle('dark');
    e.currentTarget.textContent = dark ? 'Lights on' : 'Lights off';
});
$('#lights').removeAttribute('aria-pressed');
new IntersectionObserver(([entry]) => {
    if (entry.isIntersecting) play();
    else clearTimeout(timer);
}).observe(wall);

/* The booth: a row of screens that follows the preset you press */

const booth = $('#looks');
const lineUp = $$('.line-up img', booth);
const presets = $$('input', booth);
let look = 0;
let lookTimer = 0;
let chosen = false;

function showLook(next) {
    look = next;
    const count = lineUp.length;
    const half = count / 2;
    lineUp.forEach((img, i) => {
        // The row is a loop: whatever leaves on one side comes back, unseen, on the other
        const offset = ((i - look + half + count) % count) - half;
        img.style.setProperty('--o', offset);
        img.classList.toggle('on', offset === 0);
        img.classList.toggle('off', Math.abs(offset) > half - 2);
    });
    presets[look].checked = true;
    booth.style.setProperty('--glow', lineUp[look].dataset.glow);
}

function tour() {
    clearInterval(lookTimer);
    if (still.matches || chosen) return;
    lookTimer = setInterval(() => showLook((look + 1) % lineUp.length), 2600);
}

function chooseLook(next) {
    chosen = true;
    clearInterval(lookTimer);
    showLook(next);
}

presets.forEach((input, i) => input.addEventListener('change', () => chooseLook(i)));
lineUp.forEach((img, i) => img.addEventListener('click', () => chooseLook(i)));
showLook(0);
new IntersectionObserver(
    ([entry]) => {
        if (entry.isIntersecting) tour();
        else clearInterval(lookTimer);
    },
    { threshold: 0.3 }
).observe($('.line-up', booth));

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
window.addEventListener('scroll', sweep, { passive: true });
window.addEventListener('resize', sweep);
sweep();

/* Clock on the screensaver, and the copy button */

const time = $('time', onSleep);
const setTime = () => (time.textContent = clock());
setTime();
setInterval(setTime, 5000);

$('#copy').addEventListener('click', async e => {
    const button = e.currentTarget;
    const code = $('#command');
    try {
        await navigator.clipboard.writeText(code.textContent);
        button.textContent = 'Copied';
    } catch (_) {
        window.getSelection().selectAllChildren(code);
        button.textContent = 'Selected';
    }
    setTimeout(() => (button.textContent = 'Copy'), 2200);
});
