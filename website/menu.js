// The menu of a phone closes when a place on this page is chosen, and when there is room again for
// the menu in the bar. All the rest is done by the browser.
const menu = /** @type {HTMLElement} */ (document.getElementById('menu'));
const close = () => menu.matches(':popover-open') && menu.hidePopover();
menu.addEventListener('click', event => {
    if (/** @type {Element} */ (event.target).closest('a')) close();
});
window.matchMedia('(max-width: 1080px)').addEventListener('change', close);
