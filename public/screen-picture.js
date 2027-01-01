// What this screen shows right now, for the page Screens of the admin: a copy of the page as it stands
// at this moment, without its scripts. A browser cannot take a picture of itself, so the admin draws the
// page again from this copy. Only made when somebody looks.

const LONGEST = 720; // Of a copy of a canvas or a video, in pixels
const WAIT = 600;
/* Letters that a script added: the page does not tell where those came from */
const LETTERS = {
    'Front Row': '/fonts/league-gothic.woff2',
    'Front Row cards': '/fonts/archivo.woff2',
};

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const nextFrame = () =>
    Promise.race([new Promise(resolve => requestAnimationFrame(resolve)), pause(WAIT)]);

/**
 * What is drawn by hand has no text to copy: a small picture of it, or nothing when that may not.
 * A browser throws away what the graphics chip drew. A canvas that draws only while it moves gives
 * it once more with `asItStands`.
 */
function copyOf(node) {
    const { width, height } = node.getBoundingClientRect();
    const [from, high] = [node.videoWidth || node.width, node.videoHeight || node.height];
    if (!width || !height || !from || !high) return null;
    const scale = Math.min(1, LONGEST / Math.max(from, high));
    const paper = document.createElement('canvas');
    paper.width = Math.max(1, Math.round(from * scale));
    paper.height = Math.max(1, Math.round(high * scale));
    try {
        paper
            .getContext('2d')
            .drawImage(node.asItStands?.() || node, 0, 0, paper.width, paper.height);
    } catch (_) {
        return null;
    }
    return paper;
}

const asText = paper =>
    new Promise(resolve => {
        const none = () => resolve('');
        try {
            paper.toBlob(
                blob => {
                    if (!blob) return none();
                    const reader = new FileReader();
                    reader.onload = () => resolve(reader.result);
                    reader.onerror = none;
                    reader.readAsDataURL(blob);
                },
                'image/webp',
                0.8
            );
        } catch (_) {
            none(); // A video of another site
        }
    });

/**
 * Everything that moves by itself, and how far it is. The admin lets it move on from there, so that
 * this screen has to send a picture only now and then.
 */
function moving() {
    const all = [];
    for (const one of document.getAnimations?.() || []) {
        const { effect, currentTime, playbackRate, playState } = one;
        if (!effect?.target || typeof currentTime !== 'number') continue;
        const timing = effect.getTiming();
        all.push({
            target: effect.target,
            pseudo: effect.pseudoElement || null,
            steps: effect.getKeyframes().map(({ computedOffset: _, ...step }) => step),
            // JSON has no word for endless
            timing: {
                ...timing,
                iterations: Number.isFinite(timing.iterations) ? timing.iterations : -1,
            },
            at: Math.round(currentTime),
            rate: playbackRate,
            stands: playState === 'paused',
        });
    }
    return all;
}

/** A trailer that the admin can play as well, from where it is now */
function filmOf(node) {
    if (node.localName === 'video') {
        const { origin, pathname, search } = new URL(
            node.currentSrc || node.src || '/',
            location.href
        );
        if (origin !== location.origin || pathname === '/' || node.readyState < 2) return null;
        return {
            src: pathname + search,
            at: node.currentTime,
            stands: node.paused,
            loop: node.loop,
        };
    }
    const id = youtubeOf(node);
    if (!id) return null;
    const player = window.YT?.get?.(node.id);
    const { left, top, width, height } = node.getBoundingClientRect();
    let opacity = 1;
    for (let one = node; one; one = one.parentElement) opacity *= getComputedStyle(one).opacity;
    return {
        youtube: id,
        at: player?.getCurrentTime?.() || 0,
        stands: player?.getPlayerState?.() === 2,
        place: [left, top, width, height].map(Math.round),
        isSeen: opacity > 0.5,
    };
}

/* What a box needs to lie where the video or the trailer lay */
const PLACE = [
    'position',
    'top',
    'right',
    'bottom',
    'left',
    'margin',
    'opacity',
    'transform',
    'transform-origin',
    'z-index',
    'border-radius',
    'filter',
    'grid-area',
    'flex',
    'visibility',
];

/**
 * A frame without scripts draws no canvas, and puts buttons on a video: there it is a box of the same
 * size with a picture in it
 */
