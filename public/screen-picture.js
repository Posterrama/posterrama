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

const kebab = name => name.replace(/[A-Z]/g, one => `-${one.toLowerCase()}`);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const nextFrame = () =>
    Promise.race([new Promise(resolve => requestAnimationFrame(resolve)), pause(WAIT)]);

/** What is drawn by hand has no text to copy: a small picture of it, or nothing when that may not */
function copyOf(node) {
    const { width, height } = node.getBoundingClientRect();
    const [from, high] = [node.videoWidth || node.width, node.videoHeight || node.height];
    if (!width || !height || !from || !high) return null;
    const scale = Math.min(1, LONGEST / Math.max(from, high));
    const paper = document.createElement('canvas');
    paper.width = Math.max(1, Math.round(from * scale));
    paper.height = Math.max(1, Math.round(high * scale));
    try {
        paper.getContext('2d').drawImage(node, 0, 0, paper.width, paper.height);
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

/** Where everything that moves is at this moment */
function moving() {
    const places = new Map();
    for (const one of document.getAnimations?.() || []) {
        const { effect } = one;
        const { target } = effect || {};
        if (!target || effect.pseudoElement) continue;
        const style = getComputedStyle(target);
        const now = places.get(target) || {};
        for (const step of effect.getKeyframes())
            for (const name of Object.keys(step))
                if (!['offset', 'computedOffset', 'easing', 'composite'].includes(name)) {
                    const property = name === 'cssFloat' ? 'float' : kebab(name);
                    now[property] = style.getPropertyValue(property);
                }
        places.set(target, now);
    }
    return places;
}

/** A frame without scripts draws no canvas: there it is a box of the same size with a picture in it */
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
}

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
    const places = moving();
    const copy = real.cloneNode(true);
    const [here, there] = [real, copy].map(root => [...root.querySelectorAll('*')]);
    const papers = [];
    here.forEach((node, i) => {
        const twin = there[i];
        const name = node.localName;
        const isBlob = name === 'img' && /^blob:/.test(node.currentSrc || node.src);
        if (name === 'canvas' || name === 'video' || isBlob) {
            const paper = copyOf(node);
            if (paper) twin.setAttribute('data-paint', String(papers.push(paper) - 1));
            for (const old of ['src', 'srcset', 'autoplay', 'poster']) twin.removeAttribute(old);
            if (name === 'video') twin.replaceChildren();
            if (name === 'canvas') asBox(node, twin);
        }
        if (name === 'img') twin.removeAttribute('loading');
        // Rules that a script added are not in the text
        if (name === 'style' && node.sheet && !node.textContent.trim())
            twin.textContent = [...node.sheet.cssRules].map(rule => rule.cssText).join('\n');
        for (const [property, value] of Object.entries(places.get(node) || {}))
            twin.style.setProperty(property, value, 'important');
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
    const paint = await Promise.all(papers.map(asText));
    return {
        w: window.innerWidth,
        h: window.innerHeight,
        turn: turnOfPage(),
        // The admin can have another address for the same Posterrama
        html: copy.outerHTML.split(`${location.origin}/`).join('/'),
        paint,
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
