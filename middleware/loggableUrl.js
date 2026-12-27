const CREDENTIAL_NAME = /api_?key|token|secret|password/i;

/**
 * Request URL without the values of credentials, which scrapers and scripts may pass in the query.
 * Splits instead of using one large expression: anyone can send a URL that makes such an
 * expression run for seconds.
 * @param {string} [url]
 * @returns {string}
 */
module.exports = function loggableUrl(url) {
    const text = String(url || '');
    const queryStart = text.indexOf('?') + 1;
    if (!queryStart) return text;
    const parameters = text
        .slice(queryStart)
        .split('&')
        .map(parameter => {
            const valueStart = parameter.indexOf('=') + 1;
            return valueStart && CREDENTIAL_NAME.test(parameter.slice(0, valueStart))
                ? `${parameter.slice(0, valueStart)}[hidden]`
                : parameter;
        });
    return text.slice(0, queryStart) + parameters.join('&');
};
