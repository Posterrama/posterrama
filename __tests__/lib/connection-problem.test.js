const { connectionProblem } = require('../../lib/connection-problem');

const about = { name: 'Plex', secret: 'token', address: 'attic', port: 32400 };
const says = (error, more) => connectionProblem(error, { ...about, ...more });
const fetchError = code =>
    Object.assign(new Error('[GET] "http://attic:32400/": <no response> fetch failed'), {
        cause: Object.assign(new Error('x'), { code }),
    });

describe('why a media server cannot be used', () => {
    test.each([
        [fetchError('ENOTFOUND'), /“attic” does not exist/],
        [fetchError('ECONNREFUSED'), /Nothing answers at attic:32400/],
        [new Error('[GET] "http://attic:32400/": <no response> fetch failed'), /Nothing answers/],
        [new Error('getaddrinfo ENOTFOUND attic'), /does not exist/],
        [new Error('[GET] "http://attic:32400/": 401 Unauthorized'), /does not accept the token/],
        [Object.assign(new Error('x'), { response: { status: 404 } }), /it is not Plex/],
        [new Error('The operation was aborted due to timeout'), /takes too long/],
        [new Error('something odd'), /could not be reached/],
    ])('%s', (error, words) => {
        expect(says(error)).toMatch(words);
        expect(says(error)).not.toMatch(/\[GET\]|fetch failed|hostname|ENOTFOUND|ECONN/i);
    });

    test('names the switch for an own certificate only where there is one', () => {
        const error = Object.assign(new Error('self-signed certificate'), {
            code: 'DEPTH_ZERO_SELF_SIGNED_CERT',
        });
        expect(says(error, { canTrust: true })).toContain('“Accept its own certificate”');
        expect(says(error)).not.toContain('Accept');
    });
});
