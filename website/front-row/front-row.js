import { Walk } from './walk.js?v=2';

const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const all = (query, from = document) => [...from.querySelectorAll(query)];

// Who does not want movement gets still pictures, and everybody can stop the clips
let isStill = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const button = document.querySelector('.still');
const listeners = [];
function tell() {
    button.textContent = isStill ? 'Play the clips' : 'Stop the clips';
    button.setAttribute('aria-pressed', String(isStill));
    for (const listener of listeners) listener();
}
button.addEventListener('click', () => {
    isStill = !isStill;
    tell();
});

/* ---- The living posters: one hangs in front, still at first and then it is not ---- */

{
    const alive = document.querySelector('.alive-stage');
    const posters = all('.alive-row li', alive);
    const films = posters.map(one => one.querySelector('video'));
    const MANY = posters.length;
    // Where a poster hangs, by its place behind the one in front: how far to the right in widths of a
    // poster, how large, how far turned, how much light is on it, and how much there is of it. A place
    // further than the last is the same as the first one, so both of those are not to be seen
    const WIDE_ROW = [
        [-1.5, -0.62, 0.8, 30, 0.2, 0],
        [-1, -0.42, 0.86, 22, 0.3, 0],
        [-0.6, -0.27, 0.91, 15, 0.5, 1],
        [0, 0, 1, 0, 1, 1],
        [1, 0.64, 0.82, -32, 0.62, 1],
        [2, 0.94, 0.69, -40, 0.42, 1],
        [3, 1.165, 0.58, -44, 0.28, 1],
        [3.5, 1.24, 0.54, -46, 0.16, 0],
    ];
    const HIGH_ROW = [
        [-1.5, -1.1, 0.74, 40, 0.1, 0],
        [-1, -0.83, 0.84, 28, 0.45, 1],
        [0, 0, 1, 0, 1, 1],
        [1, 0.83, 0.84, -28, 0.45, 1],
        [1.5, 1.1, 0.74, -40, 0.1, 0],
        [3.5, 1.1, 0.74, -40, 0.1, 0],
    ];
    const isHigh = window.matchMedia('(max-aspect-ratio: 95/100)');
    const HANGS = 1900; // An ordinary poster first, for as long as it takes to see that
    const STAYS = 10500; // Then its great moment, and after that the next one comes

    let front = 0; // Counts on, so that the row never ends
    let at = 0;
    let speed = 0;
    let drag = null;
    let wantsLiving = !isStill;
    let isAliveSeen = false;
    let hasHung = false;
    let isChosen = false; // Somebody picked a poster: from then on nothing moves by itself
    let timer = 0;
    let frame = 0;

    const around = i => ((i % MANY) + MANY) % MANY;
    function place() {
        const row = isHigh.matches ? HIGH_ROW : WIDE_ROW;
        posters.forEach((poster, i) => {
            const off = around(i - at + 1.5) - 1.5;
            const next = Math.max(
                1,
                row.findIndex(([from]) => from >= off)
            );
            const [a, b] = [row[next - 1], row[next]];
            const part = (off - a[0]) / (b[0] - a[0]);
            const [, x, size, turn, light, there] = a.map((v, k) => v + (b[k] - v) * part);
            poster.style.transform = `translateX(${(x * 100).toFixed(2)}%) scale(${size.toFixed(4)}) rotateY(${turn.toFixed(2)}deg)`;
            poster.style.setProperty('--light', light.toFixed(3));
            poster.style.opacity = there.toFixed(3);
            poster.style.visibility = there < 0.01 ? 'hidden' : '';
            poster.style.zIndex = 9 - Math.round(Math.abs(off) * 2);
        });
    }

    function showAlive() {
        const is = wantsLiving && hasHung && !isStill;
        const now = around(front);
        alive.classList.toggle('is-still', !is);
        for (const one of all('.alive-switch button', alive))
            one.setAttribute('aria-pressed', String((one.dataset.is === 'living') === is));
        films.forEach((film, i) => {
            posters[i].classList.toggle('is-front', i === now);
            film.toggleAttribute('aria-hidden', i !== now);
            if (i === now && is && isAliveSeen && !document.hidden) film.play().catch(() => {});
            else film.pause();
            // The first picture of the film is the poster itself
            if (i === now && !is) film.currentTime = 0;
        });
        if (isAliveSeen) light();
    }

    // How it goes on: it hangs, it lives, and then the next one comes
    function plan(hangs = HANGS) {
        clearTimeout(timer);
        timer = setTimeout(() => {
            hasHung = true;
            showAlive();
            // The next film is there before it is needed
            films[around(front + 1)].preload = 'auto';
            if (isChosen || isStill) return;
            timer = setTimeout(() => {
                if (isAliveSeen && !document.hidden && wantsLiving && !isStill && !isChosen)
                    go(front + 1);
                else plan(0);
            }, STAYS);
        }, hangs);
    }

    function go(to) {
        if (to !== front) {
            front = to;
            hasHung = false;
            films[around(front)].preload = 'auto';
            films[around(front)].currentTime = 0;
            showAlive();
            plan(1100);
        }
        move();
    }

    // A spring, so that a poster that was pushed glides on into its place
    let before = 0;
    function move() {
        if (frame) return;
        before = performance.now();
        const step = now => {
            const passed = Math.min(0.032, (now - before) / 1000);
            before = now;
            if (isStill) at = front;
            else if (!drag) {
                speed += ((front - at) * 46 - speed * 13) * passed;
                at += speed * passed;
            }
            const isThere = !drag && Math.abs(front - at) < 0.0006 && Math.abs(speed) < 0.004;
            if (isThere) {
                at = front;
                speed = 0;
            }
            place();
            frame = isThere ? 0 : requestAnimationFrame(step);
        };
        frame = requestAnimationFrame(step);
    }

    // The light of the poster on the wall behind it. It follows the film: lightning lights up the room
    const wall = alive.querySelector('.alive-glow');
    const wallPen = wall.getContext('2d');
    const small = Object.assign(document.createElement('canvas'), { width: 32, height: 48 });
    const smallPen = small.getContext('2d');
    // Only a few dots of it, so that one bird is no dark spot on the wall
    const few = Object.assign(document.createElement('canvas'), { width: 4, height: 6 });
    const fewPen = few.getContext('2d');
    const more = Object.assign(document.createElement('canvas'), { width: 16, height: 24 });
    const morePen = more.getContext('2d');
    for (const pen of [smallPen, fewPen, morePen]) pen.imageSmoothingQuality = 'high';
    fewPen.globalCompositeOperation = morePen.globalCompositeOperation = 'copy';
    const stills = posters.map((_, i) => {
        const picture = new Image();
        picture.onload = () => i === around(front) && light();
        return picture;
    });
    let lit = 0;
    let lighting = 0;
    function light() {
        if (lighting) return;
        const step = now => {
            const film = films[around(front)];
            const isMoving = !film.paused || frame || now - lit < 0;
            if (now - lit > 45 || !lit) {
                lit = now;
                const still = stills[around(front)];
                if (!still.src) still.src = film.poster;
                const from = film.readyState > 1 && film.currentTime > 0 ? film : still;
                // Every picture goes over the one before, so the light flows from one colour to the other
                smallPen.globalAlpha = 0.22;
                if (from === film || (still.complete && still.naturalWidth))
                    smallPen.drawImage(from, 0, 0, 32, 48);
                const { width, height } = wall;
                wallPen.globalCompositeOperation = 'copy';
                wallPen.imageSmoothingQuality = 'high';
                fewPen.drawImage(small, 0, 0, 4, 6);
                morePen.drawImage(few, 0, 0, 16, 24);
                wallPen.drawImage(more, 0, 0, width, height);
                wallPen.globalCompositeOperation = 'destination-in';
                const fade = wallPen.createRadialGradient(0, 0, 0, 0, 0, 1);
                // Towards the edge ever less, without a place where it stops
                for (let i = 0; i <= 10; i++)
                    fade.addColorStop(
                        i / 10,
                        `rgb(0 0 0 / ${((1 - (i / 10) ** 2) ** 2.4).toFixed(3)})`
                    );
                wallPen.save();
                wallPen.translate(width / 2, height / 2);
                wallPen.scale(width / 2, height / 2);
                wallPen.fillStyle = fade;
                wallPen.fillRect(-1, -1, 2, 2);
                wallPen.restore();
                warm = isMoving ? 24 : warm - 1;
            }
            // It may rest when nothing changes any more
            lighting =
                isAliveSeen && !document.hidden && warm > 0 ? requestAnimationFrame(step) : 0;
        };
        let warm = 24;
        lighting = requestAnimationFrame(step);
    }

    function choose(to) {
        isChosen = true;
        go(to);
    }
    alive.addEventListener('click', ({ target }) => {
        const { is, step } = target.closest('button')?.dataset || {};
        if (step) return choose(front + Number(step));
        if (!is) return;
        wantsLiving = is === 'living';
        isChosen = true;
        clearTimeout(timer);
        hasHung = true;
        // Who asks for it here gets it, also when the clips are stopped
        if (wantsLiving && isStill) {
            isStill = false;
            return tell();
        }
        showAlive();
    });
    alive.addEventListener('keydown', event => {
        const way = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
        if (!way) return;
        event.preventDefault();
        choose(front + way);
    });

    // Pushed along with a finger or the mouse, or a click on one that hangs further back
    const rowOfPosters = alive.querySelector('.alive-row');
    rowOfPosters.addEventListener('pointerdown', event => {
        if (event.button) return;
        drag = { x: event.clientX, at, last: event.clientX, when: event.timeStamp, far: 0 };
        drag.on = posters.indexOf(event.target.closest('li'));
        speed = 0;
    });
    window.addEventListener('pointermove', event => {
        if (!drag) return;
        const wide = posters[0].offsetWidth * 0.85;
        drag.far = Math.max(drag.far, Math.abs(event.clientX - drag.x));
        if (drag.far < 6) return;
        alive.classList.add('is-pushed');
        const passed = Math.max(1, event.timeStamp - drag.when) / 1000;
        speed = speed * 0.6 - ((event.clientX - drag.last) / wide / passed) * 0.4;
        drag.last = event.clientX;
        drag.when = event.timeStamp;
        at = drag.at - (event.clientX - drag.x) / wide;
        move();
    });
    for (const name of ['pointerup', 'pointercancel'])
        window.addEventListener(name, () => {
            if (!drag) return;
            const { far, on } = drag;
            drag = null;
            alive.classList.remove('is-pushed');
            if (far < 6) {
                const off = Math.round(around(on - front + 1.5) - 1.5);
                if (on >= 0 && off && name === 'pointerup') choose(front + off);
                return;
            }
            speed = clamp(speed, -6, 6);
            // A quick push is one poster further, and who pulls on gets more
            const most = Math.abs(at - front) > 1.3 ? 2 : 1;
            choose(clamp(Math.round(at + speed * 0.16), front - most, front + most));
        });

    listeners.push(() => {
        if (!isStill) plan(hasHung ? 0 : HANGS);
        showAlive();
        move();
    });
    isHigh.addEventListener('change', place);
    document.addEventListener('visibilitychange', showAlive);
    new IntersectionObserver(([one]) => {
        if (one.isIntersecting === isAliveSeen) return;
        isAliveSeen = one.isIntersecting;
        showAlive();
    }).observe(alive);
    place();
    plan();
}

