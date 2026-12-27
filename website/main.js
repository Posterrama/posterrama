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

function overlay(el, strength, x, y, z, w, h) {
    el.style.opacity = strength;
    if (strength <= 0) return;
    const a = room.project(x - w / 2, y + h / 2, z);
    const b = room.project(x + w / 2, y - h / 2, z);
    el.style.transform = `translate(${a[0]}px, ${a[1]}px)`;
    el.style.width = `${b[0] - a[0]}px`;
    el.style.height = `${b[1] - a[1]}px`;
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

function copyVisibility(y) {
    const vh = window.innerHeight;
    spans.forEach(({ copy, from, to }, i) => {
        const enter = i === 0 ? 1 : clamp((y - from + vh * 0.22) / (vh * 0.3));
        const leave = clamp((to + vh * (i === 0 ? 0.28 : 0.2) - y) / (vh * 0.24));
        const last = i === spans.length - 1;
        copy.style.setProperty('--show', Math.min(enter, last ? 1 : leave));
        copy.style.setProperty('--rise', `${(1 - enter) * 3.5 - (last ? 0 : (1 - leave) * 3)}rem`);
        copy.inert = Math.min(enter, last ? 1 : leave) < 0.05;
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
