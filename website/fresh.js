// A phone shows a page that was open before as it was then. So every page asks which version the website
// has now, and loads itself again when that is another one. scripts/build-website.js puts this in the pages.
(() => {
    const { version } = document.currentScript.dataset;
    // Here somebody makes something, and loading again would throw it away: only ask at the start
    const isWork = /^\/(poster|demo)\//.test(location.pathname);
    let asked = 0;

    async function look() {
        if (document.hidden || document.querySelector('dialog[open]')) return;
        if (Date.now() - asked < 5000) return;
        asked = Date.now();
        try {
            const answer = await fetch('/version.json', { cache: 'no-store' });
            const { version: now } = await answer.json();
            // Once for each version, so a page that is late somewhere does not go on loading
            if (!now || now === version || sessionStorage.getItem('fresh') === now) return;
            sessionStorage.setItem('fresh', now);
            location.reload();
        } catch {
            // No connection: the page stays as it is
        }
    }

    look();
    if (isWork) return;
    window.addEventListener('pageshow', ({ persisted }) => persisted && look());
    document.addEventListener('visibilitychange', look);
})();