/* ---- The walk ---- */

const section = document.querySelector('.walk');
const stage = section.querySelector('.stage');
const beats = all('.beat', section).map(el => ({ el, from: +el.dataset.from, to: +el.dataset.to }));
const pointer = [0, 0];
const eased = [0, 0];
window.addEventListener('pointermove', event => {
    if (event.pointerType !== 'mouse') return;
    pointer[0] = (event.clientX / window.innerWidth) * 2 - 1;
    pointer[1] = (event.clientY / window.innerHeight) * 2 - 1;
});

function startWalk() {
    // The page itself decides, before its first picture
    if (!section.classList.contains('is-on')) return;
    const canvas = section.querySelector('canvas');
    let walk = null;
    const open = async () => {
        // The words and the picture come first
        await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve)));
        const made = new Walk(canvas);
        await made.load(Infinity);
        // It goes on from the picture that is there: every screen is on already
        made.awake();
        walk = made;
    };
    open().catch(error => {
        // Everything can also be seen without it
        console.info('No walk:', error.message);
        section.classList.remove('is-on');
        watchClips();
    });
    let at = null;
    let clock = 0;
    let before = performance.now();
    const step = now => {
        if (!section.classList.contains('is-on')) return;
        requestAnimationFrame(step);
        const passed = Math.min(0.1, (now - before) / 1000);
        before = now;
        const { top, height } = section.getBoundingClientRect();
        // Not in sight: above it hangs the living poster
        if (top + height < 0 || top > window.innerHeight * 1.1) return walk?.rest();
        if (walk && !isStill) clock += passed;
        const want = clamp(-top / (height - window.innerHeight));
        at =
            at === null || Math.abs(want - at) > 0.4
                ? want
                : at + (want - at) * (1 - Math.exp(-passed * 7));
        for (const i of [0, 1]) eased[i] += (pointer[i] - eased[i]) * (1 - Math.exp(-passed * 4));
        if (walk) {
            walk.pointer = eased;
            walk.draw(at, clock, !isStill);
            canvas.classList.add('is-there');
        }
        for (const { el, from, to } of beats) {
            const middle = (from + to) / 2;
            const seen = clamp(Math.min(at - from, to - at) / 0.022);
            el.style.setProperty('--in', (seen * seen * (3 - 2 * seen)).toFixed(3));
            el.style.setProperty('--way', at < middle ? 1 : -0.6);
            el.classList.toggle('is-in', seen > 0);
        }
        const fan = beats.find(({ el }) => el.matches('.tickets'));
        stage.style.setProperty('--x', eased[0].toFixed(3));
        stage.style.setProperty('--y', eased[1].toFixed(3));
        stage.style.setProperty('--turn', ((at - (fan.from + fan.to) / 2) * 6).toFixed(3));
        stage.style.setProperty('--shade', clamp((0.9 - at) / 0.03).toFixed(2));
    };
    requestAnimationFrame(step);
}

