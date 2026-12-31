/**
 * What a display shows until its first poster is there: the sign of Posterrama on a dark screen, with
 * rings that light up one after the other like the light of a projector. Then the rings grow and
 * fade, and the poster comes out of their light. It only fades and grows, which a TV does without a
 * hitch while the page is busy.
 */
const TIMEOUT_MS = 15000;
const LEAVE_MS = 700;

// The sign, from the inside out: radius of the ring, where its line hangs, and its colour
const RINGS = [
    [50, 228, '#f5eee1'],
    [88, 190, '#2f8f8a'],
    [126, 152, '#ffc95c'],
    [164, 114, '#e8432a'],
];

const STYLE = `
#posterrama-loader {
    position: fixed;
    z-index: 10001; /* Above the moving wall */
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    background: #050404;
    pointer-events: none;
    opacity: 1;
    transition: opacity ${LEAVE_MS}ms ease-out;
}
#posterrama-loader:not(.is-active) { opacity: 0; }
#posterrama-loader .pl-sign {
    position: absolute;
    top: 50%;
    left: 50%;
    width: 30vmin;
    height: 30vmin;
    margin: -15vmin 0 0 -15vmin;
    /* Nothing to see when the posters are there at once */
    animation: pl-come 900ms 350ms cubic-bezier(0.2, 0.7, 0.2, 1) both;
}
#posterrama-loader .pl-glow,
#posterrama-loader svg {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    overflow: visible;
}
#posterrama-loader .pl-glow {
    top: -75%;
    left: -75%;
    width: 250%;
    height: 250%;
    background: radial-gradient(closest-side, rgba(255, 201, 92, 0.2), rgba(232, 67, 42, 0.07) 45%, transparent);
    animation: pl-breathe 2400ms ease-in-out infinite;
}
#posterrama-loader .pl-ring {
    transform-origin: 50% 41.4%; /* The middle of the rings */
    transition: transform ${LEAVE_MS}ms cubic-bezier(0.3, 0, 0.3, 1), opacity ${LEAVE_MS}ms ease-out;
}
#posterrama-loader .pl-ring svg {
    animation: pl-light 2400ms ease-in-out infinite;
    will-change: opacity;
}
${RINGS.map(
    (_, i) => `
