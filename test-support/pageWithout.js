const { JSDOM } = require('jsdom');

/**
 * A page as text without some of its elements, so that a test can add its scripts itself
 * @param {string} html
 * @param {string} selector - What to leave out
 * @param {(element: any) => boolean} [when] - Only the ones for which this is true
 * @returns {string}
 */
module.exports = function pageWithout(html, selector, when = () => true) {
    const page = new JSDOM(html);
    page.window.document.querySelectorAll(selector).forEach(element => {
        if (when(element)) element.remove();
    });
    const text = page.serialize();
    page.window.close();
    return text;
};
