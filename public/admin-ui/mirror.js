// The pictures of the screens as they really are: a screen sends a copy of its page now and then
// (screen-picture.js), and it is shown here in a frame where no script can run. What moves by itself
// on the screen moves on here, and a trailer plays here as well, so that a slow TV has little to do.
import { h } from './ui.js';
import { get } from './api.js';

const CHOSEN = 4000; // Between two pictures of the screen that is chosen, and of one that is not
const OTHERS = 9000;
const PART_OF_ITS_TIME = 60; // A slow screen is asked so much less that it spends 1/60 of it on this
const MOST = 60 * 1000;
const LATER = [4000, 8000, MOST]; // For one that gave none: it loads again, or cannot do it
const CLOSE = 500; // Milliseconds that a movement may differ before it jumps

/* Movements come from what the screen sends. And no buttons on a trailer. */
const STILL =
    '*,*::before,*::after{animation:none!important;transition:none!important}' +
    'video::-webkit-media-controls{display:none!important}';
const PAGE = '<!doctype html><title>Screen</title>';
const YOUTUBE = 'https://www.youtube-nocookie.com';

const loaded = (/** @type {any} */ node) =>
    new Promise(resolve => {
        node.onload = node.onerror = resolve;
        setTimeout(resolve, 4000);
    });

/** The copy as a page. Nothing in it may run or send something, whoever made it. */
function pageOf(html) {
    const page = new window.DOMParser().parseFromString(html, 'text/html');
    for (const node of page.querySelectorAll(
        'script, noscript, template, meta, base, object, embed, link:not([rel="stylesheet"])'
    ))
        node.remove();
    for (const node of page.querySelectorAll('*'))
        for (const { name } of [...node.attributes])
            if (/^on|^(action|formaction|srcdoc)$/i.test(name)) node.removeAttribute(name);
    for (const node of page.querySelectorAll('iframe')) node.removeAttribute('src');
    return page;
}

/** Hangs up what a script on the screen had drawn */
function paint(root, pictures) {
    for (const node of root.querySelectorAll('[data-paint]')) {
        const data = pictures[Number(node.dataset.paint)];
        if (!data) continue;
        if (node.localName === 'img') node.src = data;
        else if (node.localName === 'video') node.poster = data;
        else node.style.setProperty('background-image', `url("${data}")`, 'important');
    }
}

/** What moves on the screen goes on here from the same moment */
function createMoves() {
    let running = new Map();
    return (body, moves, since) => {
        const before = running;
        running = new Map();
        for (const { node, pseudo, steps, timing, at, rate, stands } of moves) {
            const target = body.querySelector(`[data-move="${Number(node)}"]`);
            if (!target) continue;
            const key = JSON.stringify([node, pseudo, steps, timing, running.size]);
            const old = before.get(key);
            let now = stands ? at : at + (performance.now() - since) * rate;
            // A little earlier or later is the road from there to here: that is no reason to jump
            if (old && !stands && Math.abs(old.currentTime - now) < CLOSE) now = old.currentTime;
            if (old?.effect.target === target) {
                old.currentTime = now;
                running.set(key, old);
                before.delete(key);
                continue;
            }
            try {
                const move = target.animate(steps, {
                    ...timing,
                    iterations: timing.iterations < 0 ? Infinity : timing.iterations,
                    pseudoElement: pseudo || undefined,
                });
                move.playbackRate = rate;
                if (stands) move.pause();
                move.currentTime = now;
                running.set(key, move);
            } catch (_) {
                /* Another kind of browser: that one stands still */
            }
        }
        for (const old of before.values()) old.cancel();
    };
}

