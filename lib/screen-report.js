/**
 * What a screen tells about itself with its heartbeat. Anybody on the network can add a screen, so
 * only what is known is kept, in the kind and length that belong to it: it is stored, shown in the
 * admin and passed on to Home Assistant.
 */

const { isArtworkUrl } = require('../routes/helpers/image-origin');

// The addresses at which Posterrama itself serves pictures of titles. Others would be opened by the
// browser of the owner, with everything that one may do.
const PICTURES = /^\/(image\?|local-posterpack\?|local-folderpack\?|local-media\/|own-posters\/)/;
const MODES = ['screensaver', 'wallart', 'cinema'];

const isEmpty = value => value === null || value === '';

/** null and '' stay: with these a screen takes something back */
const text = length => value => {
    if (isEmpty(value)) return value;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    return typeof value === 'string' ? value.slice(0, length) : undefined;
};
const number = value => {
    if (isEmpty(value)) return value;
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};
const yesNo = value => (typeof value === 'boolean' || value === null ? value : undefined);
const list = (count, length) => value => {
    if (value === null) return null;
    if (!Array.isArray(value)) return text(length)(value);
    return value
        .filter(one => typeof one === 'string')
        .map(one => one.slice(0, length))
        .slice(0, count);
};
/** Something else than a picture is no picture, rather than the one before it */
const picture = value => {
    if (value === undefined || isEmpty(value)) return value;
    if (typeof value !== 'string' || value.length > 4000) return null;
    if (value.includes('\\') || /[\0-\x1f]/.test(value)) return null; // eslint-disable-line no-control-regex
    if (PICTURES.test(value)) {
        // Not /local-media/../admin
        const { pathname } = new URL(value, 'http://here');
        return value.startsWith(pathname) ? value : null;
    }
    return isArtworkUrl(value) ? value : null;
};
const size = value => {
    if (!value || typeof value !== 'object') return undefined;
    const w = number(value.w);
    const h = number(value.h);
    if (typeof w !== 'number' || typeof h !== 'number') return undefined;
    return { w, h, ...(typeof number(value.dpr) === 'number' && { dpr: value.dpr }) };
};
const mode = value => (MODES.includes(value) ? value : undefined);

const FIELDS = {
    screen: size,
    mode,
    paused: yesNo,
    pinned: yesNo,
    poweredOff: yesNo,
    mediaId: text(300),
    pinMediaId: text(300),
    offUntil: text(40),
    inFront: text(80),
    apart: value => {
        if (value === null) return null;
        if (typeof value !== 'object') return undefined;
        const { shows, takes, stays } = value;
        return clean({ shows, takes, stays }, { shows: text(40), takes: text(40), stays: yesNo });
    },
    title: text(300),
    year: text(20),
    rating: text(20),
    posterUrl: picture,
    backgroundUrl: picture,
    thumbnailUrl: picture,
    runtime: text(20),
    runtimeMs: number,
    duration: text(20),
    genres: list(20, 60),
    overview: text(2000),
    tagline: text(300),
    contentRating: text(40),
};

function clean(value, fields) {
    const result = {};
    for (const [key, check] of Object.entries(fields)) {
        const kept = Object.hasOwn(value, key) ? check(value[key]) : undefined;
        if (kept !== undefined) result[key] = kept;
    }
    return result;
}

/**
 * @param {any} sent - The body of a heartbeat
 * @returns {{status: any, clientInfo: {userAgent?: string, screen?: object, mode?: string}, hardwareId?: string}}
 */
function readReport(sent) {
    const { status, userAgent, hardwareId, screen } = sent;
    const said =
        status && typeof status === 'object' && !Array.isArray(status)
            ? clean(status, FIELDS)
            : null;
    const own = value => typeof value === 'string' && value;
    const clientInfo = clean(
        { userAgent, screen: said?.screen || screen, mode: said?.mode || sent.mode },
        { userAgent: text(400), screen: size, mode }
    );
    if (!own(clientInfo.userAgent)) delete clientInfo.userAgent;
    return {
        status: said,
        clientInfo,
        ...(own(hardwareId) && { hardwareId: hardwareId.slice(0, 256) }),
    };
}

module.exports = { readReport };
