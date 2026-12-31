// The menu opens and closes without this too. Here it also goes up again as calmly as it came down.
const menu = /** @type {HTMLElement} */ (document.getElementById('menu'));
const isOpen = () => menu.matches(':popover-open');

function close() {
    if (!isOpen() || menu.classList.contains('leaves')) return;
    const done = () => {
        clearTimeout(late);
        menu.classList.remove('leaves');
        if (isOpen()) menu.hidePopover();
    };
    // Also when the browser does not move it at all
    const late = setTimeout(done, 900);
    menu.classList.add('leaves', 'was-open');
    if (!menu.getAnimations().some(one => one.playState === 'running')) return done();
    menu.addEventListener('animationend', function ended(event) {
        if (event.target !== menu) return;
        menu.removeEventListener('animationend', ended);
        done();
    });
}

menu.querySelector('.menu-close')?.addEventListener('click', event => {
    event.preventDefault();
    close();
});
window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !isOpen()) return;
    event.preventDefault();
    close();
});
// A place on this page was chosen: go there, below the menu that leaves
menu.addEventListener('click', event => {
    if (/** @type {Element} */ (event.target).closest('a')) close();
});