/** A trailer of this server, in the page itself. The one that plays goes along to the next picture. */
function playFilms(body, films, before, since) {
    for (const node of body.querySelectorAll('video[data-film]')) {
        const film = films[Number(node.dataset.film)];
        if (!/^\/(?!\/)/.test(film?.src || '')) continue;
        const old = before.find(one => one.getAttribute('src') === film.src);
        const video = old || node;
        if (old && old !== node) {
            for (const { name, value } of node.attributes)
                if (name !== 'poster') old.setAttribute(name, value);
            node.replaceWith(old);
        }
        video.muted = true;
        video.loop = !!film.loop;
        if (!old) video.src = film.src;
        const at = () => film.at + (film.stands ? 0 : (performance.now() - since) / 1000);
        const follow = () => {
            if (Math.abs(video.currentTime - at()) > 1.5) video.currentTime = at();
            if (film.stands) video.pause();
            else video.play().catch(() => {}); // Then its last picture stays
        };
        if (video.readyState) follow();
        else video.onloadedmetadata = follow;
    }
}

/** A trailer of YouTube needs scripts of its own: it lies over the page, at the same place */
function createYouTube(layer) {
    let frame = null;
    let id = '';
    let at = null; // Where it is here, as YouTube tells it
    const say = said =>
        frame?.contentWindow?.postMessage(
            JSON.stringify({ ...said, id: 1, channel: 'widget' }),
            YOUTUBE
        );
    const hear = event => {
        if (!frame || event.source !== frame.contentWindow || event.origin !== YOUTUBE) return;
        try {
            const { info } = JSON.parse(event.data);
            if (Number.isFinite(info?.currentTime)) at = info.currentTime;
        } catch (_) {
            /* Not for us */
        }
    };
    window.addEventListener('message', hear);
    const stop = () => {
        frame?.remove();
        frame = at = null;
        id = '';
    };
    return {
        show(film, turn) {
            if (!film || !/^[\w-]{6,20}$/.test(film.youtube) || !film.isSeen) return stop();
            const [left, top, width, height] = film.place;
            if (film.youtube !== id) {
                stop();
                id = film.youtube;
                const how = new URLSearchParams({
                    autoplay: '1',
                    mute: '1',
                    controls: '0',
                    disablekb: '1',
                    playsinline: '1',
                    rel: '0',
                    iv_load_policy: '3',
                    enablejsapi: '1',
                    origin: location.origin,
                    start: String(Math.max(0, Math.round(film.at + 1))),
                });
                frame = h('iframe', {
                    src: `${YOUTUBE}/embed/${id}?${how}`,
                    allow: 'autoplay',
                    tabindex: '-1',
                    title: 'Trailer',
                });
                frame.addEventListener('load', () => say({ event: 'listening' }));
                layer.append(frame);
            } else if (at !== null && Math.abs(at - film.at) > 2.5)
                say({ event: 'command', func: 'seekTo', args: [film.at + 0.5, true] });
            if (at !== null)
                say({ event: 'command', func: film.stands ? 'pauseVideo' : 'playVideo', args: [] });
            Object.assign(frame.style, {
                left: `${left}px`,
                top: `${top}px`,
                width: `${width}px`,
                height: `${height}px`,
                transform: turn === 2 ? 'rotate(180deg)' : '',
            });
        },
        stop() {
            stop();
            window.removeEventListener('message', hear);
        },
    };
}

