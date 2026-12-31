// The pictures of the screens as they really are: a screen sends a copy of its page
// (screen-picture.js), and it is shown here in a frame where no script can run.
import { h } from './ui.js';
import { get } from './api.js';

const EVERY = 2500; // Between two screens; a screen has its work to do
const LATER = 60 * 1000; // For one that gave none, such as an older browser

const isAway = (/** @type {any} */ screen) => !screen?.wsConnected;
/* Moving and changing was done on the screen: here it stands still */
const STILL = '*,*::before,*::after{animation:none!important;transition:none!important}';
const PAGE = '<!doctype html><title>Screen</title>';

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

/** Draws what a script on the screen had drawn */
async function paint(root, pictures) {
    await Promise.all(
        [...root.querySelectorAll('[data-paint]')].map(async node => {
            const data = pictures[Number(node.dataset.paint)];
            if (!data) return;
            if (node.localName === 'img') return void (node.src = data);
            if (node.localName === 'video') return void (node.poster = data);
            const image = new Image();
            image.src = data;
            await image.decode().catch(() => {});
            node.width = image.naturalWidth || 1;
            node.height = image.naturalHeight || 1;
            if (image.naturalWidth) node.getContext('2d').drawImage(image, 0, 0);
        })
    );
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
    const node = h('div', { class: 'pic real' }, frame);
    const ready = loaded(frame);
    let head = '';
    let last = '';
    let now;
    let size = [1, 1];
    const fit = () => {
        const scale = node.clientWidth / size[0];
        if (scale) frame.style.setProperty('--scale', String(scale));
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
        stop: () => watch.disconnect(),
        /** @param {{ w: number, h: number, turn: number, html: string, paint: string[] }} picture */
        async show(picture) {
            now = picture;
            const mark = picture.html + picture.paint.join();
            if (mark === last) return;
            last = mark;
            await ready;
            const there = frame.contentDocument;
            if (!there) return;
            const page = pageOf(picture.html);
            // Its pictures first, or it would come in pieces
            await Promise.all(
                [...page.querySelectorAll('img[src]')].slice(0, 300).map(one => {
                    const image = new Image();
                    image.src = one.getAttribute('src');
                    return Promise.race([image.decode().catch(() => {}), loaded(image)]);
                })
            );
            await paint(page, picture.paint);
            const { w, h: high, turn } = picture;
            size = [w, high];
            frame.style.width = `${w}px`;
            frame.style.height = `${high}px`;
            frame.style.setProperty('--turn', turn === 2 ? '180deg' : '0deg');
            fit();
            const root = there.documentElement;
            for (const { name } of [...root.attributes]) root.removeAttribute(name);
            for (const { name, value } of page.documentElement.attributes)
                root.setAttribute(name, value);
            if (head !== page.head.innerHTML) {
                head = page.head.innerHTML;
                const styles = there.importNode(page.head, true);
                styles.append(Object.assign(there.createElement('style'), { textContent: STILL }));
                const links = [...styles.querySelectorAll('link')].map(loaded);
                there.head.replaceWith(styles);
                await Promise.all(links);
            }
            // A canvas that was drawn on goes along as it is; a copy of it would be empty
            there.body.replaceWith(there.adoptNode(page.body));
        },
    };
    return mirror;
}

/**
 * Asks the screens one after the other for as long as somebody looks.
 * @param {() => any[]} screens - Those that are on now, the chosen one first
 * @param {(screen: any, picture: any) => void} show
 */
export function watchScreens(screens, show) {
    const next = new Map(); // When to ask a screen again
    let stopped = false;
    let timer;
    const step = async () => {
        const now = Date.now();
        const one = document.hidden
            ? null
            : screens()
                  .filter(screen => !isAway(screen) && !(next.get(screen.id) > now))
                  .sort((a, b) => (next.get(a.id) || 0) - (next.get(b.id) || 0))[0];
        if (one) {
            const picture = await get(`/api/devices/${one.id}/picture`).catch(() => null);
            if (stopped) return;
            next.set(one.id, Date.now() + (picture ? EVERY : LATER));
            if (picture) show(one, picture);
        }
        if (!stopped) timer = setTimeout(step, one ? 400 : 1000);
    };
    step();
    return () => {
        stopped = true;
        clearTimeout(timer);
    };
}
