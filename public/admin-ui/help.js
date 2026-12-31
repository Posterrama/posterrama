// The help, in the admin itself: it also works without internet
import { h, fill, copy, loading } from './ui.js';
import * as pages from '../help/help.js';

// Its addresses are from the page, so that they are right in the online demo too
let known; // The topics, read once

export const topics = async () => {
    if (known) return known;
    const answer = await fetch('help/help.html');
    if (!answer.ok) throw new Error('The help is not there. Is Posterrama complete?');
    return (known = pages.read(await answer.text()));
};

const ways = {
    topic: id => (id ? `#help/${id}` : '#help'),
    admin: path => `#${path}`,
    pictures: 'help/img/',
    // On the computer of Posterrama itself the address is of no use to a TV
    get address() {
        return /^(localhost|127\.|\[::1])/.test(location.hostname)
            ? 'http://your-posterrama-ip:4000'
            : location.origin;
    },
};

const styled = () =>
    new Promise(resolve => {
        if (document.querySelector('link[href="help/help.css"]')) return resolve();
        const link = h('link', { rel: 'stylesheet', href: 'help/help.css' });
        link.onload = link.onerror = () => resolve();
        document.head.append(link);
    });

export async function show(root, app, path) {
    const box = h('div', { class: 'body help-body' }, loading());
    fill(root, box);
    const [all] = await Promise.all([topics(), styled()]);

    function open([id = ''] = []) {
        const html = pages.topicPage(all, id, ways) || pages.startPage(all, ways);
        const page = new window.DOMParser().parseFromString(html, 'text/html').body.firstChild;
        fill(box, document.importNode(page, true));
        pages.bringToLife(box, {
            topics: async () => all,
            ways,
            copy: text => copy(text, 'Copied'),
        });
        app.title('help', all.find(one => one.id === id)?.title);
        window.scrollTo(0, 0);
    }
    open(path);
    return { open };
}
