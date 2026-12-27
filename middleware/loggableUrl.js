/**
 * Request URL without the values of credentials, which scrapers and scripts may pass in the query.
 * @param {string} [url]
 * @returns {string}
 */
module.exports = function loggableUrl(url) {
    return String(url || '').replace(
        /([?&][^=&]*(?:api_?key|token|secret|password)[^=&]*=)[^&]*/gi,
        '$1[hidden]'
    );
};