#posterrama-loader .pl-ring:nth-of-type(${i + 2}) svg { animation-delay: ${i * 220}ms; }
#posterrama-loader:not(.is-active) .pl-ring:nth-of-type(${i + 2}) { transform: scale(${1.6 + i * 0.7}); opacity: 0; }`
).join('')}
#posterrama-loader .pl-ring { position: absolute; top: 0; left: 0; width: 100%; height: 100%; }
#posterrama-loader .pl-label {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
}
@keyframes pl-come {
    from { opacity: 0; transform: scale(0.88); }
}
@keyframes pl-light {
    0%, 100% { opacity: 0.22; }
    35% { opacity: 1; }
}
@keyframes pl-breathe {
    0%, 100% { opacity: 0.35; transform: scale(0.92); }
    50% { opacity: 1; transform: scale(1); }
}
@media (prefers-reduced-motion: reduce) {
    #posterrama-loader * { animation: none !important; transition: none !important; }
}
`;

function getMode() {
    return document.body?.dataset?.mode || null;
}

function makeLoader() {
    const found = document.getElementById('posterrama-loader');
    if (found) return found;
    if (!document.getElementById('posterrama-auto-loader-styles')) {
        const style = document.createElement('style');
        style.id = 'posterrama-auto-loader-styles';
        style.textContent = STYLE;
        document.head.appendChild(style);
    }
    const loader = document.createElement('div');
    loader.id = 'posterrama-loader';
    loader.setAttribute('role', 'status');
    // The middle of the sign is that of its rings with the lines under them
    const rings = RINGS.map(
        ([radius, x, color], i) =>
            `<div class="pl-ring"><svg viewBox="22 0 512 512" fill="none" stroke="${color}" stroke-width="38.6">` +
            `<circle cx="278" cy="212" r="${radius}"/><path d="M${x} 212V512"/>` +
            `${i ? '' : '<circle cx="278" cy="212" r="31.5" fill="#e8432a" stroke="none"/>'}</svg></div>`
    ).join('');
    loader.innerHTML =
        `<div class="pl-sign" aria-hidden="true"><div class="pl-glow"></div>${rings}</div>` +
        '<span class="pl-label">Loading</span>';
    document.body.appendChild(loader);
    return loader;
}

function getCandidateRoots() {
    const roots = [];
    const info = document.getElementById('info-container');
    if (info) roots.push(info);

    const title = document.getElementById('title');
    if (title) roots.push(title);

    const tagline = document.getElementById('tagline');
    if (tagline) roots.push(tagline);

    const poster = document.getElementById('poster');
    if (poster) roots.push(poster);

    // Screensaver/wallart layers
    const layerA = document.getElementById('layer-a');
    const layerB = document.getElementById('layer-b');
    if (layerA) roots.push(layerA);
    if (layerB) roots.push(layerB);

    // unique
    return Array.from(new Set(roots));
}

function getBackgroundImageString(el) {
    if (!el) return '';

    const inline = (el.style && el.style.backgroundImage) || '';
    if (inline && inline !== 'none') return String(inline);

    try {
        const computed = window.getComputedStyle(el).backgroundImage;
        return String(computed || '');
    } catch (_) {
        return '';
    }
}

// The pictures that were asked for, and whether each one has arrived
const pictures = new Map();

function hasArrived(url, onChange) {
    let picture = pictures.get(url);
    if (!picture) {
        picture = document.createElement('img');
        picture.onload = onChange;
        picture.src = url;
        pictures.set(url, picture);
    }
    return isLoaded(picture);
}

const isLoaded = img => img.complete && img.naturalWidth > 0;

function backgroundHasArrived(el, onChange) {
    const bg = getBackgroundImageString(el);
    if (!bg || bg === 'none') return false;

    // Ignore gradients/etc; we only consider a real poster ready if a url(...) is present.
    const re = /url\((['"]?)(.*?)\1\)/g;
    let match;
    // Avoid String.matchAll for better compatibility on kiosk/embedded browsers.
    while ((match = re.exec(bg))) {
        const raw = (match[2] || '').trim();
        if (!raw) continue;
        // Reject empty url("") / url('')
        if (raw === '""' || raw === "''") continue;
        if (hasArrived(raw, onChange)) return true;
    }
    return false;
}

/** Whether there is something to see; `onChange` is called when a picture arrives */
function looksLikeContentIsReady(onChange) {
    const title = document.getElementById('title');
    if (title && title.textContent && title.textContent.trim().length > 0) return true;

    const tagline = document.getElementById('tagline');
    if (tagline && tagline.textContent && tagline.textContent.trim().length > 0) return true;

    // Common poster targets
    const poster = document.getElementById('poster');
    if (backgroundHasArrived(poster, onChange)) return true;

    // A moving poster in Cinema
    if (document.getElementById('poster-video')?.readyState >= 2) return true;

    const posterA = document.getElementById('poster-a');
    const posterB = document.getElementById('poster-b');
    if (backgroundHasArrived(posterA, onChange) || backgroundHasArrived(posterB, onChange))
        return true;

    // Screensaver/wallart background layers
    const layerA = document.getElementById('layer-a');
    const layerB = document.getElementById('layer-b');
    if (backgroundHasArrived(layerA, onChange) || backgroundHasArrived(layerB, onChange))
        return true;

    // Wallart: ready with the first picture on the wall, or with tiles that have no pictures.
    for (const id of ['wallart-grid', 'parallax-perspective-container']) {
        const wall = document.getElementById(id);
        if (!wall || !wall.children.length) continue;
        // A wall that moves as one whole says itself when there is something to see
        const design = wall.querySelector('.wall-design');
        if (design) return design.classList.contains('is-in');
        const images = [...wall.querySelectorAll('img')];
        if (images.length ? images.some(isLoaded) : id === 'wallart-grid') return true;
    }

    // The preview says that nothing fits the settings: nothing is on its way
    if (document.getElementById('wallart-empty')) return true;

    // A message is something to see as well
    const message = document.getElementById('error-message');
    if (message && message.textContent.trim() && !message.classList.contains('is-hidden'))
        return true;

    // Any explicitly-marked readiness
    if (document.documentElement?.classList?.contains('posterrama-ready')) return true;

    return false;
}

export function initAutoLoader({ timeoutMs = TIMEOUT_MS } = {}) {
    const observers = [];
    const timers = [];
    let loader = null;

    const onReady = () => {
        if (!loader) return;
        const leaving = loader;
        loader = null;
        observers.forEach(observer => observer.disconnect());
        timers.forEach(timer => clearInterval(timer));
        window.removeEventListener('posterrama:content-ready', onSaid);
        document.removeEventListener('load', check, true);
        pictures.clear();
        leaving.classList.remove('is-active');
        setTimeout(() => leaving.remove(), LEAVE_MS + 50);
    };
    const check = () => {
        if (loader && looksLikeContentIsReady(check)) onReady();
    };
    // The wall says so when its tiles are there, their pictures can still be on their way
    const onSaid = () => (getMode() === 'wallart' ? check() : onReady());

    const boot = () => {
        if (!['screensaver', 'wallart', 'cinema'].includes(getMode())) return;
        if (looksLikeContentIsReady()) return pictures.clear();
        pictures.clear();
        loader = makeLoader();
        loader.classList.add('is-active');

        document.addEventListener('load', check, true);
        window.addEventListener('posterrama:content-ready', onSaid);
        // Only these places, as watching the whole page costs a lot on a wall that moves
        for (const root of getCandidateRoots()) {
            const observer = new MutationObserver(check);
            observer.observe(root, {
                childList: true,
                characterData: true,
                attributes: true,
                attributeFilter: ['style', 'class', 'src'],
            });
            observers.push(observer);
        }
        // Not black in the end, when a wall says that it is still coming
        const giveUp = () => !document.querySelector('.wall-design:not(.is-in)') && onReady();
        timers.push(setInterval(check, 250), setTimeout(giveUp, timeoutMs));
    };

    if (document.readyState === 'loading')
        document.addEventListener('DOMContentLoaded', boot, { once: true });
    else boot();
}
