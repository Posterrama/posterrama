/**
 * The admin interface in jsdom: its modules, and a server that answers what a test wants.
 */
const { JSDOM } = require('jsdom');

const NAMES = [
    'window',
    'document',
    'location',
    'history',
    'localStorage',
    'Node',
    'Event',
    'FormData',
    'Blob',
    'getComputedStyle',
];
const before = {};

/** Makes an empty admin page the world of the test. Returns load(name) for its modules. */
function openAdmin() {
    const { window } = new JSDOM('<!DOCTYPE html><body><main id="main"></main></body>', {
        url: 'http://localhost/admin',
        pretendToBeVisual: true,
    });
    window.matchMedia = () => ({ matches: false, addEventListener() {} });
    window.scrollTo = () => {};
    window.HTMLElement.prototype.scrollIntoView = () => {};
    // jsdom has no popovers
    const { matches } = window.Element.prototype;
    window.Element.prototype.matches = function (what) {
        return what === ':popover-open' ? !!this.isOpen : matches.call(this, what);
    };
    const turn = open =>
        function () {
            this.isOpen = open;
            const event = new window.Event('toggle');
            event.newState = open ? 'open' : 'closed';
            this.dispatchEvent(event);
        };
    window.HTMLElement.prototype.showPopover = turn(true);
    window.HTMLElement.prototype.hidePopover = turn(false);
    // jsdom has no modal dialogs
    window.HTMLDialogElement.prototype.showModal = function () {
        this.setAttribute('open', '');
    };
    window.HTMLDialogElement.prototype.close = function () {
        this.removeAttribute('open');
        this.dispatchEvent(new window.Event('close'));
    };
    for (const name of NAMES) {
        before[name] = global[name];
        if (window[name]) global[name] = window[name];
    }
    // Names of settings are plain, so escaping them changes nothing
    window.CSS = global.CSS = { escape: text => text };
    global.window = window;
    return name => require(`../public/admin-ui/${name}.js`);
}

function closeAdmin() {
    for (const name of NAMES) {
        if (before[name] === undefined) delete global[name];
        else global[name] = before[name];
    }
    delete global.fetch;
}

/**
 * What the server answers, by the start of the address. An answer is { status, body } or a
 * function of what was sent that returns the body. Returns the requests: [method, url, body].
 */
function serve(answers) {
    const asked = [];
    const starts = Object.keys(answers).sort((a, b) => b.length - a.length);
    global.fetch = async (url, { method = 'GET', body } = {}) => {
        const sent = typeof body === 'string' ? JSON.parse(body) : body;
        asked.push([method, String(url), sent]);
        const answer = answers[starts.find(start => String(url).startsWith(start))];
        const { status = 200, body: said = {} } =
            typeof answer === 'function'
                ? { body: await answer(sent, method) }
                : answer || { status: 404 };
        return { ok: status < 400, status, text: async () => JSON.stringify(said) };
    };
    return asked;
}

const flush = (ms = 15) => new Promise(resolve => setTimeout(resolve, ms));

module.exports = { openAdmin, closeAdmin, serve, flush };