/** One screen: a page that is made once, and gets the new picture when all of it is there */
export function createMirror() {
    const frame = h('iframe', {
        class: 'mirror',
        sandbox: 'allow-same-origin',
        tabindex: '-1',
        scrolling: 'no',
        title: 'What this screen shows',
        srcdoc: PAGE,
    });
    const layer = h('div', { class: 'mirror' });
    const node = h('div', { class: 'pic real' }, frame, layer);
    const ready = loaded(frame);
    const move = createMoves();
    const youtube = createYouTube(layer);
    let head = '';
    let last = '';
    let now;
    let size = [1, 1];
    const fit = () => {
        const scale = node.clientWidth / size[0];
        if (scale) node.style.setProperty('--scale', String(scale));
    };
    const watch = new ResizeObserver(fit);
    watch.observe(node);

    // A frame that is hung in another place of the page is empty again
    ready.then(() =>
        frame.addEventListener('load', () => {
            head = last = '';
            if (now) mirror.show(now);
        })
    );

    const mirror = {
        node,
        stop() {
            watch.disconnect();
            youtube.stop();
        },
        /**
         * @param {{ w: number, h: number, turn: number, html: string, paint: string[],
         *     moves?: any[], films?: any[] }} picture
         */
        async show(picture) {
            const since = performance.now();
            now = picture;
            const { w, h: high, turn, moves = [], films = [] } = picture;
            await ready;
            const there = frame.contentDocument;
            if (!there) return;
            // A trailer has another picture every time: that alone is no other page
            const shown = new Set(films.map(film => film.paint));
            const mark = picture.html + picture.paint.filter((_, i) => !shown.has(i)).join();
            if (mark !== last) {
                last = mark;
                const page = pageOf(picture.html);
                // Its pictures first, or it would come in pieces
                await Promise.all(
                    [...page.querySelectorAll('img[src]')].slice(0, 300).map(one => {
                        const image = new Image();
                        image.src = one.getAttribute('src');
                        return Promise.race([image.decode().catch(() => {}), loaded(image)]);
                    })
                );
                paint(page, picture.paint);
                size = [w, high];
                node.style.setProperty('--w', `${w}px`);
                node.style.setProperty('--h', `${high}px`);
                node.classList.toggle('is-turned', turn === 2);
                fit();
                const root = there.documentElement;
                for (const { name } of [...root.attributes]) root.removeAttribute(name);
                for (const { name, value } of page.documentElement.attributes)
                    root.setAttribute(name, value);
                if (head !== page.head.innerHTML) {
                    head = page.head.innerHTML;
                    const styles = there.importNode(page.head, true);
                    styles.append(
                        Object.assign(there.createElement('style'), { textContent: STILL })
                    );
                    const links = [...styles.querySelectorAll('link')].map(loaded);
                    there.head.replaceWith(styles);
                    await Promise.all(links);
                }
                const before = [...there.querySelectorAll('video[data-film]')];
                there.body.replaceWith(there.adoptNode(page.body));
                playFilms(there.body, films, before, since);
            } else {
                paint(there, picture.paint);
                playFilms(there.body, films, [...there.querySelectorAll('video')], since);
            }
            move(there.body, moves, since);
            youtube.show(
                films.find(film => film.youtube),
                turn
            );
        },
    };
    return mirror;
}

/**
 * Asks the screens one after the other for as long as somebody looks.
 * @param {() => any[]} screens - Those that are on now
 * @param {(screen: any, picture: any) => void} show
 * @param {(screen: any) => boolean} isChosen
 */
export function watchScreens(screens, show, isChosen) {
    const next = new Map(); // When to ask a screen again
    const missed = new Map(); // How often it gave none
    let stopped = false;
    let timer;
    const step = async () => {
        const now = Date.now();
        const one = document.hidden
            ? null
            : screens()
                  .filter(screen => screen.wsConnected && !(next.get(screen.id) > now))
                  .sort((a, b) => (next.get(a.id) || 0) - (next.get(b.id) || 0))[0];
        if (one) {
            const picture = await get(`/api/devices/${one.id}/picture`).catch(() => null);
            if (stopped) return;
            const none = picture ? 0 : (missed.get(one.id) || 0) + 1;
            missed.set(one.id, none);
            const usual = Math.max(
                isChosen(one) ? CHOSEN : OTHERS,
                (picture?.worked || 0) * PART_OF_ITS_TIME
            );
            const wait = none ? LATER[Math.min(none, LATER.length) - 1] : usual;
            next.set(one.id, Date.now() + Math.min(MOST, wait));
            if (picture) show(one, picture);
        }
        if (!stopped) timer = setTimeout(step, one ? 250 : 1000);
    };
    step();
    return () => {
        stopped = true;
        clearTimeout(timer);
    };
}