/* ---- Clips play while they can be seen ---- */

const seen = new Set();
const play = () => {
    for (const film of all('main video:not(.alive video)')) {
        if (film.closest('.looks')) continue;
        if (!isStill && seen.has(film)) film.play().catch(() => {});
        else film.pause();
    }
};
const watch = new window.IntersectionObserver(
    entries => {
        for (const { target, isIntersecting } of entries)
            if (isIntersecting) seen.add(target);
            else seen.delete(target);
        play();
    },
    { rootMargin: '10% 0px' }
);
function watchClips() {
    seen.clear();
    watch.disconnect();
    for (const film of all('main video:not(.looks video, .alive video)')) watch.observe(film);
}
listeners.push(play);

/* ---- One act slides over the other ---- */

const acts = all('.act');
const price = document.querySelector('.price .ticket');
function slide() {
    const high = window.innerHeight;
    for (const [i, act] of acts.entries()) {
        const next = acts[i + 1];
        if (next)
            act.style.setProperty(
                '--gone',
                clamp(1 - next.getBoundingClientRect().top / high).toFixed(3)
            );
    }
    // The gold catches the light while the ticket passes
    const { top, height } = price.getBoundingClientRect();
    price.style.setProperty('--shine', clamp((top + height) / (high + height)).toFixed(3));
}
window.addEventListener('scroll', slide, { passive: true });
window.addEventListener('resize', slide);

