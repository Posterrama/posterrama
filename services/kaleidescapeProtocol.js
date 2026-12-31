/**
 * The messages of the Kaleidescape control protocol, as text. Written from the maker's "System
 * Control Protocol Reference Manual", part 101-0005 revision 17. The page numbers are of that manual.
 *
 *     01/3/000:TITLE_NAME:The Paper Lantern\: Return:/54
 *     device / sequence / status : name : fields : / checksum
 */

const ESCAPES = { n: '\n', r: '\r', t: '\t' };
// A message has at most 1024 characters (page 16); one that goes on and on is not from this player
const MAX_WAITING = 16 * 1024;
const MAX_MESSAGE = 4 * 1024;

/**
 * Split at a character, but not where it is escaped. What is escaped stays as it is.
 * @param {string} text
 * @param {string} at
 */
function splitAt(text, at) {
    const parts = [''];
    for (let i = 0; i < text.length; i++) {
        if (text[i] === '\\') parts[parts.length - 1] += text[i] + (text[++i] ?? '');
        else if (text[i] === at) parts.push('');
        else parts[parts.length - 1] += text[i];
    }
    return parts;
}

/** Page 23: "\:" is a colon, "\d225" is an á */
const unescape = text =>
    text.replace(/\\(?:d(\d{3})|([\s\S]))/g, (_, number, one) =>
        number ? String.fromCharCode(Number(number)) : (ESCAPES[one] ?? one)
    );

/** Fields of a command. Only the letters of Latin-1 can be sent. */
const escape = text =>
    String(text)
        .replace(/[\\:/]/g, one => `\\${one}`)
        .replace(/[^\x20-\x7e]/g, one => {
            const code = one.charCodeAt(0);
            return code >= 160 && code <= 255 ? `\\d${code}` : '';
        });

/** Page 25. Not needed over a network; the tests give it as the player does. */
const checksum = text => {
    let sum = 0;
    for (let i = 0; i < text.length; i++) sum += text.charCodeAt(i);
    return String(sum % 100).padStart(2, '0');
};

/**
 * One line, or null when it is something else
 * @param {string} line
 * @returns {{sequence: string, status: string, name: string, fields: string[]}|null} `sequence` is
 *   "!" for something the player tells by itself
 */
function parseMessage(line) {
    const [device, sequence, body] = splitAt(line, '/');
    if (body === undefined || !/^([\d?]{2}|#[0-9a-f]+)(\.\d\d)?$/i.test(device)) return null;
    if (!/^[\d!?]$/.test(sequence)) return null;
    const fields = splitAt(body, ':').map(unescape);
    // The last field ends with a colon too, except in some examples of the manual
    if (fields.length > 1 && fields[fields.length - 1] === '') fields.pop();
    // PLAYER_RESTART is the only one without a status (page 45)
    const hasStatus = /^\d{3}$/.test(fields[0]);
    const status = hasStatus ? String(fields.shift()) : '000';
    return { sequence, status, name: fields.shift() || '', fields };
}

/**
 * Makes messages of what comes in, however the network cut it up
 * @returns {(chunk: Buffer) => Array<NonNullable<ReturnType<typeof parseMessage>>>} Throws when it
 *   cannot be this protocol
 */
function createReader() {
    let waiting = '';
    return chunk => {
        waiting += chunk.toString('latin1');
        const lines = waiting.split(/[\r\n]+/);
        waiting = lines.pop() ?? '';
        if (waiting.length > MAX_WAITING)
            throw Object.assign(new Error('Not Kaleidescape'), { status: 404 });
        return lines
            .filter(line => line.length <= MAX_MESSAGE)
            .map(parseMessage)
            .filter(one => one !== null);
    };
}

module.exports = { parseMessage, createReader, escape, checksum };
