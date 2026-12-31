// The menu closes when a place on this page is chosen. All the rest is done by the browser.
const menu = /** @type {HTMLElement} */ (document.getElementById('menu'));
menu.addEventListener('click', event => {
    if (/** @type {Element} */ (event.target).closest('a') && menu.matches(':popover-open'))
        menu.hidePopover();
});