/* ---- The looks ---- */

const list = document.querySelector('.looks ul');
const looks = all('li', list);
const glows = all('.glow i');
let middle = -1;
let isNear = false;
let lastTouch = -1e9;

function turn() {
    const centre = list.scrollLeft + list.clientWidth / 2;
    const wide = looks[0].offsetWidth;
    let best = 0;
    for (const [i, look] of looks.entries()) {
        const off = (look.offsetLeft + wide / 2 - centre) / wide;
        const far = Math.abs(off);
        look.style.setProperty('--far', clamp(far).toFixed(3));
        if (far < Math.abs((looks[best].offsetLeft + wide / 2 - centre) / wide)) best = i;
    }
    if (best === middle) return;
    middle = best;
    const [now, other] = glows[0].classList.contains('is-on') ? [glows[1], glows[0]] : glows;
    now.style.backgroundImage = `url(${looks[best].dataset.glow || looks[best].querySelector('video').getAttribute('poster')})`;
    now.classList.add('is-on');
    other.classList.remove('is-on');
    playLooks();
}
function playLooks() {
    for (const [i, look] of looks.entries()) {
        const film = look.querySelector('video');
        if (!isStill && isNear && Math.abs(i - middle) < 2) film.play().catch(() => {});
        else film.pause();
    }
}
const show = i =>
    list.scrollTo({
        left: looks[i].offsetLeft + looks[i].offsetWidth / 2 - list.clientWidth / 2,
        behavior: isStill ? 'instant' : 'smooth',
    });
const go = step => show((middle + step + looks.length) % looks.length);
list.addEventListener('scroll', turn, { passive: true });
window.addEventListener('resize', turn);
for (const [i, look] of looks.entries()) look.addEventListener('click', () => show(i));
for (const one of all('.turn button')) one.addEventListener('click', () => go(+one.dataset.step));
for (const kind of ['pointerdown', 'wheel', 'keydown', 'touchstart'])
    document
        .querySelector('.looks')
        .addEventListener(kind, () => (lastTouch = performance.now()), { passive: true });
list.addEventListener('keydown', event => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!step) return;
    event.preventDefault();
    go(step);
});
new window.IntersectionObserver(
    ([{ isIntersecting }]) => {
        isNear = isIntersecting;
        playLooks();
    },
    { threshold: 0.2 }
).observe(list);
listeners.push(playLooks);
// It turns by itself, until somebody takes over
setInterval(() => {
    if (isNear && !isStill && performance.now() - lastTouch > 15000) go(1);
}, 4200);

/* ---- A whole film night ---- */

const night = document.querySelector('.night');
const film = night.querySelector('video');
document.querySelector('.watch').addEventListener('click', () => {
    night.showModal();
    film.currentTime = 0;
    film.play().catch(() => {});
});
night.querySelector('button').addEventListener('click', () => night.close());
night.addEventListener('click', event => event.target === night && night.close());
night.addEventListener('close', () => film.pause());
film.addEventListener('ended', () => night.close());

list.scrollLeft = looks[2].offsetLeft + looks[2].offsetWidth / 2 - list.clientWidth / 2;
turn();
slide();
watchClips();
tell();
startWalk();
