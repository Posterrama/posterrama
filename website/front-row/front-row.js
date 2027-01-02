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

/* ---- The living poster: it hangs still, and then it is not ---- */

const alive = document.querySelector('.alive-poster');
const livingFilm = alive.querySelector('video');
let wantsLiving = !isStill;
let isAliveSeen = false;
let hasHung = false; // An ordinary poster first, for as long as it takes to see that
function showAlive() {
    const is = wantsLiving && hasHung && !isStill;
    alive.classList.toggle('is-still', !is);
    for (const one of all('.alive-switch button', alive))
        one.setAttribute('aria-pressed', String((one.dataset.is === 'living') === is));
    if (is && isAliveSeen && !document.hidden) livingFilm.play().catch(() => {});
    else livingFilm.pause();
    // The first picture of the film is the poster itself
    if (!is) livingFilm.currentTime = 0;
}
alive.addEventListener('click', ({ target }) => {
    const { is } = target.closest('button')?.dataset || {};
    if (!is) return;
    wantsLiving = is === 'living';
    hasHung = true;
    // Who asks for it here gets it, also when the clips are stopped
    if (wantsLiving && isStill) {
        isStill = false;
        return tell();
    }
    showAlive();
});
listeners.push(showAlive);
document.addEventListener('visibilitychange', showAlive);
new IntersectionObserver(([one]) => {
    if (one.isIntersecting === isAliveSeen) return;
    isAliveSeen = one.isIntersecting;
    if (isAliveSeen) showAlive();
    else livingFilm.pause();
}).observe(livingFilm);
setTimeout(() => {
    hasHung = true;
    showAlive();
}, 1900);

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
