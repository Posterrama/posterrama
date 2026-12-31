// The help on the website: the search, also for an address with ?find=, and the copy buttons
import { read, bringToLife } from './help.js';

const { up = '' } = document.body.dataset;
let known;
const topics = async () => {
    if (known) return known;
    const answer = await fetch(new URL('help.html', import.meta.url));
    return (known = read(await answer.text()));
};

const input = /** @type {HTMLInputElement | null} */ (document.querySelector('.help-search input'));
const asked = new URLSearchParams(location.search).get('find');
if (input && asked) input.value = asked;

bringToLife(document, {
    topics,
    ways: { topic: id => `${up}${id ? `${id}/` : './'}` },
    copy: async (text, button) => {
        await navigator.clipboard.writeText(text).catch(() => {});
        button.textContent = 'Copied';
        setTimeout(() => (button.textContent = 'Copy'), 1800);
    },
});

// The list at the side begins where somebody is
const here = /** @type {HTMLElement | null} */ (
    document.querySelector('.help-list [aria-current]')
);
const list = here?.closest('.help-list');
if (list && here) list.scrollTop = here.offsetTop - list.clientHeight / 2 + here.offsetHeight / 2;