function asBox(node, twin) {
    const style = getComputedStyle(node);
    const fit = style.objectFit;
    const now = {
        display: style.display === 'inline' ? 'inline-block' : style.display,
        width: style.width,
        height: style.height,
        'background-size': fit === 'cover' || fit === 'contain' ? fit : '100% 100%',
        'background-position': style.objectPosition,
        'background-repeat': 'no-repeat',
    };
    for (const [name, value] of Object.entries(now))
        twin.style.setProperty(name, value, 'important');
    if (node.localName === 'canvas') return twin;
    const box = document.createElement('div');
    box.className = twin.className;
    box.style.cssText = twin.style.cssText;
    for (const name of PLACE)
        box.style.setProperty(name, style.getPropertyValue(name), 'important');
    twin.replaceWith(box);
    return box;
}

/** The trailer of another site cannot be copied: its own still picture stands for it */
const youtubeOf = ({ src }) =>
    /youtube(?:-nocookie)?\.com\/embed\/([\w-]{6,20})/.exec(src || '')?.[1] || '';

/** Quarters that the page itself is turned, for a screen that hangs upside down */
function turnOfPage() {
    const { transform } = getComputedStyle(document.body);
    const [, a, b] = /^matrix\(([^,]+), ([^,]+)/.exec(transform) || [];
    return a === undefined ? 0 : (Math.round(Math.atan2(+b, +a) / (Math.PI / 2)) + 4) % 4;
}

export async function take() {
    // At the end of a frame: what WebGL draws is gone right after it
    await nextFrame();
    await pause(0);
    await nextFrame();

    const real = document.documentElement;
    const began = performance.now();
    const moves = moving();
    const films = [];
    const copy = real.cloneNode(true);
    const [here, there] = [real, copy].map(root => [...root.querySelectorAll('*')]);
    const papers = [];
    const numbers = new Map(moves.map(({ target }, i) => [target, i]));
    here.forEach((node, i) => {
        let twin = there[i];
        const name = node.localName;
        const isBlob = name === 'img' && /^blob:/.test(node.currentSrc || node.src);
        if (name === 'canvas' || name === 'video' || isBlob) {
            const paper = copyOf(node);
            const film = name === 'video' && filmOf(node);
            if (film) twin.setAttribute('data-film', String(films.push(film) - 1));
            else if (!isBlob) twin = asBox(node, twin);
            if (paper) twin.setAttribute('data-paint', String(papers.push(paper) - 1));
            if (film && paper) film.paint = papers.length - 1;
            for (const old of ['src', 'srcset', 'autoplay', 'poster']) twin.removeAttribute(old);
        }
        if (name === 'img') twin.removeAttribute('loading');
        const id = name === 'iframe' && youtubeOf(node);
        if (id) {
            films.push(filmOf(node));
            twin = asBox(node, twin);
            twin.style.setProperty(
                'background',
                `#000 url("https://i.ytimg.com/vi/${id}/hqdefault.jpg") center / cover no-repeat`,
                'important'
            );
        }
        if (numbers.has(node)) twin.setAttribute('data-move', String(numbers.get(node)));
        // Rules that a script added are not in the text
        if (name === 'style' && node.sheet && !node.textContent.trim())
            twin.textContent = [...node.sheet.cssRules].map(rule => rule.cssText).join('\n');
    });
    for (const node of copy.querySelectorAll(
        'script, noscript, template, meta, base, link:not([rel="stylesheet"])'
    ))
        node.remove();
    for (const node of copy.querySelectorAll('iframe')) node.removeAttribute('src');
    const letters = [...(document.fonts || [])]
        .map(({ family }) => family.replace(/["']/g, ''))
        .filter((family, i, all) => LETTERS[family] && all.indexOf(family) === i)
        .map(
            family =>
                `@font-face{font-family:'${family}';src:url('${LETTERS[family]}');font-weight:100 900}`
        );
    if (letters.length) {
        const style = document.createElement('style');
        style.textContent = letters.join('');
        copy.querySelector('head').append(style);
    }
    const worked = Math.round(performance.now() - began);
    const paint = await Promise.all(papers.map(asText));
    return {
        w: window.innerWidth,
        h: window.innerHeight,
        turn: turnOfPage(),
        // The admin can have another address for the same Posterrama
        html: copy.outerHTML.split(`${location.origin}/`).join('/'),
        paint,
        moves: moves.map(({ target, ...one }) => ({ node: numbers.get(target), ...one })),
        films,
        worked,
    };
}

export async function send({ deviceId, deviceSecret }) {
    const picture = await take();
    await fetch('/api/devices/picture', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId, deviceSecret, picture }),
    });
}
