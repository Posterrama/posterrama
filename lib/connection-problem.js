/**
 * Why a media server cannot be used, in plain words. The words for the fields (address, port,
 * token) are those of the admin pages, so people know where to look.
 */

const REFUSED = ['ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'EHOSTDOWN', 'EPIPE'];
const SLOW = ['ETIMEDOUT', 'ECONNABORTED', 'ESOCKETTIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT'];

/** The code of the network, also when a library hides it in a cause or only in the text */
function codeOf(error) {
    for (let one = error, depth = 0; one && depth < 5; one = one.cause, depth++)
        if (typeof one.code === 'string') return one.code;
    return /\b(E[A-Z_]{4,}|[A-Z_]*CERT[A-Z_]*)\b/.exec(String(error?.message || ''))?.[1] || '';
}

/** The answer of the server, such as 401 */
function statusOf(error) {
    const said = String(error?.message || '');
    return (
        Number(
            error?.response?.status ||
                error?.status ||
                error?.statusCode ||
                /(?:status(?: code)? |^|: )([45]\d\d)\b/.exec(said)?.[1]
        ) || 0
    );
}

/**
 * @param {any} error
 * @param {Object} about
 * @param {string} about.name - 'Plex', 'Jellyfin' or 'RomM'
 * @param {string} [about.secret] - What the admin page calls the secret, such as 'token'
 * @param {string} [about.address] - What was typed as the address
 * @param {number|string} [about.port]
 * @param {boolean} [about.canTrust] - The page has the switch “Accept its own certificate”
 * @returns {string}
 */
function connectionProblem(error, { name, secret, address, port, canTrust }) {
    const said = String(error?.message || '');
    const code = codeOf(error);
    const status = statusOf(error);
    const where = [address, port].filter(Boolean).join(':') || 'this address';

    if (error?.isCloudflare || said.includes('Cloudflare'))
        return `Cloudflare answers instead of ${name}. Check whether your Cloudflare Tunnel works.`;
    if (code === 'EJELLYFIN_UNAUTHORIZED' || status === 401 || status === 403)
        return `${name} does not accept the ${secret}. Is it right, and still valid?`;
    if (code === 'EJELLYFIN_NOT_FOUND' || status === 404)
        return `Something answers at ${where}, but it is not ${name}. Does ${name} have its own folder, such as /${name.toLowerCase()}? Then put that behind the address.`;
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN')
        return `The address ${address ? `“${address}” ` : ''}does not exist. Is it spelled right?`;
    if (code === 'ERR_INVALID_URL' || /invalid url|did not match the expected/i.test(said))
        return `${address ? `“${address}”` : 'This'} is not an address. Type for example 192.168.1.10`;
    if (
        code === 'EJELLYFIN_CERT' ||
        code.includes('CERT') ||
        code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
        /certificate|self[- ]signed|unable to verify/i.test(said)
    )
        return `The certificate of ${name} is not trusted.${canTrust ? ' If you made it yourself, turn on “Accept its own certificate”.' : ''}`;
    if (code === 'EPROTO' || /wrong version number|ssl/i.test(said))
        return `${name} does not use https on port ${port}. Is the port right?`;
    if (SLOW.includes(code) || /time(?:d )?-?out/i.test(said))
        return `${name} takes too long to answer at ${where}. Is it on, and does a firewall stop it?`;
    if (REFUSED.includes(code) || /fetch failed|socket hang up/i.test(said))
        return `Nothing answers at ${where}. Are the address and the port right, and is ${name} running?`;
    if (status >= 500)
        return `${name} has a problem of its own (error ${status}). Try again later.`;
    const check = ['the address', port && 'the port', secret && `the ${secret}`].filter(Boolean);
    return `${name} could not be reached. Check ${check.join(', ').replace(/, ([^,]*)$/, ' and $1')}.`;
}

module.exports = { connectionProblem };
